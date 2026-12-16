// Lane controls projected from the one state classifier in lanestate.mjs: check classification,
// commit fallback, sleep polling, lane kind. Pure: callers supply alive/health/canResume.
import { classify, GLYPHS, withStatusFields } from './lanestate.mjs';
export { GLYPHS, withStatusFields };

// Classify a finished CHECK run: "infra" means the check itself could not run (not the worker's fault).
export function classifyCheck({ code, out }) {
  if (!code) return 'pass';
  const o = String(out || '');
  const missing = /command not found|is not recognized as an internal or external command|ENOENT|cannot find module|No such file or directory/i.test(o);
  // 126/127 is infra only when the check never ran; a real crash after output is a fail.
  if (code === 126 || code === 127) return (missing || !o.trim()) ? 'infra' : 'fail';
  if (/command not found|is not recognized as an internal or external command|ENOENT|EACCES|Sandbox Network Error|cannot find module 'node'|\[runner: timed out/i.test(o)) return 'infra';
  return 'fail';
}

// Is the git dir inside repoDir? A worktree's git dir lives in the main repo, which the CodeArts sandbox
// refuses to write, so sandboxed commits fail. String-only comparison normalizes separators and case.
export function gitDirInsideRepo(repoDir, gitDir) {
  const norm = (p) => String(p == null ? '' : p).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
  const a = norm(repoDir); const b = norm(gitDir);
  if (!a || !b) return true;
  return b === a || b.startsWith(a + '/');
}

// First git error line that shows a sandboxed commit was refused, or "".
export function commitRefused(text) {
  const s = String(text == null ? '' : text);
  if (!s) return '';
  const line = s.split(/\r?\n/).find((l) => /Unable to create|index\.lock|Permission denied|\bfatal:/i.test(l));
  return line ? line.trim() : '';
}

// Dirty tree at the gate: runner commits if the worker's commit was refused and the runner can write; else fail or normal handling.
export function commitFallbackDecision({ dirty, refused, writable } = {}) {
  if (!dirty) return { action: 'skip' };
  if (!refused) return { action: 'none' };
  if (!writable) return { action: 'fail', reason: `commit failed: ${refused}` };
  return { action: 'commit' };
}

// Return N when the command waits with `sleep N` (N >= 20), else 0.
export function sleepPoll(text) {
  const s = String(text == null ? '' : text);
  const re = /\bsleep\s+(\d+(?:\.\d+)?)\b/gi;
  let m;
  while ((m = re.exec(s))) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 20) return n;
  }
  return 0;
}

// Lane status projection: key, label, tone (run|done|warn|bad|idle), reason, attention, steps, glyph.
// Decision lives once in lanestate.mjs classify; ended lanes use the structured end, never a text regex.
// Live lanes keep their health states; a lane waiting on the lead is attention like the Needs you bucket.
export function laneOutcome({ s, health, handled, note, closed, progress }) {
  const c = classify({ s, health, handled, note, closed, progress });
  return { key: c.key, label: c.label, tone: c.tone, reason: c.reason, attention: c.attention, steps: c.steps, glyph: c.glyph };
}

// Actions projection: what may be done now, one suggested action ("" when all is well), and one human sentence.
export function laneActions({ s, alive, health, canResume, handled }) {
  const c = classify({ s, alive, health, canResume, handled });
  return { actions: c.actions, suggest: c.suggest, why: c.why };
}

// Attention bucket projection (attention, running, done, ended) without the handled/closed overlay.
export function laneBucket({ s, alive, health }) {
  const c = classify({ s, alive, health });
  return { bucket: c.bucket, reason: c.bucketReason };
}

// Lane kind (code, art, review, docs) for Office characters: KIND: line or plan wins; else keywords score task, files, brief.
export const LANE_KINDS = ['code', 'art', 'review', 'docs'];
const KIND_RX = {
  code: /\b(api|server|cli|runner|backend|supervisor|refactor|parser|database|db|endpoint|worker|engine)\b|\.(m?js|cjs|ts|tsx|jsx|py|rs|go|java|kt|cs|cpp|c|h|rb|php|swift|sh|sql)\b/gi,
  art: /\b(ui|ux|css|scss|style[sd]?|theme|design|layout|visual|sprites?|art|icons?|svg|png|pixel|office|page|dashboard|frontend|front-end|animation|motion|colou?rs?|html)\b|\.(css|scss|html|svg|png)\b/gi,
  review: /\b(review|audit|tests?|testing|checks?|qa|verify|verification|lint|bench(mark)?|regression|e2e|smoke|probe)\b|\.(test|spec)\.|checks\//gi,
  docs: /\b(docs?|readme|guide|documentation|changelog|manual|tutorial|handbook|notes?|write-?up|copy)\b|\.md\b|docs\//gi,
};
export function laneKind({ task = '', brief = '', files = [], override = '' } = {}) {
  const o = String(override || (String(brief).match(/^\s*KIND:\s*(\w+)/m) || [])[1] || '').toLowerCase();
  if (LANE_KINDS.includes(o)) return o;
  const name = String(task).replace(/[-_]+/g, ' ');
  const body = String(brief).split(/\r?\n/)
    .filter((l) => !/^\s*(MODEL|REVIEW_MODEL|FALLBACK_MODEL|KIND|CHECK)\s*:|\bchecks?\b.*\b(before each commit|runner also runs|run these)\b|self[- ]check|safety rules|never kill|git commit/i.test(l))
    .join('\n').replace(/\b(run (its|the|every) checks?|test hook|checks\/[\w.-]+)/gi, '').slice(0, 800);
  // Lanes add their own check files: count test paths only when the lane touches nothing else.
  const all = [].concat(files || []); const isTest = (f) => /(^|\/)(checks?|tests?|__tests__)\/|\.(test|spec)\./.test(f);
  const fileText = (all.every(isTest) ? all : all.filter((f) => !isTest(f))).join(' ');
  let best = 'code', bestScore = 1; // a kind needs at least 2 points, and more than code itself, to win
  for (const [k, rx] of Object.entries(KIND_RX)) {
    const hits = (t) => (String(t).match(rx) || []).length;
    const n = hits(name), fh = Math.min(hits(fileText), 4), bh = Math.min(hits(body), 4);
    // Brief text alone decides only when strongly one-sided; otherwise name or files must agree.
    const score = n || fh ? n * 3 + fh + Math.min(bh, 2) : bh >= 4 ? bh - 1 : 0;
    if (score > bestScore) { best = k; bestScore = score; }
  }
  return best;
}
