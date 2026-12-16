// Bounded, ordered parallel execution for the gate CHECK lines. The runner defaults to one line at a
// time because checks may depend on each other's side effects; a lane opts into concurrency with the
// CHECK_PARALLEL env var. Every item runs, results come back in the original order, and each carries
// its own start time so the caller can report in CHECK order and pick the earliest failing line.
export async function runOrdered(items, worker, { concurrency = 1, stopOn = null } = {}) {
  const results = new Array(items.length);
  const runOne = async (i) => {
    const started = Date.now();
    let value = null; let error = null;
    try { value = await worker(items[i], i); } catch (e) { error = e; }
    results[i] = { index: i, started, ended: Date.now(), value, error };
  };
  const width = Math.max(1, Math.min(Math.floor(Number(concurrency) || 1), items.length || 1));
  if (width <= 1) {
    // One at a time keeps the old gate behaviour: stop as soon as an item says so, so a failed first
    // CHECK line never lets a later one run its side effects. Items never started stay undefined.
    for (let i = 0; i < items.length; i++) { await runOne(i); if (stopOn && stopOn(results[i], i)) break; }
  } else {
    let next = 0;
    const slots = Array.from({ length: width }, async () => { for (;;) { const i = next++; if (i >= items.length) return; await runOne(i); } });
    await Promise.all(slots);
  }
  return results;
}

// One measurement serves consecutive cached hits; invalidate before a real check so the next hit
// rescans. A null measurement fails closed.
export function fingerprintReuse(measure) {
  let value; let valid = false;
  return {
    reuse(expected) {
      if (!valid) { value = measure(); valid = true; }
      return typeof value === 'string' && value !== '' && value === expected;
    },
    invalidate() { valid = false; },
  };
}

// Parallel reuse is all-or-nothing: validate every cached line with one measurement before any check
// runs. A missing or stale entry returns false so every line runs instead of racing a mutation.
export function allReusable(fps, measure) {
  if (!Array.isArray(fps) || !fps.length || !fps.every((fp) => typeof fp === 'string' && fp)) return false;
  const value = measure();
  return typeof value === 'string' && value !== '' && fps.every((fp) => fp === value);
}
