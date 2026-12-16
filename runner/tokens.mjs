// Token counters for one lane or one plan: what each agent (build, review, other) spent.
// A step-finish record carries { input, output, reasoning, cache: { read, write } }; the
// runner bills each part once (countedSteps), so a reconnect never double-counts a step.
// Pure module: no imports, no side effects.

export function emptyTokens() {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, steps: 0 };
}

// Add one step-finish token record. cache.read is billed as cacheRead; steps counts turns.
export function addStepTokens(acc, tk = {}) {
  acc.input += tk.input || 0;
  acc.output += tk.output || 0;
  acc.reasoning += tk.reasoning || 0;
  acc.cacheRead += tk.cache?.read || 0;
  acc.steps += 1;
  return acc;
}

export const tokenTotal = (t) => (!t ? 0 : (t.input || 0) + (t.output || 0) + (t.reasoning || 0) + (t.cacheRead || 0));

// A field that is not a finite number is null (unknown), never 0: an old state file that never
// recorded reasoning or cacheRead must read as unknown, not as a false zero. total adds only the
// known fields and is null when none are known.
const freshField = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export function freshTokens(t) {
  const src = t || {};
  const input = freshField(src.input);
  const output = freshField(src.output);
  const reasoning = freshField(src.reasoning);
  const cacheRead = freshField(src.cacheRead);
  const known = [input, output, reasoning, cacheRead].filter((v) => v !== null);
  const total = known.length ? known.reduce((a, b) => a + b, 0) : null;
  return { input, output, reasoning, cacheRead, total };
}

// "input N | output N | reasoning N | cache read N | total N" with plain integers and "unknown"
// for a null field, so a lane reads as fresh input, output, reasoning and cache reads next to the total.
export function fmtFreshTokens(t) {
  const f = freshTokens(t);
  const n = (v) => (v === null ? 'unknown' : String(v));
  return `input ${n(f.input)} | output ${n(f.output)} | reasoning ${n(f.reasoning)} | cache read ${n(f.cacheRead)} | total ${n(f.total)}`;
}

// A token block with its total, zeros filled for missing fields (old lanes have no tokensBy).
export function withTotal(t) {
  const r = { ...emptyTokens(), ...(t || {}) };
  r.total = tokenTotal(r);
  return r;
}

// Sum a list of token blocks (null and {} entries allowed); total excludes steps.
export function sumTokens(list = []) {
  const r = emptyTokens();
  for (const t of list || []) {
    if (!t) continue;
    r.input += t.input || 0;
    r.output += t.output || 0;
    r.reasoning += t.reasoning || 0;
    r.cacheRead += t.cacheRead || 0;
    r.steps += t.steps || 0;
  }
  r.total = tokenTotal(r);
  return r;
}
