// Token counters for a lane or plan; each step-finish part is billed once so reconnects never double-count.

export function emptyTokens() {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, steps: 0 };
}

// Add one step-finish record: cache.read is billed as cacheRead; steps counts turns.
export function addStepTokens(acc, tk = {}) {
  acc.input += tk.input || 0;
  acc.output += tk.output || 0;
  acc.reasoning += tk.reasoning || 0;
  acc.cacheRead += tk.cache?.read || 0;
  acc.steps += 1;
  return acc;
}

export const tokenTotal = (t) => (!t ? 0 : (t.input || 0) + (t.output || 0) + (t.reasoning || 0) + (t.cacheRead || 0));

export function withTotal(t) {
  const r = { ...emptyTokens(), ...(t || {}) };
  r.total = tokenTotal(r);
  return r;
}

// Sum token blocks (null entries allowed); total excludes steps.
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
