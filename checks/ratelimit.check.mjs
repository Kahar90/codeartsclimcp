import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { run, pool } from './lib/pool.mjs';
import { harness, ROOT, CA } from './lib/fakelane.mjs';
const { tmp, results, check, base, lane } = harness('ca-rate-', { max: 240, env: { RATE_BACKOFF_S: '1' } });
const timed = async (name, script, env = {}) => {
  const t0 = Date.now();
  const r = await lane(name, 'Reply done.\n', script, env, {}, { task: 'probe' });
  let turns = []; try { turns = fs.readFileSync(path.join(r.repo, 'fake-turns.log'), 'utf8').trim().split(/\r?\n/).filter(Boolean); } catch {}
  return { ...r, turns, ms: Date.now() - t0 };
};

const [rateThenOk, rateForever, netThenOk, badKeys] = await pool(4, [
  () => timed('rate-then-ok', ['rate', 'rate', 'rate', 'rate', 'ok'], { MAX_RETRIES: '3' }),
  () => timed('rate-forever', ['rate'], { MAX_RETRIES: '0', RATE_WAIT_S: '3' }),
  () => timed('net-then-ok', ['net', 'ok'], { MAX_RETRIES: '0' }),
  () => timed('bad-keys', ['auth']),
]);

let r = rateThenOk;
check('4 rate limits then an answer: lane DONE although MAX_RETRIES is 3', r.code === 0 && r.st?.result === 'done', `${r.code} ${r.out.split('\n').filter((l) => /===|rate|gave up/.test(l)).slice(-4).join(' | ')}`);
check('the abort after rate-limit retries is classed as rate, not other', r.st && r.st.interruptions.filter((i) => i.kind === 'rate').length === 4 && !r.st.interruptions.some((i) => i.kind === 'other'), JSON.stringify(r.st?.interruptions?.map((i) => i.kind)));
check('each rate limit was retried in the same lane (5 turns played)', r.turns.length === 5, r.turns.join(','));
check('the waits are logged as rate limited', /rate limited/.test(r.out));

r = rateForever;
check('past RATE_WAIT_S the rate limit counts as an interruption and the lane fails', r.code === 1 && r.st?.result === 'failed' && /gave up|interruptions/.test(r.st?.reason || r.out), `${r.code} ${r.st?.result} ${r.st?.reason}`);
check('it did not loop forever (under 60 s)', r.ms < 60000, `${r.ms} ms`);

r = netThenOk;
check('a network error waits for the network and resumes without using a retry (MAX_RETRIES 0, lane DONE)', r.code === 0 && r.st?.result === 'done' && r.turns.length === 2, `${r.code} ${r.st?.result} ${r.turns.join(',')} ${r.out.split(/\r?\n/).filter((l) => /network|===/.test(l)).slice(-3).join(' | ')}`);

{
  const repo = path.join(tmp, 'detach'); fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'checks', 'lib', 'fake-codearts.cjs'), path.join(repo, 'serve'));
  fs.writeFileSync(path.join(repo, 'fake-script.json'), '["ok"]'); fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-turns.log\n');
  fs.writeFileSync(path.join(repo, 'tasks', 'probe.md'), 'Reply done.\n'); fs.writeFileSync(path.join(repo, 'tasks', 'bad.md'), '1. x. Commit.\nCHECK: <exact command>\n');
  const g = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' }); g('init', '-q'); g('add', '-A'); g('-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init');
  const caRun = (args) => run(process.execPath, [CA, ...args], { cwd: repo, env: base, timeout: 120000 });
  let d = await caRun(['lane', repo, 'probe', '--detach']);
  const w = await caRun(['wait', 'detach--probe', '--timeout', '90', '--quiet']);
  check('lane --detach then an immediate wait finds the lane and gets its result', d.status === 0 && w.status === 0 && /"result":"done"/.test(w.stdout), `${d.status} ${w.status} ${(w.stdout + w.stderr).slice(-200)}`);
  d = await caRun(['lane', repo, 'bad', '--detach']);
  check('lane --detach reports a lane that cannot start, with its exit code', d.status === 2 && /did not start/.test(d.stderr) && /placeholder/.test(d.stderr), `${d.status} ${d.stderr.slice(0, 200)}`);
  check('the lane log stays out of git status', !/lane\.log/.test(g('status', '--short').stdout), g('status', '--short').stdout);
}

r = badKeys;
check('a sign-in error in the server log ends the lane with exit 3 and names the AK/SK', r.code === 3 && /AK\/SK/.test(r.out), `${r.code} ${r.out.split('\n').filter((l) => /===|keys|AK/.test(l)).slice(-3).join(' | ')}`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(results.join('\n'));
const fails = results.filter((x) => x.startsWith('FAIL')).length;
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
