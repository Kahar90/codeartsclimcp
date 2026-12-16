import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { run, pool } from './lib/pool.mjs';
import { harness, finish, ROOT, CA } from './lib/fakelane.mjs';
import { allReusable, fingerprintReuse } from '../runner/gate.mjs';
const { tmp, results, check, base } = harness('ca-partial-', { env: { CA_NO_UPDATE_CHECK: '1', MAX_FIXES: '1' } });
const counter = (n) => `node -e "require('fs').appendFileSync('tasks/work.lane/count${n}.txt','x')"`;
const failOnce = `node -e "const fs=require('fs');fs.appendFileSync('tasks/work.lane/count1.txt','x');if(!fs.existsSync('tasks/work.lane/once.txt')){fs.writeFileSync('tasks/work.lane/once.txt','1');console.log('first run fails');process.exit(3)}console.log('ok now')"`;
const mutate = `node -e "const fs=require('fs');fs.appendFileSync('tasks/work.lane/count1.txt','x');fs.writeFileSync('mutated.txt','m')"`;
const alwaysFail = `node -e "require('fs').appendFileSync('tasks/work.lane/count1.txt','x');console.log('boom');process.exit(3)"`;

async function lane(name, script, lines) {
  const repo = path.join(tmp, name); fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'checks/lib/fake-codearts.cjs'), path.join(repo, 'serve'));
  fs.writeFileSync(path.join(repo, 'fake-script.json'), JSON.stringify(script));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\n');
  fs.writeFileSync(path.join(repo, 'tasks', 'work.md'), `Goal: one page.\n1. Write page1.html. Commit.\n` + lines.map((c) => `CHECK: ${c}`).join('\n') + '\n');
  const g = (...args) => spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@local', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'fixture');
  const r = await run(process.execPath, [CA, 'lane', repo, 'work'], {
    cwd: repo, timeout: 90000, env: { ...base, LANE_TIMEOUT: '200', CODEARTS_CLI_AK: 'fake', CODEARTS_CLI_SK: 'fake' },
  });
  const read = (f) => { try { return fs.readFileSync(path.join(repo, f), 'utf8'); } catch { return ''; } };
  let st = null; try { st = JSON.parse(read('tasks/work.lane/state.json')); } catch {}
  const gateRows = (st?.gates || []).filter((x) => x.gate !== 'git clean');
  return { repo, code: r.status, out: (r.stdout || '') + (r.stderr || ''), st, gates: gateRows, workerChecks: st?.workerChecks || [],
    runs: (n) => read(`tasks/work.lane/count${n}.txt`).length, status: g('status', '--porcelain').stdout };
}

try {
  let scans = 0; let tree = 'a';
  const reuse = fingerprintReuse(() => { scans++; return tree; });
  check('G1 consecutive cached hits share one content scan', reuse.reuse('a') && reuse.reuse('a') && scans === 1, `scans ${scans}`);
  tree = 'b'; reuse.invalidate();
  check('G1 invalidation rescans and a mutation rejects the stale hit', !reuse.reuse('a') && scans === 2 && reuse.reuse('b') && scans === 2, `scans ${scans}`);
  const unreadable = fingerprintReuse(() => null);
  check('G1 an unreadable tree fails closed', !unreadable.reuse('a') && !unreadable.reuse(''), '');
  let pscans = 0; const measure = () => { pscans++; return 'ok'; };
  check('G2 parallel reuse validates every hit with one scan', allReusable(['ok', 'ok'], measure) && pscans === 1, `scans ${pscans}`);
  check('G2 parallel reuse refuses stale or missing sets (fail closed)', !allReusable(['ok', 'other'], measure) && !allReusable(['ok', null], measure) && pscans === 2, `scans ${pscans}`);

  const [r1, r2, r3, r4, r5] = await pool(4, [
    () => lane('fresh', ['commit:1+run:1'], [counter(1), counter(2)]),
    () => lane('stale', ['commit:1+run:1+commit:2+run:2+ok'], [counter(1), counter(2)]),
    () => lane('failed', ['commit:1+run:1'], [failOnce, counter(2)]),
    () => lane('mutate', ['commit:1+run:2+ok'], [mutate, counter(2)]),
    () => lane('stop', ['commit:1+run:2+ok', 'ok'], [alwaysFail, counter(2), counter(3)]),
  ]);
  const r = r1;
  check('S1 lane DONE', r.code === 0 && r.st?.result === 'done', `${r.code} ${r.st?.result}`);
  check('S1 fresh first check is not rerun merely because check 2 has no cached result', r.runs(1) === 1 && r.runs(2) === 1, `count1 ${r.runs(1)} count2 ${r.runs(2)}`);
  check('S1 the fresh check is reused and the missing check ran', r.gates.length === 2 && r.gates[0].reused === true && r.gates[0].ok && !r.gates[1].reused && r.gates[1].ok,
    JSON.stringify(r.gates.map((x) => [!!x.reused, x.ok])));

  check('S2 lane DONE', r2.code === 0 && r2.st?.result === 'done', `${r2.code} ${r2.st?.result}`);
  check('S2 the line a later commit made stale is rerun while the fresh line is reused', r2.runs(1) === 2 && r2.runs(2) === 1, `count1 ${r2.runs(1)} count2 ${r2.runs(2)}`);
  check('S2 the stale line is not marked reused and the fresh line is', r2.gates.length === 2 && !r2.gates[0].reused && r2.gates[0].ok && r2.gates[1].reused === true && r2.gates[1].ok,
    JSON.stringify(r2.gates.map((x) => [!!x.reused, x.ok])));

  check('S3 lane DONE after the rerun passes', r3.code === 0 && r3.st?.result === 'done', `${r3.code} ${r3.st?.result}`);
  check('S3 a failing worker run is never reused (it is rerun and now passes)', r3.workerChecks.some((x) => x.n === 1 && x.code === 3) && r3.runs(1) === 2 && r3.gates[0].ok === true && !r3.gates[0].reused,
    `wc ${JSON.stringify(r3.workerChecks.map((x) => [x.n, x.code]))} count1 ${r3.runs(1)} gates ${JSON.stringify(r3.gates.map((x) => [!!x.reused, x.ok]))}`);

  check('S4 lane DONE', r4.code === 0 && r4.st?.result === 'done', `${r4.code} ${r4.st?.result}`);
  check('S4 a mutation invalidates the later cached line and the committed result is rechecked', r4.runs(1) === 2 && r4.runs(2) === 3 && !r4.gates[1].reused && r4.gates[1].ok,
    `count1 ${r4.runs(1)} count2 ${r4.runs(2)} gates ${JSON.stringify(r4.gates.map((x) => [!!x.reused, x.ok]))}`);
  check('S4 completion leaves the working tree clean', !r4.status.trim(), r4.status);

  const c2 = counter(2), c3 = counter(3);
  const later = r5.gates.filter((g) => g.gate === c2 || g.gate === c3);
  const anyReused = r5.gates.some((g) => g.reused === true);
  check('S5 lane fails (the first check never passes)', r5.code !== 0, `${r5.code} ${r5.st?.result}`);
  check('S5 the later cached and uncached lines are neither accepted nor executed after the first failure', r5.runs(2) === 1 && r5.runs(3) === 0 && later.length === 0 && !anyReused,
    `count2 ${r5.runs(2)} count3 ${r5.runs(3)} laterRows ${later.length} reused ${anyReused} gates ${JSON.stringify(r5.gates.map((g) => ['..' + g.gate.slice(-8), !!g.reused, g.ok]))}`);
} finally {
  finish(results, tmp);
}
