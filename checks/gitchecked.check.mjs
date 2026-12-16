// Contract check for checked git (spec A1). A git result that decides a write, reuse, approval, review,
// acceptance or merge must carry its exit status: runner/common.mjs gitRun() returns { code, out, err }
// with untrimmed output, parseStatus() reads NUL-delimited porcelain status and returns null when the
// status is unknown, parseHead() accepts only a full commit id. Then end to end against the fake CodeArts
// server: an unreadable index, an invalid HEAD, a reviewer that moves HEAD, failed staging and a second
// edit to an already-dirty file never end a lane `done`; a landing whose destination status fails leaves
// the destination and the clone untouched. A clean control still ends done and lands.
import './lib/offline.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run, pool } from './lib/pool.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CA = path.join(ROOT, 'runner', 'ca.mjs');
const FAKE = path.join(ROOT, 'checks', 'lib', 'fake-codearts.cjs');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-gitchecked-')));
const reg = path.join(tmp, 'registry'); fs.mkdirSync(reg);
const settings = path.join(tmp, 'settings.json'); fs.writeFileSync(settings, JSON.stringify({ security: { trustedFolders: [] } }));
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 300) : ''}`);
const base = { ...process.env, CA_REGISTRY: reg, CA_SETTINGS: settings, CA_DASH: '0', CA_NO_PLAN: '1', CODEARTS_EXE: process.execPath, STEP_REVIEW: '0', NO_REVIEW: '0',
  CODEARTS_CLI_AK: 'fake-ak', CODEARTS_CLI_SK: 'fake-sk', STALL_S: '60', THINK_S: '0', LANE_TIMEOUT: '240', MAX_FIXES: '1', REVIEW_FIXES: '0',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 'a@b' };
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8', windowsHide: true });

// ---------- 1. the checked git API (runner/common.mjs) ----------
const C = await import(pathToFileURL(path.join(ROOT, 'runner', 'common.mjs')).href);
check('common.mjs exports gitRun, parseStatus and parseHead', ['gitRun', 'parseStatus', 'parseHead'].every((k) => typeof C[k] === 'function'));
if (['gitRun', 'parseStatus', 'parseHead'].every((k) => typeof C[k] === 'function')) {
  const { gitRun, parseStatus, parseHead } = C;
  const spawnFail = gitRun(path.join(tmp, 'no-such-folder'), 'status', '--porcelain=v1', '-z');
  check('gitRun: a spawn failure is a failed result with a reason, not empty success', spawnFail && spawnFail.code !== 0 && String(spawnFail.err || '').length > 0, JSON.stringify(spawnFail));
  check('parseStatus: a spawn failure is unknown (null), not a clean tree', parseStatus(spawnFail) === null, JSON.stringify(parseStatus(spawnFail)));
  const notRepo = path.join(tmp, 'not-a-repo'); fs.mkdirSync(notRepo);
  const e128 = gitRun(notRepo, 'status', '--porcelain=v1', '-z');
  check('gitRun: exit 128 with empty output keeps the code', e128.code === 128 && e128.out === '' && /not a git repository/i.test(e128.err), JSON.stringify(e128));
  check('parseStatus: exit 128 with empty output is unknown (null)', parseStatus(e128) === null);
  check('parseStatus: exit 128 with partial output is unknown (null)', parseStatus({ code: 128, out: ' M a.txt\0', err: 'fatal: index file corrupt' }) === null);
  check('parseStatus: exit 0 with no output is a clean tree ([])', JSON.stringify(parseStatus({ code: 0, out: '', err: '' })) === '[]');
  // partial output from real git: ls-tree prints a.txt, then fails on the missing subtree z/
  const part = path.join(tmp, 'partial'); fs.mkdirSync(path.join(part, 'z'), { recursive: true }); g(part, 'init', '-q');
  fs.writeFileSync(path.join(part, 'a.txt'), '1\n'); fs.writeFileSync(path.join(part, 'z', 'b.txt'), '2\n'); g(part, 'add', '-A'); g(part, 'commit', '-qm', 'first');
  const sub = g(part, 'rev-parse', 'HEAD:z').stdout.trim();
  fs.rmSync(path.join(part, '.git', 'objects', sub.slice(0, 2), sub.slice(2)), { force: true });
  const pl = gitRun(part, 'ls-tree', '-r', '--name-only', 'HEAD');
  check('gitRun: a partial result keeps its failing exit code and the untrimmed partial output', pl.code !== 0 && pl.code !== null && pl.out === 'a.txt\n', JSON.stringify(pl));
  // NUL-delimited status from real git: staged, unstaged, renamed, untracked, spaces and non-ASCII names
  const st = path.join(tmp, 'status'); fs.mkdirSync(st); g(st, 'init', '-q');
  for (const f of ['staged.txt', 'unstaged.txt', 'old name.txt']) fs.writeFileSync(path.join(st, f), `${f}\n`);
  g(st, 'add', '-A'); g(st, 'commit', '-qm', 'base');
  fs.writeFileSync(path.join(st, 'staged.txt'), 'changed\n'); g(st, 'add', 'staged.txt');
  fs.writeFileSync(path.join(st, 'unstaged.txt'), 'changed\n');
  g(st, 'mv', 'old name.txt', 'new name.txt');
  fs.writeFileSync(path.join(st, 'untracked café.txt'), 'x\n');
  const entries = parseStatus(gitRun(st, 'status', '--porcelain=v1', '-z', '--untracked-files=all'));
  const byPath = Object.fromEntries((entries || []).map((e) => [e.path, e]));
  check('parseStatus: reads staged, unstaged, renamed and untracked paths verbatim (no quoting)', entries && ['staged.txt', 'unstaged.txt', 'new name.txt', 'untracked café.txt'].every((p) => byPath[p]) && entries.length === 4, JSON.stringify(entries));
  check('parseStatus: a rename keeps its source path and does not become a separate entry', byPath['new name.txt']?.orig === 'old name.txt' && !byPath['old name.txt'], JSON.stringify(byPath['new name.txt']));
  check('parseStatus: entries keep the two-letter status', byPath['staged.txt']?.xy === 'M ' && byPath['unstaged.txt']?.xy === ' M' && byPath['untracked café.txt']?.xy === '??', JSON.stringify(entries));
  const sha = g(st, 'rev-parse', 'HEAD').stdout.trim();
  check('parseHead: a full commit id from a successful rev-parse', parseHead({ code: 0, out: `${sha}\n`, err: '' }) === sha);
  check('parseHead: a short or malformed id is null', parseHead({ code: 0, out: 'abc1234\n', err: '' }) === null && parseHead({ code: 0, out: '', err: '' }) === null);
  check('parseHead: a failed rev-parse is null even with output', parseHead({ code: 128, out: `${sha}\n`, err: 'fatal' }) === null && parseHead({ code: null, out: '', err: 'spawn git ENOENT' }) === null);
}

// ---------- 2. lanes: unknown git state never ends done ----------
function mkRepo(name, { script, review, prep }) {
  const repo = path.join(tmp, name); fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
  fs.copyFileSync(FAKE, path.join(repo, 'serve'));
  fs.writeFileSync(path.join(repo, 'fake-script.json'), JSON.stringify(script));
  if (review) fs.writeFileSync(path.join(repo, 'fake-review.json'), JSON.stringify(review));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\nserve\nfake-*.json\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'original\n');
  // The worker commits here (COMMIT: worker): these guards gate the worker's own commits; the runner's commits
  // have checks/runnercommit.check.mjs.
  fs.writeFileSync(path.join(repo, 'tasks', 'work.md'), 'Goal: one page.\n1. Write page1.html. Commit.\nCHECK: node -e 0\nCOMMIT: worker\nHANDTEST: on\n');
  g(repo, 'init', '-q'); g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'init');
  if (prep) prep(repo);
  return repo;
}
async function lane(name, opts) {
  const repo = mkRepo(name, opts);
  const r = await run(process.execPath, [CA, 'lane', repo, 'work'], { cwd: repo, env: { ...base, ...(opts.env || {}) }, timeout: 230000 });
  let st = null; try { st = JSON.parse(fs.readFileSync(path.join(repo, 'tasks', 'work.lane', 'state.json'), 'utf8')); } catch {}
  const log = g(repo, 'log', '--format=%s%n%b').stdout || '';
  return { repo, code: r.status ?? -1, st, out: (r.stdout || '') + (r.stderr || ''), log };
}
const REVIEWER_COMMITS = [['VERDICT', '1. DONE\nVERDICT: ready', { commit: ['stray.txt=moved by the reviewer'] }]];
const [clean, index, head, mover, staging, baseline, baselineOk] = await pool(4, [
  () => lane('clean', { script: ['commit:1'] }),
  () => lane('index', { script: ['commit:1+write:.git/index=garbage', 'ok'] }),
  () => lane('head', { script: ['commit:1+write:.git/HEAD=ref: refs/heads/nope', 'ok'] }),
  () => lane('mover', { script: ['commit:1'], review: REVIEWER_COMMITS }),
  // the worker writes its step, stages good.txt, then a file git cannot stage appears and its own commit was
  // refused (its reply): the runner's fallback commit must not commit the half-staged index
  () => lane('staging', {
    script: ['write:page1.html=<p>thing 1</p>+write:good.txt=good+stage:good.txt+write:bad.txt=bad', 'ok'],
    env: { FAKE_CHAIN_REPLY: "fatal: Unable to create '.git/index.lock': Permission denied" },
    prep: (repo) => { fs.writeFileSync(path.join(repo, '.gitattributes'), 'bad.txt filter=broken\n'); g(repo, 'add', '.gitattributes'); g(repo, 'commit', '-qm', 'attributes'); g(repo, 'config', 'filter.broken.clean', 'false'); g(repo, 'config', 'filter.broken.required', 'true'); },
  }),
  // a.txt is dirty before the lane starts; the worker edits it again (same status " M") and leaves it uncommitted
  () => lane('baseline', { script: ['stepfile:1+write:a.txt=second edit', 'ok'], prep: (repo) => fs.writeFileSync(path.join(repo, 'a.txt'), 'first edit\n') }),
  () => lane('baselineok', { script: ['stepfile:1'], prep: (repo) => fs.writeFileSync(path.join(repo, 'a.txt'), 'first edit\n') }),
]);
const brief = (l) => `exit ${l.code} ${l.st?.result} ${l.st?.verdict || ''} ${oneLine(l.st?.reason)}`;
function oneLine(s) { return String(s || '').replace(/\s+/g, ' ').slice(0, 160); }

check('clean control: the lane ends done, exit 0', clean.code === 0 && clean.st?.result === 'done' && clean.st?.verdict === 'ready', brief(clean));
check('unreadable index (git status exit 128, empty output): the lane ends unverified, exit 4', index.code === 4 && index.st?.result === 'unverified', brief(index));
check('unreadable index: the reason names git, not a check failure', /git/i.test(`${index.st?.reason || ''} ${JSON.stringify(index.st?.end || {})}`), oneLine(index.st?.reason));
check('invalid HEAD after the step: the lane does not end done', head.code !== 0 && head.st?.result !== 'done', brief(head));
check('reviewer moves HEAD during the final review: the lane does not end done', mover.code !== 0 && mover.st?.result !== 'done', brief(mover));
check('failed staging: the runner never commits the half-staged index', !/committed by the runner/.test(staging.log) && g(staging.repo, 'diff', '--cached', '--name-only').stdout.includes('good.txt'), staging.log.split('\n').filter(Boolean).slice(0, 4).join(' | '));
check('failed staging: the lane does not end done and a gate names the staging failure', staging.code !== 0 && staging.st?.result !== 'done' && (staging.st?.gates || []).some((x) => !x.ok && /stag|git add/i.test(x.detail || '')), `${brief(staging)} ${JSON.stringify((staging.st?.gates || []).filter((x) => !x.ok).map((x) => x.detail)).slice(0, 200)}`);
check('second edit to an already-dirty file: the lane does not end done', baseline.code !== 0 && baseline.st?.result !== 'done', brief(baseline));
check('second edit to an already-dirty file: a failing gate names a.txt', (baseline.st?.gates || []).some((x) => !x.ok && /a\.txt/.test(x.detail || '')), JSON.stringify((baseline.st?.gates || []).filter((x) => !x.ok).map((x) => x.detail)).slice(0, 200));
check('an already-dirty file the worker leaves alone still does not block the lane', baselineOk.code === 0 && baselineOk.st?.result === 'done', brief(baselineOk));

// ---------- 3. ca workspace --land: a failed destination status lands nothing ----------
function workspace(name) {
  const main = path.join(tmp, name); fs.mkdirSync(main);
  g(main, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(main, 'a.txt'), 'a\n'); g(main, 'add', '-A'); g(main, 'commit', '-qm', 'init');
  const mk = spawnSync(process.execPath, [CA, 'workspace', main, 'w'], { env: base, encoding: 'utf8' });
  const clone = path.join(tmp, `${name}-wt-w`);
  fs.writeFileSync(path.join(clone, 'b.txt'), 'b\n'); g(clone, 'add', '-A'); g(clone, 'commit', '-qm', 'lane work');
  return { main, clone, made: mk.status === 0 };
}
const bad = workspace('landbad');
const headBefore = g(bad.main, 'rev-parse', 'HEAD').stdout.trim();
// a config value only git status rejects: status exits 128 with empty output, fetch and merge still work
g(bad.main, 'config', 'status.showUntrackedFiles', 'bogus');
const lb = spawnSync(process.execPath, [CA, 'workspace', '--land', bad.main, 'w'], { env: base, encoding: 'utf8' });
check('land when the destination status fails: fails (non-zero exit)', bad.made && lb.status !== 0, `${lb.status} ${(lb.stdout + lb.stderr).slice(0, 200)}`);
check('land when the destination status fails: no fetch, no merge, the clone is kept',
  !fs.existsSync(path.join(bad.main, '.git', 'FETCH_HEAD')) && g(bad.main, 'rev-parse', 'HEAD').stdout.trim() === headBefore && fs.existsSync(bad.clone),
  `fetch_head ${fs.existsSync(path.join(bad.main, '.git', 'FETCH_HEAD'))} clone ${fs.existsSync(bad.clone)}`);
const good = workspace('landgood');
const lg = spawnSync(process.execPath, [CA, 'workspace', '--land', good.main, 'w'], { env: base, encoding: 'utf8' });
check('land control: a clean destination lands the lane and removes the clone', lg.status === 0 && fs.existsSync(path.join(good.main, 'b.txt')) && !fs.existsSync(good.clone), `${lg.status} ${(lg.stdout + lg.stderr).slice(0, 200)}`);

// ---------- 4. ca workspace: the lane branch's base comes from a checked read ----------
// an unborn HEAD (no commit yet): the branch read fails, so no clone is made and nothing is branched
const unborn = path.join(tmp, 'unborn'); fs.mkdirSync(unborn); g(unborn, 'init', '-q', '-b', 'main');
const ub = spawnSync(process.execPath, [CA, 'workspace', unborn, 'w'], { env: base, encoding: 'utf8' });
check('workspace when the current branch cannot be read: fails closed, names the branch read, makes no clone',
  ub.status !== 0 && /current branch/.test(ub.stdout + ub.stderr) && !fs.existsSync(path.join(tmp, 'unborn-wt-w')), `${ub.status} ${(ub.stdout + ub.stderr).slice(0, 200)}`);
// a detached HEAD: the lane branch starts at that commit, not at the clone's default branch
const det = path.join(tmp, 'detached'); fs.mkdirSync(det); g(det, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(det, 'a.txt'), '1\n'); g(det, 'add', '-A'); g(det, 'commit', '-qm', 'one');
const first = g(det, 'rev-parse', 'HEAD').stdout.trim();
fs.writeFileSync(path.join(det, 'a.txt'), '2\n'); g(det, 'commit', '-qam', 'two'); g(det, 'checkout', '-q', first);
const dw = spawnSync(process.execPath, [CA, 'workspace', det, 'w'], { env: base, encoding: 'utf8' });
const detClone = path.join(tmp, 'detached-wt-w');
check('workspace from a detached HEAD: the lane branch starts at that commit', dw.status === 0 && fs.existsSync(detClone) && g(detClone, 'rev-parse', 'HEAD').stdout.trim() === first, `${dw.status} ${(dw.stdout + dw.stderr).slice(0, 200)}`);

for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fails ? 1 : 0);
