// Pure brief lint for `ca brief-check` and the start of `ca lane`: find, before a lane wastes a
// long run, the problems a lead used to catch by hand. No fs, no child_process: the caller passes
// listFiles() (tracked files, repo-relative with forward slashes) and readFile(rel).
// Warnings: protected-dependent (a file the brief protects references a file the brief changes) and
// missing-check-file (a CHECK line runs a relative script path that is not a file in the repo).
const PROTECTED_RE = /\b(?:do not|don't|never)\s+(?:edit|touch|change|modify)\b/i;
const NUM_STEP_RE = /^\s*\d+\.\s+/;
const CHECK_RE = /^\s*(?:[-*]\s*)?CHECK:\s*(.+?)\s*$/i;
// node/python/bash/sh followed by a relative script path (with an extension): the interesting CHECK.
const SCRIPT_RE = /\b(?:node|python|python3|bash|sh)\b\s+(?:"([^"]+\.[A-Za-z0-9]+)"|'([^']+\.[A-Za-z0-9]+)'|((?:\.?\/)?[^\s'"]+\.[A-Za-z0-9]+))/i;

// weak-check: a CHECK line that cannot go red when the step is wrong. no-check: steps but no CHECK line.
// A CHECK that ends by discarding its exit code always passes.
const SWALLOW_RE = /(?:\|\||;)\s*(?:true|:|exit\s+0)\s*$/;
// The exit code of `a | b`, `a; b` or `a || b` is b's (the runner sets no pipefail), so a CHECK whose last
// command after one of those only shows or trims output always passes.
const PASSIVE_RE = /^(?:tail|head|cat|echo|printf|true|:|tee|sort|uniq|wc|less|more|exit\s+0|grep\s+(?:-\w*\s+)*-\w*v)\b/i;
// Top-level `|`, `||`, `;`, `&&` of a shell line, ignoring quoted text and redirections like 2>&1.
function lastSegment(cmd) {
  let q = '', sep = '', start = 0, lastSep = '';
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) { if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '|' || c === ';' || (c === '&' && cmd[i + 1] === '&')) {
      sep = (c === '|' && cmd[i + 1] === '|') ? '||' : c === '&' ? '&&' : c;
      i += sep.length - 1; start = i + 1; lastSep = sep;
    }
  }
  return { sep: lastSep, seg: cmd.slice(start).trim() };
}
const swallows = (cmd) => { const { sep, seg } = lastSegment(cmd); return ['|', ';', '||'].includes(sep) && PASSIVE_RE.test(seg) ? seg : ''; };
// A CHECK whose only command proves existence or syntax, never behaviour.
const SHALLOW_RE = /^(?:(?:node|deno)\s+(?:--check|-c)\b|python3?\s+-m\s+py_compile\b|ls\b|test\s+-[efds]\b|\[\s+-[efds]\b|cat\b|echo\b|true$|wc\b|stat\b|git\s+(?:status|log|show)\b)/i;
const isPathLike = (t) => /[\\/]/.test(t) || /\.[A-Za-z0-9]{1,8}$/.test(t);
const norm = (p) => String(p).trim().replace(/^[`"']+|[`"']+$/g, '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/[.,:;]+$/, ''); // a path ending a sentence keeps no period

// Backticked spans plus bare path-like tokens (one or more separators, or a dotted name).
function tokens(text) {
  const out = [];
  for (const m of String(text).matchAll(/`([^`\n]+)`/g)) { const t = norm(m[1]); if (t) out.push(t); }
  for (const m of String(text).matchAll(/[A-Za-z0-9_.@-]+(?:[\\/][A-Za-z0-9_.@-]+)+\/?/g)) { const t = norm(m[0]); if (isPathLike(t)) out.push(t); }
  for (const m of String(text).matchAll(/(?:^|[\s(])([A-Za-z0-9_@-]+\.[A-Za-z0-9]{1,8})(?=$|[\s),.;:])/g)) { const t = norm(m[1]); if (isPathLike(t)) out.push(t); }
  return [...new Set(out)];
}

// Only the clauses a protecting phrase opens are protected: from "do not touch" (or "never edit"...) to
// the end of its sentence. "Only touch a.mjs, b.mjs. Do not touch c.mjs" protects c.mjs, never the
// allow-list before it. A path's own dots are not sentence ends: a sentence ends at ". " or the line end.
const PROTECTED_G = new RegExp(PROTECTED_RE.source, 'gi');
export function protectedClauses(text) {
  const t = String(text); const out = [];
  for (const m of t.matchAll(PROTECTED_G)) {
    const rest = t.slice(m.index); const end = rest.search(/[.;!?](\s|$)/);
    out.push(end >= 0 ? rest.slice(0, end + 1) : rest);
  }
  return out.join(' ');
}
export function lintBrief({ repo, briefText, listFiles, readFile } = {}) {
  const files = new Set((listFiles ? listFiles() : []).map((f) => norm(f)).filter(Boolean));
  const lines = String(briefText || '').split(/\r?\n/);
  const warnings = [];

  // Protected files: every tracked file under a path a "do not edit/touch/change/modify" line names.
  const protectedFiles = new Map();
  lines.forEach((text, i) => {
    if (!PROTECTED_RE.test(text)) return;
    const rule = text.trim();
    for (const t of tokens(protectedClauses(text))) for (const f of files) {
      if (f === t || f.startsWith(t.endsWith('/') ? t : t + '/')) if (!protectedFiles.has(f)) protectedFiles.set(f, { rule, line: i + 1 });
    }
  });

  // Changed files: path-like tokens on a numbered step line that are tracked files.
  const changed = new Set();
  lines.forEach((text) => {
    if (!NUM_STEP_RE.test(text)) return;
    for (const t of tokens(text)) if (files.has(t)) changed.add(t);
  });

  // A protected file the brief does not change, but whose text names a changed file (path or name).
  for (const [f, meta] of protectedFiles) {
    if (changed.has(f)) continue;
    let body = ''; try { body = readFile ? String(readFile(f) ?? '') : ''; } catch { body = ''; }
    const references = [];
    for (const c of changed) {
      const base = c.split('/').pop();
      if (body.includes(c) || (base && body.includes(base))) references.push(c);
    }
    if (references.length) warnings.push({ kind: 'protected-dependent', file: f, references, rule: meta.rule, line: meta.line });
  }

  // A CHECK line that runs a relative script path the repo does not contain.
  lines.forEach((text, i) => {
    const m = text.match(CHECK_RE);
    if (!m) return;
    const cmd = m[1].replace(/`/g, '');
    const sm = cmd.match(SCRIPT_RE);
    if (!sm) return;
    const p = norm(sm[1] || sm[2] || sm[3] || '');
    // Only a relative path is checked: skip a root-level or Windows-drive absolute path.
    if (!p || /^([\\/]|[A-Za-z]:[\\/])/.test(p) || files.has(p)) return;
    warnings.push({ kind: 'missing-check-file', file: p, line: i + 1 });
  });

  // Red-first, statically: a CHECK line must be able to fail when the step is wrong.
  let checkCount = 0;
  lines.forEach((text, i) => {
    const m = text.match(CHECK_RE);
    if (!m) return;
    const cmd = m[1].replace(/`/g, '').trim();
    checkCount++;
    if (/<[^>]*>/.test(cmd)) return; // a template placeholder: the lane refuses it before this matters
    const tail = swallows(cmd);
    const why = SWALLOW_RE.test(cmd) ? 'it discards its exit code, so it always passes'
      : tail ? `its exit code is the last command's (${tail.split(/\s+/)[0]}), so it always passes`
      : cmd.split(/\s*(?:&&|;)\s*/).filter(Boolean).every((c) => SHALLOW_RE.test(c)) ? 'it only proves a file exists or parses, not that the step works' : '';
    if (why) warnings.push({ kind: 'weak-check', file: cmd, why, line: i + 1 });
  });
  if (!checkCount && lines.some((t) => NUM_STEP_RE.test(t))) warnings.push({ kind: 'no-check', file: '', line: 0 });

  return warnings;
}
