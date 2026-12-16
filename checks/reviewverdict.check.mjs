// Contract check for a final review that ends without a usable verdict (runner/lane.mjs finishFinalReview),
// end to end against the fake CodeArts server. Private registry and settings, no real CodeArts.
//  - a review with no VERDICT line: the runner asks the SAME review session once for only that line; a
//    reply with the line completes the review, a reply without it ends the lane "needs review"
//  - a content-filter refusal ("The current content involves sensitive information. Please try a new
//    topic."): one fresh review session with the same model and prompt; a second refusal ends the lane
//    "needs review" and the end reason names the refusal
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
async function lane(name, review) {
  const repo = path.join(tmp, name); fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'checks', 'lib', 'fake-codearts.cjs'), path.join(repo, 'serve'));
  fs.writeFileSync(path.join(repo, 'fake-script.json'), JSON.stringify(['steps:1', 'ok']));
  fs.writeFileSync(path.join(repo, 'fake-review.json'), JSON.stringify(review));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\n');
  fs.writeFileSync(path.join(repo, 'tasks', 'work.md'), 'Goal: one page.\n1. Write page1.html. Commit.\nCHECK: node -e 0\n');
  const g = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  g('init', '-q'); g('add', '-A'); g('-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init');
  const r = await run(process.execPath, [CA, 'lane', repo, 'work'], { cwd: repo, env: base, timeout: 200000 });
  const read = (f) => { try { return fs.readFileSync(path.join(repo, f), 'utf8'); } catch { return ''; } };
  const prompts = read('fake-prompts.log').trim().split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  let st = null; try { st = JSON.parse(read('tasks/work.lane/state.json')); } catch {}
  const plan = prompts.filter((p) => p.agent === 'plan');
  return { code: r.status, st, reviews: plan.filter((p) => !p.text.includes(ASK)), asks: plan.filter((p) => p.text.includes(ASK)), reviewMd: read('tasks/work.lane/review.md'), summary: read('tasks/work.lane/summary.md') };
}
const [askOk, askMissing, refuseOnce, refuseTwice] = await pool(4, [
  () => lane('askok', [[ASK, 'VERDICT: ready'], ['VERDICT', '1. DONE: page1.html is written']]),
  () => lane('askmissing', [[ASK, 'I could not decide.'], ['VERDICT', '1. DONE: page1.html is written']]),
  () => lane('refuseonce', [['VERDICT', REFUSAL, { once: true }], ['VERDICT', '1. DONE\nVERDICT: ready']]),
  () => lane('refusetwice', [['VERDICT', REFUSAL]]),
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

for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fails ? 1 : 0);
