// loopback network, so checks that start a local server hang or fail in the worker's own shell. The runner
import fs from 'node:fs';
import path from 'node:path';
import { pool } from './lib/pool.mjs';
import { harness, finish, jsonl } from './lib/fakelane.mjs';
const { tmp, results, check, lane } = harness('ca-checksvc-');
// CHECK 1 counts its runs and serves HTTP on loopback; CHECK 2 fails unless page2.html exists.
const C1 = 'node -e "require(\'fs\').appendFileSync(\'tasks/work.lane/count1.txt\',\'x\');const s=require(\'http\').createServer((q,r)=>r.end(\'pong\')).listen(0,\'127.0.0.1\',async()=>{const t=await (await fetch(\'http://127.0.0.1:\'+s.address().port)).text();console.log(\'got \'+t);s.close()})"';
const C2 = 'node -e "require(\'fs\').appendFileSync(\'tasks/work.lane/count2.txt\',\'x\');if(!require(\'fs\').existsSync(\'page2.html\')){console.log(\'boom: page2 missing\');process.exit(3)}console.log(\'page2 ok\')"';
const brief = `Goal: two pages.\n1. Write page1.html. Commit.\n2. Write page2.html. Commit.\nCHECK: ${C1}\nCHECK: ${C2}\n`;

const [rA, rB] = await pool(4, [
  () => lane('svc', brief, ['commit:1+run:2+run:+run:9+commit:2+run:all+ok']),
  () => lane('stale', brief, ['commit:1+commit:2+run:all+commit:3+ok']),
]);
const r = rA;
const runs = jsonl(path.join(r.repo, 'fake-checks.log'));
check('lane ends DONE', r.code === 0 && r.st?.result === 'done', `${r.code} ${r.st?.result} ${r.st?.reason || ''}`);
check('the helper exists at tasks/work.lane/check.mjs', fs.existsSync(path.join(r.repo, 'tasks', 'work.lane', 'check.mjs')));
check('the first build prompt tells the worker about the helper', /node tasks\/work\.lane\/check\.mjs/.test(r.prompts.find((p) => p.agent !== 'plan')?.text || ''), (r.prompts[0]?.text || '').slice(-400));
const early = runs.find((x) => x.arg === '2');
check('run 2 before page2 exists: exit code 3 passes through and the output is printed', early && early.code === 3 && /boom: page2 missing/.test(early.out), JSON.stringify(early));
const list = runs.find((x) => x.arg === '');
check('no argument lists the CHECK lines with their numbers (exit 0)', list && list.code === 0 && /1[.):]/.test(list.out) && /count1/.test(list.out) && /count2/.test(list.out), JSON.stringify(list).slice(0, 300));
const bad = runs.find((x) => x.arg === '9');
check('a CHECK number that does not exist exits 2 with a message', bad && bad.code === 2 && /no CHECK|1 to 2|out of range/i.test(bad.out), JSON.stringify(bad));
const all = runs.find((x) => x.arg === 'all');
check('run all after both commits: exit 0, the loopback check ran outside the sandbox and printed "got pong"', all && all.code === 0 && /got pong/.test(all.out) && /page2 ok/.test(all.out), JSON.stringify(all).slice(0, 300));
const wc = r.st?.workerChecks || [];
check('state.workerChecks records every run with n, cmd, code, ms, head and clean', wc.length >= 4 && wc.every((x) => Number.isFinite(x.n) && typeof x.cmd === 'string' && Number.isFinite(x.code) && Number.isFinite(x.ms) && x.head && typeof x.clean === 'boolean'), JSON.stringify(wc).slice(0, 300));
check('the gate reused the green results on the same HEAD (reused: true, no rerun)', (r.st?.gates || []).filter((x) => x.gate !== 'git clean').every((x) => x.ok && x.reused === true) && r.count1 === 1 && r.count2 === 2,
  `count1 ${r.count1} count2 ${r.count2} gates ${JSON.stringify((r.st?.gates || []).map((x) => [x.gate.slice(0, 20), x.ok, x.reused]))}`);
check('the request and result files leave the work tree clean', !/tasks\/work\.lane/.test(r.status) && !/check/.test(r.status), r.status);

check('a commit after the worker run: lane DONE and the gate ran both checks again (no reuse)', rB.code === 0 && rB.count1 === 2 && rB.count2 === 2 && !(rB.st?.gates || []).some((x) => x.reused),
  `${rB.code} count1 ${rB.count1} count2 ${rB.count2}`);

finish(results, tmp);
