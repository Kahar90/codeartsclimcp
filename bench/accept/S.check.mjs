// Route C acceptance test for workload S, written by the lead before the lane starts. tools/bench.mjs copies it
// into the lane as checks/accept.check.mjs and lists it as a CHECK line. It is visible to the builder and
// deliberately smaller than the hidden suite (bench/hidden/S.hidden.mjs), which the lane never sees.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const KEYS = ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite', 'steps'];
const run = (args, input) => spawnSync(process.execPath, ['usage.mjs', ...args], { input, encoding: 'utf8', timeout: 10000 });
const sum = (args, lanes) => {
  const r = run(args, JSON.stringify(lanes));
  assert.equal(r.status, 0, `exit ${r.status}: ${r.stderr.trim()}`);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.equal(lines.length, 1, 'one output line');
  const out = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(out).sort(), [...KEYS].sort(), 'exactly the six counters, no total');
  return out;
};
const rejects = (args, input) => {
  const r = run(args, input);
  assert.equal(r.status, 2, `exit ${r.status}, want 2`);
  assert.equal(r.stdout, '', 'stdout must be empty');
  assert.ok(r.stderr.trim(), 'stderr must explain');
};
const lane = (input, steps, by) => ({ tokens: { input, output: 1, reasoning: 2, cacheRead: 3, cacheWrite: 4, steps }, ...(by ? { tokensBy: by } : {}) });

const cases = [
  ['sums tokens across lanes and skips null', () => assert.deepEqual(sum([], [lane(5, 1), null, lane(7, 2)]), { input: 12, output: 2, reasoning: 4, cacheRead: 6, cacheWrite: 8, steps: 3 })],
  ['missing counters count as zero', () => assert.deepEqual(sum([], [{ tokens: { input: 3 } }, {}]), { input: 3, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, steps: 0 })],
  ['--role build uses tokensBy.build', () => assert.equal(sum(['--role', 'build'], [lane(100, 1, { build: { input: 9, steps: 2 } })]).input, 9)],
  ['--role review skips lanes without that role', () => assert.equal(sum(['--role', 'review'], [lane(1, 1), lane(1, 1, { review: { steps: 4 } })]).steps, 4)],
  ['malformed JSON exits 2', () => rejects([], '[{')],
  ['a non-array document exits 2', () => rejects([], '{"tokens":{}}')],
  ['an unknown role exits 2', () => rejects(['--role', 'lead'], '[]')],
  ['--role without a value exits 2', () => rejects(['--role'], '[]')],
];
let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log(`PASS ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${String(e.message).split('\n')[0]}`); }
}
console.log(`${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
