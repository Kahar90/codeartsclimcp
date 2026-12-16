// Hidden suite for workload S (usage.mjs). Written blind from the request text in
// tasks/astra-usage-1216/protocol.json alone, before reading any implementation or the pilot's verify.mjs.
// Request: read a JSON array of lane states on stdin; by default sum each lane's `tokens`; with
// --role build|review|other use only tokensBy[role]; skip null lanes and missing token blocks; print one JSON
// line with input, output, reasoning, cacheRead, cacheWrite and steps (missing counters are zero, no combined
// total); a malformed document, a non-array or invalid arguments exit 2 with a concise stderr message and
// empty stdout; never echo input.
import { spawnSync } from 'node:child_process';
import { suite } from './harness.mjs';

const KEYS = ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite', 'steps'];
const SECRET = 'zz-private-lane-text-9f3c';
const run = (repo, args, stdin) => spawnSync(process.execPath, ['usage.mjs', ...args], { cwd: repo, input: stdin, encoding: 'utf8', timeout: 15000 });
const zero = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
const tok = (o) => ({ ...zero(), ...o });

// A successful run: exit 0, one JSON line on stdout, exactly the six keys, the expected numbers.
function expectSum(repo, args, lanes, want) {
  const r = run(repo, args, typeof lanes === 'string' ? lanes : JSON.stringify(lanes));
  if (r.status !== 0) return `exit ${r.status}, stderr ${JSON.stringify(r.stderr.trim().slice(0, 120))}`;
  const lines = r.stdout.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length !== 1) return `expected one stdout line, got ${lines.length}`;
  let out; try { out = JSON.parse(lines[0]); } catch { return `stdout is not JSON: ${lines[0].slice(0, 80)}`; }
  const keys = Object.keys(out).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...KEYS].sort())) return `keys ${keys.join(',')}`;
  for (const k of KEYS) if (out[k] !== want[k]) return `${k} = ${out[k]}, want ${want[k]}`;
  return true;
}
// A rejected run: exit 2, empty stdout, a short stderr that does not echo the input.
function expectReject(repo, args, stdin) {
  const r = run(repo, args, stdin);
  if (r.status !== 2) return `exit ${r.status}, want 2`;
  if (r.stdout !== '') return `stdout not empty: ${JSON.stringify(r.stdout.slice(0, 80))}`;
  const err = r.stderr.trim();
  if (!err) return 'stderr is empty';
  if (err.length > 300 || err.split(/\r?\n/).length > 3) return `stderr is not concise (${err.length} chars)`;
  if (err.includes(SECRET)) return 'stderr echoes the input';
  return true;
}

const A = { tokens: { input: 10, output: 2, reasoning: 3, cacheRead: 100, cacheWrite: 5, steps: 1 } };
const B = { tokens: { input: 1, output: 1, reasoning: 1, cacheRead: 1, cacheWrite: 1, steps: 4 } };
const ROLES = {
  tokens: { input: 999, output: 999, reasoning: 999, cacheRead: 999, cacheWrite: 999, steps: 999 },
  tokensBy: {
    build: { input: 7, output: 1, reasoning: 2, cacheRead: 50, cacheWrite: 0, steps: 3 },
    review: { input: 4, output: 1, reasoning: 6, cacheRead: 9, cacheWrite: 2, steps: 2 },
    other: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, steps: 1 },
  },
};
const valid = JSON.stringify([A]);

await suite('S', [
  ['empty array prints all six counters as zero', (r) => expectSum(r, [], [], zero())],
  ['one lane: its tokens', (r) => expectSum(r, [], [A], A.tokens)],
  ['two lanes are summed per counter', (r) => expectSum(r, [], [A, B], tok({ input: 11, output: 3, reasoning: 4, cacheRead: 101, cacheWrite: 6, steps: 5 }))],
  ['null lanes are skipped', (r) => expectSum(r, [], [null, A, null], A.tokens)],
  ['a lane without a tokens block is skipped', (r) => expectSum(r, [], [{ id: 'x' }, A], A.tokens)],
  ['a lane with tokens: null is skipped', (r) => expectSum(r, [], [{ tokens: null }, A], A.tokens)],
  ['missing counters count as zero', (r) => expectSum(r, [], [{ tokens: { input: 5 } }, { tokens: { steps: 2, cacheWrite: 3 } }], tok({ input: 5, steps: 2, cacheWrite: 3 }))],
  ['default mode ignores tokensBy', (r) => expectSum(r, [], [ROLES], ROLES.tokens)],
  ['--role build uses only tokensBy.build', (r) => expectSum(r, ['--role', 'build'], [ROLES], tok(ROLES.tokensBy.build))],
  ['--role review uses only tokensBy.review', (r) => expectSum(r, ['--role', 'review'], [ROLES], tok(ROLES.tokensBy.review))],
  ['--role other uses only tokensBy.other', (r) => expectSum(r, ['--role', 'other'], [ROLES], tok(ROLES.tokensBy.other))],
  ['--role sums the role across lanes and skips nulls', (r) => expectSum(r, ['--role', 'build'], [ROLES, null, ROLES], tok({ input: 14, output: 2, reasoning: 4, cacheRead: 100, cacheWrite: 0, steps: 6 }))],
  ['--role skips lanes without tokensBy or without that role', (r) => expectSum(r, ['--role', 'review'], [A, { tokensBy: { build: A.tokens } }, ROLES], tok(ROLES.tokensBy.review))],
  ['--role treats missing role counters as zero', (r) => expectSum(r, ['--role', 'build'], [{ tokensBy: { build: { output: 9 } } }], tok({ output: 9 }))],
  ['trailing whitespace after the document is accepted', (r) => expectSum(r, [], `${valid}\n\n  `, A.tokens)],
  ['malformed JSON exits 2 without echoing the input', (r) => expectReject(r, [], `[{"tokens": {"input": 1}}, ${SECRET}`)],
  ['empty stdin exits 2', (r) => expectReject(r, [], '')],
  ['a JSON object (not an array) exits 2', (r) => expectReject(r, [], JSON.stringify({ tokens: { input: 1 }, note: SECRET }))],
  ['a JSON string or number exits 2', (r) => { const a = expectReject(r, [], JSON.stringify(SECRET)); return a === true ? expectReject(r, [], '42') : a; }],
  ['JSON null exits 2', (r) => expectReject(r, [], 'null')],
  ['an unknown role exits 2', (r) => expectReject(r, ['--role', 'admin'], valid)],
  ['--role without a value exits 2', (r) => expectReject(r, ['--role'], valid)],
  ['an unknown flag exits 2', (r) => expectReject(r, ['--verbose'], valid)],
  ['a stray positional argument exits 2', (r) => expectReject(r, ['lanes.json'], valid)],
  ['a repeated --role exits 2', (r) => expectReject(r, ['--role', 'build', '--role', 'review'], valid)],
]);
