// Shared runner for the blind hidden suites. Each suite is `node bench/hidden/<W>.hidden.mjs <repo> [--json]`:
// it runs its cases against the finished repo and prints one PASS/FAIL line per case, or with --json a single
// line {workload, passed, total, failed: [names]}. Exit 0 when every case passes, 1 otherwise, 2 on bad usage.
// These files live outside every lane workspace: tools/bench.mjs copies only the workload fixture into a lane.
import path from 'node:path';

export async function suite(workload, cases) {
  const argv = process.argv.slice(2);
  const repo = argv.find((a) => !a.startsWith('--'));
  if (!repo) { console.error(`usage: node bench/hidden/${workload}.hidden.mjs <repo> [--json]`); process.exit(2); }
  const json = argv.includes('--json');
  const results = [];
  for (const [name, fn] of cases) {
    let ok = false; let why = '';
    try { const r = await fn(path.resolve(repo)); ok = r === true; if (!ok) why = typeof r === 'string' ? r : 'returned false'; } catch (e) { why = String(e?.message || e).split('\n')[0]; }
    results.push({ name, ok, why });
    if (!json) console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${why}`}`);
  }
  const passed = results.filter((r) => r.ok).length;
  if (json) console.log(JSON.stringify({ workload, passed, total: results.length, failed: results.filter((r) => !r.ok).map((r) => r.name) }));
  else console.log(`${workload} hidden: ${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
}
