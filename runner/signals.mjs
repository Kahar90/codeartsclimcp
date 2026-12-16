// Signal classifier for the lane supervisor: turns a worker reply or failed tool output into S.blocker.
// Quiet for noise: quoted/fenced text, rhetorical questions, review sessions and transient network errors.

export const DECISION = 'decision'; // the worker asks the lead to decide or to grant permission
export const ENV = 'env';           // an actionable environment failure (commit refused, missing tool)
export const SANDBOX_CHECK = 'sandbox-check'; // the worker ran a lane CHECK line directly in its sandbox
export const REPEAT_FAIL = 'repeat-fail';     // the same tool keeps failing with no progress

// A bash command that runs a lane CHECK line directly hangs in the sandbox; return the offending command, else "".
export function directCheckInvocation(command, { checks = [], helper = '' } = {}) {
  const cmd = String(command == null ? '' : command).replace(/\s+/g, ' ').trim();
  if (!cmd) return '';
  if (helper && cmd.includes(String(helper).replace(/\s+/g, ' ').trim())) return ''; // the lane helper: correct
  if (/\.lane[\\/]check\.mjs/.test(cmd)) return '';                                   // any lane helper path: correct
  for (const c of checks) {
    const cc = String(c == null ? '' : c).replace(/\s+/g, ' ').trim();
    if (cc && cmd.includes(cc)) return cc;
  }
  const m = cmd.match(/\b(?:node|npx|ts-node|python3?)\s+(checks[\\/][\w./-]+\.(?:mjs|cjs|js|py))/i);
  return m ? m[1] : '';
}

export const REPEAT_FAIL_LIMIT = 3;
// Track one command's failures; repeat is true when it fails past the limit with no new commit.
export function noteFailure(prev, { commits, limit = REPEAT_FAIL_LIMIT } = {}) {
  const st = prev && prev.commits === commits ? { n: (prev.n || 0) + 1, commits } : { n: 1, commits };
  return { state: st, repeat: st.n >= limit };
}

// Stable key for "same tool doing the same thing", collapsing repeated failures.
export function toolKey(tool, input) {
  const cmd = typeof input === 'object' && input ? (input.command ?? input.filePath ?? input.path ?? '') : input;
  return `${String(tool || 'tool')}:${String(cmd == null ? '' : cmd).replace(/\s+/g, ' ').trim().slice(0, 120)}`;
}

// Output text of a failed tool, or "". CodeArts often reports shell failure as status "completed" with
// a nonzero exit code; a passing command (exit 0 or no code) is never a failure.
export function toolFailureText(st) {
  if (!st || typeof st !== 'object') return '';
  if (st.status === 'error') return String(st.error || st.output || '').trim();
  if (st.status === 'completed') {
    const code = st.metadata?.exit ?? st.metadata?.exitCode ?? st.exitCode ?? st.exit;
    if (typeof code === 'number' && code !== 0) return String(st.output || st.error || '').trim();
  }
  return '';
}

// Explicit first/second-person requests for the lead: strong ones need no question mark, weak ones need "?".
const STRONG = [
  /\bshould I\b/i,
  /\bshall I\b/i,
  /\b(do|would) you (want|like|prefer) me to\b/i,
  /\bplease (confirm|choose|decide|advise|clarify|approve|authori[sz]e)\b/i,
  /\b(can|may|should) I (proceed|continue|commit|push|delete|remove|overwrite|install|write|modify|create)\b/i,
  /\bI (need|require) (you|the lead|a human|your)\b/i,
  /\b(need|want|await|awaiting|waiting for) (your|the lead'?s?|a) (input|decision|confirmation|approval|guidance|answer|permission)\b/i,
  /\bwaiting for (you|the lead|confirmation|approval|permission)\b/i,
];
const WEAK_Q = [
  /\bwhich\b.*\b(you|I|lead|prefer|should|choose|use|pick)\b/i,
  /\b(you|your|lead)\b.*\b(prefer|recommend|suggest|choose|decide|want|approve)\b/i,
  /\bwhat (should|do) (I|you|we)\b/i,
];

// Actionable environment failures the worker cannot fix alone.
const ENV_RX = [
  /Unable to create/i,
  /index\.lock/i,
  /Permission denied/i,
  /\bEACCES\b|\bEPERM\b/,
  /permission denied by (the )?(system|policy|sandbox)/i,
  /\bfatal:\s/i,
  /command not found/i,
  /is not recognized as an internal or external command/i,
  /Cannot find (module|package)/i,
  /\bMODULE_NOT_FOUND\b/,
  /\bENOENT\b|No such file or directory/i,
  /would be overwritten by (checkout|merge|pull)/i,
  /Please commit your changes or stash/i,
  /tool permission/i,
];

// Transient transport/quota errors the supervisor already retries: never a blocker.
const TRANSIENT_RX = [
  /\bECONNRESET\b|\bECONNREFUSED\b|\bETIMEDOUT\b|\bEAI_AGAIN\b|\bENOTFOUND\b/i,
  /fetch failed|socket hang ?up|Cannot connect/i,
  /Connection reset/i,
  /Failed to connect|Could not resolve host/i,
  /\bnetwork\b/i,
  /\b429\b|rate.?limit|too many requests|quota|Queuing/i,
  /\b50[0234]\b/,
  /\btimed? ?out\b/i,
];

// Assistant narration is a report, not an incident; only stalled/cannot-proceed language blocks.
const ACTIVE_RX = [
  /\b(can'?t|cannot|unable to) (proceed|continue|complete)\b/i,
  /\bnot able to (proceed|continue)\b/i,
  /\bI('?m| am) (stuck|blocked)\b/i,
  /\bblocked (by|on|because)\b/i,
  /\bunable to (create|write|commit|push|install|access|clone|fetch|proceed)\b/i,
];

// Failed tool diagnostic: keep genuine environment failures; ignore expected application errors and
// passing assertion descriptions that merely quote an error word.
const TOOL_ENV_RX = [
  /Error: spawn\b.*\bENOENT\b/i,
  /\bspawn\b[^\n]*\bENOENT\b/i,
  /\bENOENT\b[^\n]*\buv_spawn\b/i,
  /Cannot find (module|package)/i,
  /\bMODULE_NOT_FOUND\b/,
  /command not found/i,
  /is not recognized as an internal or external command/i,
  /\bEACCES\b|\bEPERM\b/,
  /permission denied by (the )?(system|policy|sandbox)/i,
  /\bPermission denied\b/i,
  /Unable to create/i,
  /index\.lock/i,
  /\bfatal:\s/i,
  /would be overwritten by (checkout|merge|pull)/i,
  /Please commit your changes or stash/i,
  /tool permission/i,
  /Authentication failed|invalid username or password/i,
  /SSL certificate problem|certificate verify failed/i,
  /The requested URL returned error: 40[13]/i,
];

// Lines reporting a passing assertion ("ok 1 - name", "PASS name", check mark) are not diagnostics.
const PASS_ASSERTION_RX = /^(?:ok|pass|passed)\b|^[✓√✔]/i;

// Assistant reply carries active blockage plus raw env/commit failures; bare application ENOENT stays quiet.
const ASSISTANT_ENV_RX = [...ACTIVE_RX, ...TOOL_ENV_RX];

// Env vocabulary by source: tool output, assistant narration, or untyped legacy reply text.
const envRxFor = (source) => (source === 'tool' ? TOOL_ENV_RX : source === 'assistant' ? ASSISTANT_ENV_RX : ENV_RX);

const clip = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 160);
// A question that answers itself or quotes the brief is not a request for the lead.
const isRhetorical = (line) => /^(why|how come|isn'?t|aren'?t|doesn'?t|don'?t|surely|obviously)\b/i.test(line);
// Lines that are fenced code or quoted text are never read as a request or an error.
const isQuoted = (line) => /^[>»|]/.test(line);
// Inline code spans are quoted too: narrating an error already fixed must not raise a blocker.
const stripInlineCode = (line) => line.replace(/`[^`]*`/g, ' ');

function envLine(s, source) {
  let fenced = false;
  for (const raw of s.split('\n')) {
    const line = raw.trim();
    if (/^```/.test(line)) { fenced = !fenced; continue; }
    if (fenced || !line || isQuoted(line)) continue;
    if (source === 'tool' && PASS_ASSERTION_RX.test(line)) continue; // a passing assertion is not a diagnostic
    const body = stripInlineCode(line);
    if (source === 'assistant' && /\b(?:I|we)\s+(?:have\s+)?(?:fixed|resolved|removed|generated|recovered|handled)\b|\b(?:now|already)\s+(?:fixed|resolved|working|handled)\b/i.test(body) && !/\b(?:still|cannot|can't|blocked|need help)\b/i.test(body)) continue;
    if (TRANSIENT_RX.some((rx) => rx.test(body))) continue;
    if (envRxFor(source).some((rx) => rx.test(body))) return line;
  }
  return '';
}

const isContextSummary = (s) => /^(?:---\s*\n)?\s*##\s+Goal\b/i.test(s) && /(?:^|\n)\s*##\s+Instructions\b/i.test(s);

function decisionLine(s) {
  if (isContextSummary(s)) return '';
  let fenced = false; const usable = [];
  for (const raw of s.split('\n')) {
    const line = raw.trim();
    if (/^```/.test(line)) { fenced = !fenced; continue; }
    if (fenced || !line || isQuoted(line) || isRhetorical(line)) continue;
    usable.push({ line, body: stripInlineCode(line) });
  }
  for (const { line, body } of usable) if (STRONG.some((rx) => rx.test(body))) return line;
  for (const { line, body } of usable) if (body.includes('?') && WEAK_Q.some((rx) => rx.test(body))) return line;
  return '';
}

// classifySignal(text) or { text, agentRole, source } -> { kind, text, why } | null. source is "assistant" or "tool".
// Review sessions never block the lead; untyped input keeps legacy behaviour.
export function classifySignal(input) {
  const o = typeof input === 'string' ? { text: input } : (input || {});
  if (o.agentRole === 'review' || o.review) return null;
  const s = String(o.text == null ? '' : o.text).replace(/\r/g, '');
  if (!s.trim()) return null;
  const el = envLine(s, o.source);
  if (el) return { kind: ENV, text: clip(el), why: 'an environment failure the worker cannot fix alone' };
  const dl = decisionLine(s);
  if (dl) return { kind: DECISION, text: clip(dl), why: 'the worker asks the lead to decide or grant permission' };
  return null;
}

// Numbered brief steps with no explicit "step N:" commit; positional fallback is deliberately not used.
export function uncommittedSteps(stepList = [], commitLog = []) {
  const done = new Set();
  for (const c of commitLog) { const m = String((c && c.subject) || '').match(/^step\s*(\d+)\s*:/i); if (m) done.add(Number(m[1])); }
  return stepList.filter((s) => !done.has(s.n)).map((s) => s.n);
}

// A builder exploring read-only for too long stalls the lane; steer it to make a first small change.
// Counts read-only tool calls and time since last file change/commit; at most max nudges per quiet stretch.
export const WRITE_TOOLS = new Set(['edit', 'write', 'patch', 'multiedit', 'apply_patch']);
export const READ_TOOLS = new Set(['read', 'grep', 'glob', 'list', 'ls', 'codesearch', 'search']);
export function writeFirstNudge({ now, since, reads, nudges, firstWriteS = 300, readStreak = 25, max = 3 } = {}) {
  if (nudges >= max) return null;
  const quietMs = Math.max(0, (now || 0) - (since || 0));
  if (firstWriteS > 0 && quietMs > firstWriteS * 1000) return { why: 'time', quietMs, reads: reads || 0 };
  if (readStreak > 0 && (reads || 0) >= readStreak) return { why: 'reads', quietMs, reads: reads || 0 };
  return null;
}
export function writeFirstText({ quietMs, reads, nudges }) {
  const ms = quietMs || 0; const span = ms < 60000 ? 'under a minute' : `about ${Math.round(ms / 60000)} min`;
  return `Runner notice: ${reads || 0} read${reads === 1 ? '' : 's'} and ${span} without changing a file. Stop exploring and make the first change now: `
    + 'the smallest piece of the current step, then run its check and let the result guide the next edit. '
    + 'Grep for the function you need instead of reading whole files; the checks and the reviewers will catch what you missed.'
    + (nudges >= 1 ? ' This is a repeated notice: write the change in your very next tool call.' : '');
}
