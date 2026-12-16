import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pool } from './lib/pool.mjs';
import { ROOT, harness } from './lib/fakelane.mjs';
const { tmp, results, check, lane } = harness('ca-writefirst-', { env: { CA_NO_UPDATE_CHECK: '1', STEP_REVIEW: '0', STALL_S: '600', NO_COMMIT_S: '0' } });

const S = await import(pathToFileURL(path.join(ROOT, 'runner', 'signals.mjs')).href);
const N = (o) => S.writeFirstNudge({ firstWriteS: 300, readStreak: 25, ...o });
check('a fresh builder is not nudged', N({ now: 60e3, since: 0, reads: 5, nudges: 0 }) === null);
check('five quiet minutes nudge', N({ now: 301e3, since: 0, reads: 2, nudges: 0 })?.why === 'time');
check('a long read streak nudges before the time limit', N({ now: 60e3, since: 0, reads: 25, nudges: 0 })?.why === 'reads');
check('at most three nudges per quiet stretch', N({ now: 900e3, since: 0, reads: 99, nudges: 3 }) === null);
check('both limits at 0 turn it off', S.writeFirstNudge({ now: 9e6, since: 0, reads: 999, nudges: 0, firstWriteS: 0, readStreak: 0 }) === null);
check('edit and write are writes, read and grep are reads', S.WRITE_TOOLS.has('edit') && S.WRITE_TOOLS.has('write') && S.READ_TOOLS.has('read') && S.READ_TOOLS.has('grep') && !S.READ_TOOLS.has('bash'));
check('the notice says to make the first change now', /make the first change now/.test(S.writeFirstText({ quietMs: 400e3, reads: 30, nudges: 0 })));
check('a repeated notice asks for the change in the very next call', /very next tool call/.test(S.writeFirstText({ quietMs: 400e3, reads: 30, nudges: 1 })));

const brief = 'Goal: one page.\n1. Write page1.html. Commit.\nCHECK: node -e 0\n';
const reads = (k) => Array.from({ length: k }, (_, i) => `read:src/f${i}.mjs`).join('+');

await pool(4, [
  async () => {
    const r = await lane('reader', brief, [`${reads(8)}+wait:5000+commit:1`, 'ok'], { READ_STREAK: '5', FIRST_WRITE_S: '0' }, {}, { timeout: 150000 });
    const ps = r.prompts; const s = r.st;
    check('the reading lane still finishes', r.code === 0 && s && s.result === 'done', `${r.code} ${r.out.slice(-200)}`);
    check('a read streak sends the builder the write-first notice', ps.some((p) => /make the first change now/.test(p.text)), JSON.stringify(ps.map((p) => p.text.slice(0, 60))));
    check('the nudge is recorded as an interruption', !!s && (s.interruptions || []).some((x) => x.kind === 'write-nudge'), JSON.stringify(s && s.interruptions));
    check('the nudge is a runner notice, not a lead steer', !!s && !(s.steers || []).some((x) => /make the first change/.test(x.text) && x.by === 'ca steer'), JSON.stringify(s && s.steers));
  },
  async () => {
    const r = await lane('writer', brief, [`${reads(4)}+edit:src/a.mjs+${reads(4)}+edit:src/b.mjs+wait:5000+commit:1`, 'ok'], { READ_STREAK: '5', FIRST_WRITE_S: '0' }, {}, { timeout: 150000 });
    const ps = r.prompts; const s = r.st;
    check('a builder that writes between reads is not nudged', r.code === 0 && !ps.some((p) => /make the first change now/.test(p.text)) && !(s?.interruptions || []).some((x) => x.kind === 'write-nudge'), JSON.stringify(ps.map((p) => p.text.slice(0, 60))));
  },
  async () => {
    const r = await lane('off', 'Goal: one page.\nWRITE_FIRST: off\n1. Write page1.html. Commit.\nCHECK: node -e 0\n', [`${reads(8)}+wait:5000+commit:1`, 'ok'], { READ_STREAK: '5', FIRST_WRITE_S: '0' }, {}, { timeout: 150000 });
    const ps = r.prompts;
    check('WRITE_FIRST: off in the brief turns the nudge off', r.code === 0 && !ps.some((p) => /make the first change now/.test(p.text)), JSON.stringify(ps.map((p) => p.text.slice(0, 60))));
  },
]);

console.log(results.join('\n'));
const bad = results.filter((x) => x.startsWith('FAIL')).length;
console.log(bad ? `${bad} FAILED` : `all ${results.length} passed`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exitCode = bad ? 1 : 0;
