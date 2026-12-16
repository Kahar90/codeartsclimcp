// Contract check for steer retention (spec A2, minimal) and retry scoping (spec A3). A lead steer stays in
// the inbox, and the blocker it answers stays open, until prompt_async accepts it; a failed send shows in
// state.steerError and the ca status --json row, and is retried. A blocker newer than the steer survives its
// delivery. A model-service retry counts only for the session and turn it came from: a step reviewer's 429
// retry must not turn a builder abort into a rate limit. End to end against the fake CodeArts server, plus
// the pure retry ledger in runner/errclass.mjs on a fake clock. A delivered steer starts a new builder turn in
// the fake, so each script ends with an ok turn for it.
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
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-steerdelivery-')));
const reg = path.join(tmp, 'registry'); fs.mkdirSync(reg);
const settings = path.join(tmp, 'settings.json'); fs.writeFileSync(settings, JSON.stringify({ security: { trustedFolders: [] } }));
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 300) : ''}`);
const base = { ...process.env, CA_REGISTRY: reg, CA_SETTINGS: settings, CA_DASH: '0', CA_NO_PLAN: '1', CODEARTS_EXE: process.execPath, STEP_REVIEW: '0', NO_REVIEW: '1',
  CODEARTS_CLI_AK: 'fake-ak', CODEARTS_CLI_SK: 'fake-sk', STALL_S: '120', THINK_S: '0', LANE_TIMEOUT: '240', NO_COMMIT_S: '600' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8', windowsHide: true });

// ---------- 1. the retry ledger (runner/errclass.mjs), on a fake clock ----------
const E = await import(pathToFileURL(path.join(ROOT, 'runner', 'errclass.mjs')).href);
check('errclass.mjs exports recordRetry and retryFor', typeof E.recordRetry === 'function' && typeof E.retryFor === 'function');
if (typeof E.recordRetry === 'function' && typeof E.retryFor === 'function') {
  const { classifyError, recordRetry, retryFor } = E;
  const abort = { name: 'MessageAbortedError', data: { message: 'Aborted' } };
  const T = 5_000_000; const R = {};
  // interleaved: builder turn 1 retries at T, reviewer turn 1 retries at T + 500, builder retries again in turn 2
  recordRetry(R, { sid: 'ses_build', turn: 1, at: T, message: 'HTTP 429 Too many requests' });
  recordRetry(R, { sid: 'ses_review', turn: 1, at: T + 500, message: 'Too many requests, the rate limit is 1000 tokens per minute' });
  const cls = (sid, turn, at) => classifyError(abort, { lastRetry: retryFor(R, sid, turn), now: at });
  check('builder abort 119,999 ms after its own retry in the same turn -> rate', cls('ses_build', 1, T + 119_999) === 'rate');
  check('builder abort 120,000 ms after its own retry -> not rate', cls('ses_build', 1, T + 120_000) === 'other');
  check('reviewer abort 119,999 ms after its own retry -> rate', cls('ses_review', 1, T + 500 + 119_999) === 'rate');
  check('reviewer abort 120,000 ms after its own retry -> not rate', cls('ses_review', 1, T + 500 + 120_000) === 'other');
  check('builder abort in a later turn: the earlier turn\'s retry does not count', cls('ses_build', 2, T + 1000) === 'other');
  check('a session with no retry of its own is not rate-limited by another session\'s retry', cls('ses_other', 1, T + 1000) === 'other');
  const R2 = {}; recordRetry(R2, { sid: 'ses_review', turn: 1, at: T, message: 'HTTP 429' });
  check('only a reviewer retried: a builder abort right after it -> not rate', classifyError(abort, { lastRetry: retryFor(R2, 'ses_build', 1), now: T + 10 }) === 'other');
  const R3 = {}; recordRetry(R3, { sid: 'ses_build', turn: 1, at: T, message: 'HTTP 429' });
  check('only the builder retried: a reviewer abort right after it -> not rate', classifyError(abort, { lastRetry: retryFor(R3, 'ses_review', 1), now: T + 10 }) === 'other');
  recordRetry(R3, { sid: 'ses_build', turn: 1, at: T + 2000, message: 'request 14290 failed' });
  check('the newest retry of a session replaces the older one', classifyError(abort, { lastRetry: retryFor(R3, 'ses_build', 1), now: T + 2100 }) === 'other');
}

// ---------- 2. lanes against the fake server ----------
function mkRepo(name, { script, review, brief = 'Goal: one page.\n1. Write page1.html. Commit.\nCHECK: node -e 0\n' }) {
  const repo = path.join(tmp, name); fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
  fs.copyFileSync(FAKE, path.join(repo, 'serve'));
  fs.writeFileSync(path.join(repo, 'fake-script.json'), JSON.stringify(script));
  if (review) fs.writeFileSync(path.join(repo, 'fake-review.json'), JSON.stringify(review));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\nserve\nfake-*.json\n');
  fs.writeFileSync(path.join(repo, 'tasks', 'work.md'), brief);
  g(repo, 'init', '-q'); g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'init');
  return { repo, id: `${name}--work` };
}
const stateOf = (repo) => { try { return JSON.parse(fs.readFileSync(path.join(repo, 'tasks', 'work.lane', 'state.json'), 'utf8')); } catch { return null; } };
const inbox = (repo) => { try { return fs.readdirSync(path.join(repo, 'tasks', 'work.lane', 'inbox')).filter((f) => f.endsWith('.txt')); } catch { return []; } };
const jsonl = (repo, f) => { try { return fs.readFileSync(path.join(repo, f), 'utf8').trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const waitUntil = async (pred, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const v = pred(); if (v) return v; await sleep(100); } return null; };
const ca = (env, ...args) => run(process.execPath, [CA, ...args], { env, timeout: 60000 });

// A steer that prompt_async keeps rejecting: the file and the blocker stay, the failure is visible.
async function rejected() {
  const f = mkRepo('reject', { script: ['ask:which file should I edit?+wait:30000+commit:1', 'ok'] });
  const env = { ...base, FAKE_PROMPT_FAIL: 'steer-reject' };
  await ca(env, 'lane', f.repo, 'work', '--detach');
  const q = await waitUntil(() => stateOf(f.repo)?.blocker?.kind === 'question', 60000);
  await ca(env, 'steer', f.id, 'steer-reject: edit page1.html');
  const failedOnce = await waitUntil(() => jsonl(f.repo, 'fake-prompt-fails.log').length >= 2, 20000);
  await sleep(2500);
  const st = stateOf(f.repo);
  const row = (() => { const r = spawnSync(process.execPath, [CA, 'status', '--json'], { env, encoding: 'utf8' }); try { return JSON.parse(r.stdout).find((x) => x.id === f.id); } catch { return null; } })();
  await ca(env, 'stop', f.id); await sleep(1500);
  return { q, failedOnce, st, row, files: inbox(f.repo), fails: jsonl(f.repo, 'fake-prompt-fails.log'), prompts: jsonl(f.repo, 'fake-prompts.log') };
}
// A steer rejected twice, then accepted: delivered exactly once, then the file and the blocker are gone.
async function retried() {
  const f = mkRepo('retry', { script: ['ask:which file should I edit?+wait:20000+commit:1', 'ok'] });
  const env = { ...base, FAKE_PROMPT_FAIL: 'steer-retry', FAKE_PROMPT_FAIL_N: '2' };
  await ca(env, 'lane', f.repo, 'work', '--detach');
  await waitUntil(() => stateOf(f.repo)?.blocker?.kind === 'question', 60000);
  await ca(env, 'steer', f.id, 'steer-retry: edit page1.html');
  const delivered = await waitUntil(() => jsonl(f.repo, 'fake-prompts.log').some((p) => /steer-retry/.test(p.text)), 30000);
  await sleep(3000);
  const st = stateOf(f.repo);
  const done = await waitUntil(() => stateOf(f.repo)?.result, 90000);
  const end = stateOf(f.repo);
  await ca(env, 'stop', f.id); await sleep(1000);
  return { delivered, st, done, end, files: inbox(f.repo), fails: jsonl(f.repo, 'fake-prompt-fails.log'), prompts: jsonl(f.repo, 'fake-prompts.log') };
}
// A slow delivery (prompt_async answers after 14 s): during it the file and the answered blocker stay; a
// second question asked during the delivery is still open after it.
async function slow() {
  const f = mkRepo('slow', { script: ['ask:first question+wait:9000+ask:second question+wait:25000+commit:1', 'ok'] });
  const env = { ...base, FAKE_PROMPT_DELAY: 'steer-slow', FAKE_PROMPT_DELAY_MS: '14000' };
  await ca(env, 'lane', f.repo, 'work', '--detach');
  await waitUntil(() => /first question/.test(stateOf(f.repo)?.blocker?.text || ''), 60000);
  const steerAt = Date.now();
  await ca(env, 'steer', f.id, 'steer-slow: answer to the first question');
  await sleep(Math.max(0, steerAt + 5000 - Date.now()));
  const during = { st: stateOf(f.repo), files: inbox(f.repo), accepted: jsonl(f.repo, 'fake-prompts.log').some((p) => /steer-slow/.test(p.text)) };
  await waitUntil(() => jsonl(f.repo, 'fake-prompts.log').some((p) => /steer-slow/.test(p.text)), 40000);
  await sleep(3000);
  const after = { st: stateOf(f.repo), files: inbox(f.repo) };
  await ca(env, 'stop', f.id); await sleep(1000);
  return { during, after };
}
// A step reviewer's 429 retry, then a bare abort of the builder turn: the abort is not a rate limit. Two
// steps, so step 1 gets a step review (not the speculative final review), and a registry of its own, so the
// other lanes of this check do not defer that step review.
async function crossRetry() {
  const own = path.join(tmp, 'registry-cross'); fs.mkdirSync(own);
  const f = mkRepo('cross', {
    brief: 'Goal: two pages.\n1. Write page1.html. Commit.\n2. Write page2.html. Commit.\nCHECK: node -e 0\n',
    script: ['commit:1+wait:8000+abortturn', 'commit:2'],
    review: [['STEP VERDICT', 'STEP VERDICT: ok', { retry: 'HTTP 429 Too many requests' }], ['VERDICT', '1. DONE\nVERDICT: ready']],
  });
  const r = await run(process.execPath, [CA, 'lane', f.repo, 'work'], { cwd: f.repo, env: { ...base, CA_REGISTRY: own, STEP_REVIEW: '1', NO_REVIEW: '0', FAKE_STEP_REVIEW_MS: '500', MAX_RETRIES: '3' }, timeout: 200000 });
  return { code: r.status, st: stateOf(f.repo), out: (r.stdout || '') + (r.stderr || '') };
}
// The builder's turn reports a 429 retry, a lead steer lands in that busy turn, then the turn aborts: the
// steer joins the running turn, so the abort still finds its own turn's retry and is classed as rate.
async function steerThenRate() {
  const f = mkRepo('steerrate', { script: ['retry:Too many requests, the rate limit is 1000 tokens per minute+wait:9000+abortturn', 'commit:1', 'ok'] });
  const env = { ...base, RATE_BACKOFF_S: '1' };
  await ca(env, 'lane', f.repo, 'work', '--detach');
  await waitUntil(() => fs.existsSync(path.join(f.repo, 'fake-turns.log')), 60000);
  await sleep(1500);
  await ca(env, 'steer', f.id, 'steer-rate: keep going');
  const end = await waitUntil(() => stateOf(f.repo)?.result && stateOf(f.repo), 120000);
  await ca(env, 'stop', f.id); await sleep(500);
  return { end, prompts: jsonl(f.repo, 'fake-prompts.log'), aborts: jsonl(f.repo, 'fake-aborts.log') };
}
// A steer prompt_async rejects when the turn has ended: send() puts back what it marked, so the lane is not
// left busy while its gates run (the CHECK line holds the gate for 8 s so the state can be read there).
async function rejectedAtIdle() {
  const f = mkRepo('idlereject', { script: ['commit:1+wait:5000', 'ok'], brief: 'Goal: one page.\n1. Write page1.html. Commit.\nCHECK: node -e "setTimeout(() => {}, 8000)"\n' });
  const env = { ...base, FAKE_PROMPT_FAIL: 'steer-idle' };
  await ca(env, 'lane', f.repo, 'work', '--detach');
  await waitUntil(() => fs.existsSync(path.join(f.repo, 'fake-turns.log')), 60000);
  await ca(env, 'steer', f.id, 'steer-idle: one more thing');
  const gate = await waitUntil(() => { const st = stateOf(f.repo); return st?.phase === 'gate' && /running check/.test(st.activity || '') && jsonl(f.repo, 'fake-prompt-fails.log').length >= 1 ? st : null; }, 60000);
  await ca(env, 'stop', f.id); await sleep(500);
  return { gate };
}
const [A, B, C, D, E2, F] = await pool(6, [rejected, retried, slow, crossRetry, steerThenRate, rejectedAtIdle]);

check('rejected steer: the question became a blocker first', !!A.q, JSON.stringify(A.st?.blocker));
check('rejected steer: prompt_async was tried and rejected (retried, not dropped)', !!A.failedOnce && A.fails.length >= 2 && !A.prompts.some((p) => /steer-reject/.test(p.text)), `fails ${A.fails.length}`);
check('rejected steer: the inbox file stays', A.files.length === 1, JSON.stringify(A.files));
check('rejected steer: the blocker it answers stays open', A.st?.blocker?.kind === 'question', JSON.stringify(A.st?.blocker));
check('rejected steer: state.steerError records the failure', !!A.st?.steerError && /500|injected/i.test(String(A.st.steerError.error || '')), JSON.stringify(A.st?.steerError));
check('rejected steer: ca status --json shows the failure on the lane row', !!A.row?.steerError, JSON.stringify(A.row?.steerError));
check('rejected steer: no steer is recorded as delivered', !(A.st?.steers || []).some((s) => s.by === 'ca steer'), JSON.stringify(A.st?.steers));

check('retried steer: delivered after two rejections, exactly once', !!B.delivered && B.fails.length === 2 && B.prompts.filter((p) => /steer-retry/.test(p.text)).length === 1, `fails ${B.fails.length} prompts ${B.prompts.filter((p) => /steer-retry/.test(p.text)).length}`);
check('retried steer: the inbox file is gone and the answered blocker is cleared', B.files.length === 0 && !B.st?.blocker, `${JSON.stringify(B.files)} ${JSON.stringify(B.st?.blocker)}`);
check('retried steer: the error is cleared and one accepted steer is recorded', !B.st?.steerError && (B.st?.steers || []).filter((s) => s.by === 'ca steer').length === 1, `${JSON.stringify(B.st?.steerError)} ${JSON.stringify(B.st?.steers)}`);
check('retried steer: the lane still ends done', B.end?.result === 'done', `${B.end?.result} ${B.end?.reason}`);

check('slow delivery: while prompt_async is pending the inbox file stays', !C.during.accepted && C.during.files.length === 1, `accepted ${C.during.accepted} files ${JSON.stringify(C.during.files)}`);
check('slow delivery: while prompt_async is pending the answered blocker stays', /first question/.test(C.during.st?.blocker?.text || ''), JSON.stringify(C.during.st?.blocker));
check('slow delivery: after acceptance the file is gone', C.after.files.length === 0, JSON.stringify(C.after.files));
check('slow delivery: a question asked during the delivery is still open after it', /second question/.test(C.after.st?.blocker?.text || ''), JSON.stringify(C.after.st?.blocker));

const buildIntr = (D.st?.interruptions || []).filter((i) => i.phase === 'build' || i.phase === 'fix');
check('cross-session retry: a step review ran during the builder turn (the fixture works)', (D.st?.stepReviews || []).length >= 1, `${(D.st?.stepReviews || []).length}`);
check('cross-session retry: the builder abort is not classed as rate', buildIntr.length >= 1 && !buildIntr.some((i) => i.kind === 'rate'), JSON.stringify(buildIntr));
check('cross-session retry: the lane recovers and ends done', D.code === 0 && D.st?.result === 'done', `${D.code} ${D.st?.result} ${D.st?.reason}`);

const steerP = E2.prompts.find((p) => /steer-rate/.test(p.text));
const rateAt = (E2.end?.interruptions || []).find((i) => i.kind === 'rate')?.at;
const intrKinds = (E2.end?.interruptions || []).filter((i) => i.phase === 'build' || i.phase === 'fix').map((i) => i.kind);
check('steer then rate: the steer was accepted inside the turn, before the abort', !!steerP && !!rateAt && steerP.t < rateAt, `steer ${steerP?.t} rate ${rateAt}`);
check('steer then rate: the abort after the turn\'s 429 retry is classed as rate, not other', intrKinds.includes('rate') && !intrKinds.includes('other'), JSON.stringify(intrKinds));
check('steer then rate: the lane ends done', E2.end?.result === 'done', `${E2.end?.result} ${E2.end?.reason}`);

check('rejected steer at turn end: the lane is not left busy while its gates run', !!F.gate && F.gate.busy === false, JSON.stringify(F.gate && { phase: F.gate.phase, busy: F.gate.busy, activity: F.gate.activity }));

for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fails ? 1 : 0);
