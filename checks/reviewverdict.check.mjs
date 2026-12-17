// Contract check for a final review that ends without a usable verdict (runner/lane.mjs finishFinalReview),
// end to end against the fake CodeArts server. Private registry and settings, no real CodeArts.
//  - a review with no VERDICT line: the runner asks the SAME review session once for only that line; a
//    reply with the line completes the review, a reply without it ends the lane "needs review"
//  - a content-filter refusal ("The current content involves sensitive information. Please try a new
//    topic."): one fresh review session with the same model and prompt; a second refusal ends the lane
//    "needs review" and the end reason names the refusal
//  - the same refusal as a session error (MaaS HTTP 403 ModelArts.81011, as bench run v2-S-v2n-3 got it):
//    the same one fresh review session, never "failed (auth)" with exit 3; a builder turn refused that way
//    gets one fresh session, and a second refusal fails the lane with exit 1 naming the content filter
import './lib/offline.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, pool } from './lib/pool.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CA = path.join(ROOT, 'runner', 'ca.mjs');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-reviewverdict-')));
const reg = path.join(tmp, 'registry'); fs.mkdirSync(reg);
const settings = path.join(tmp, 'settings.json'); fs.writeFileSync(settings, JSON.stringify({ security: { trustedFolders: [] } }));
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 300) : ''}`);
const base = { ...process.env, CA_REGISTRY: reg, CA_SETTINGS: settings, CA_DASH: '0', CODEARTS_EXE: process.execPath,
  CODEARTS_CLI_AK: 'fake-ak', CODEARTS_CLI_SK: 'fake-sk', STALL_S: '60', THINK_S: '0', LANE_TIMEOUT: '240', FAKE_REVIEW_MS: '800' };
delete base.NO_REVIEW; delete base.REVIEW_FIXES; delete base.STEP_REVIEW;
const REFUSAL = '\n\nThe current content involves sensitive information. Please try a new topic.';
const ASK = 'only that line';
async function lane(name, review, script = ['steps:1', 'ok'], env = {}) {
  const repo = path.join(tmp, name); fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'checks', 'lib', 'fake-codearts.cjs'), path.join(repo, 'serve'));
  fs.writeFileSync(path.join(repo, 'fake-script.json'), JSON.stringify(script));
  fs.writeFileSync(path.join(repo, 'fake-review.json'), JSON.stringify(review));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\n');
  fs.writeFileSync(path.join(repo, 'tasks', 'work.md'), 'Goal: one page.\n1. Write page1.html. Commit.\nCHECK: node -e 0\n');
  const g = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  g('init', '-q'); g('add', '-A'); g('-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init');
  const r = await run(process.execPath, [CA, 'lane', repo, 'work'], { cwd: repo, env: { ...base, ...env }, timeout: 200000 });
  const read = (f) => { try { return fs.readFileSync(path.join(repo, f), 'utf8'); } catch { return ''; } };
  const prompts = read('fake-prompts.log').trim().split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  let st = null; try { st = JSON.parse(read('tasks/work.lane/state.json')); } catch {}
  const plan = prompts.filter((p) => p.agent === 'plan');
  const builds = prompts.filter((p) => p.agent !== 'plan');
  return { code: r.status, st, builds, reviews: plan.filter((p) => !p.text.includes(ASK)), asks: plan.filter((p) => p.text.includes(ASK)), reviewMd: read('tasks/work.lane/review.md'), summary: read('tasks/work.lane/summary.md') };
}
const R403 = { refuse: true };
// The spec* lanes: the builder wraps up for 12 s after its step commit while a short speculative review gets
// the 403, so the speculative poller (not drive()) sees the refusal first.
const SPEC = ['commit:1+wait:12000+ok'], FAST = { FAKE_REVIEW_MS: '1500' };
const [askOk, askMissing, refuseOnce, refuseTwice, err403Once, err403Twice, build403Once, build403Twice, spec403Once, spec403Twice] = await pool(4, [
  () => lane('askok', [[ASK, 'VERDICT: ready'], ['VERDICT', '1. DONE: page1.html is written']]),
  () => lane('askmissing', [[ASK, 'I could not decide.'], ['VERDICT', '1. DONE: page1.html is written']]),
  () => lane('refuseonce', [['VERDICT', REFUSAL, { once: true }], ['VERDICT', '1. DONE\nVERDICT: ready']]),
  () => lane('refusetwice', [['VERDICT', REFUSAL]]),
  () => lane('err403once', [['VERDICT', '', { ...R403, once: true }], ['VERDICT', '1. DONE\nVERDICT: ready']]),
  () => lane('err403twice', [['VERDICT', '', R403]]),
  () => lane('build403once', [], ['refuse', 'steps:1', 'ok']),
  () => lane('build403twice', [], ['refuse']),
  () => lane('spec403once', [['VERDICT', '', { ...R403, once: true }], ['VERDICT', '1. DONE\nVERDICT: ready']], SPEC, FAST),
  () => lane('spec403twice', [['VERDICT', '', R403]], SPEC, FAST),
]);
const info = (x) => `code ${x.code} result ${x.st?.result} verdict ${x.st?.verdict} reviews ${x.reviews.length} asks ${x.asks.length} reason ${x.st?.reason}`;

check('no VERDICT line: one ask for only the line, in the same review session', askOk.asks.length === 1 && askOk.reviews.length === 1 && askOk.asks[0].sid === askOk.reviews[0].sid, info(askOk));
check('no VERDICT line, the ask answers it: lane done with verdict ready', askOk.code === 0 && askOk.st?.result === 'done' && askOk.st?.verdict === 'ready', info(askOk));
check('the recovered verdict is kept with the review findings', /page1\.html is written/.test(askOk.reviewMd) && /VERDICT: ready/.test(askOk.reviewMd), askOk.reviewMd);
check('no VERDICT line after the ask: needs review, asked exactly once', askMissing.code === 4 && askMissing.st?.result === 'needs review' && /^missing/.test(askMissing.st?.verdict || '') && askMissing.asks.length === 1, info(askMissing));

check('refused once: a second review in a fresh session, same prompt', refuseOnce.reviews.length === 2 && refuseOnce.reviews[0].sid !== refuseOnce.reviews[1].sid && refuseOnce.reviews[0].text === refuseOnce.reviews[1].text, info(refuseOnce));
check('refused once: the fresh review decides (done, ready), no verdict ask', refuseOnce.code === 0 && refuseOnce.st?.result === 'done' && refuseOnce.st?.verdict === 'ready' && refuseOnce.asks.length === 0, info(refuseOnce));
check('refused twice: needs review after exactly two review sessions and no verdict ask', refuseTwice.code === 4 && refuseTwice.st?.result === 'needs review' && refuseTwice.reviews.length === 2 && refuseTwice.reviews[0].sid !== refuseTwice.reviews[1].sid && refuseTwice.asks.length === 0, info(refuseTwice));
check('refused twice: the end reason names the content-filter refusal', /content-filter/.test(refuseTwice.st?.reason || '') && /sensitive information/.test(refuseTwice.st?.reason || '') && /content-filter/.test(refuseTwice.st?.end?.detail || ''), info(refuseTwice));

check('403 refusal once: a second review in a fresh session, same prompt', err403Once.reviews.length === 2 && err403Once.reviews[0].sid !== err403Once.reviews[1].sid && err403Once.reviews[0].text === err403Once.reviews[1].text, info(err403Once));
check('403 refusal once: the lane recovers (done, ready, exit 0), logged as a refusal not auth', err403Once.code === 0 && err403Once.st?.result === 'done' && err403Once.st?.verdict === 'ready' && err403Once.st?.interruptions?.some((i) => i.kind === 'refusal') && !err403Once.st?.interruptions?.some((i) => i.kind === 'auth'), info(err403Once));
check('403 refusal twice: needs review (exit 4, never 3) after exactly two review sessions', err403Twice.code === 4 && err403Twice.st?.result === 'needs review' && err403Twice.reviews.length === 2 && err403Twice.st?.end?.cause !== 'auth', info(err403Twice));
check('403 refusal twice: the end reason names the content filter', /content-filter/.test(err403Twice.st?.reason || '') && /sensitive information/.test(err403Twice.st?.reason || ''), info(err403Twice));
check('builder 403 refusal once: one fresh builder session, then done', build403Once.code === 0 && build403Once.st?.result === 'done' && build403Once.builds.length >= 2 && build403Once.builds[0].sid !== build403Once.builds[1].sid, `${info(build403Once)} builds ${build403Once.builds.map((b) => b.sid).join(',')}`);
check('builder 403 refusal twice: failed with exit 1 (not 3), reason names the content filter', build403Twice.code === 1 && build403Twice.st?.result === 'failed' && /content filter/.test(build403Twice.st?.reason || '') && build403Twice.st?.end?.cause !== 'auth' && build403Twice.builds.length === 2, info(build403Twice));

check('speculative review 403 once: one fresh review recovers (done, ready, exit 0), refusal logged', spec403Once.code === 0 && spec403Once.st?.result === 'done' && spec403Once.st?.verdict === 'ready' && spec403Once.reviews.length === 2 && spec403Once.st?.interruptions?.some((i) => i.kind === 'refusal'), info(spec403Once));
check('speculative review 403 twice: needs review (exit 4) after exactly two review sessions, reason names the content filter', spec403Twice.code === 4 && spec403Twice.st?.result === 'needs review' && spec403Twice.reviews.length === 2 && /content-filter/.test(spec403Twice.st?.reason || ''), info(spec403Twice));

for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fails ? 1 : 0);
