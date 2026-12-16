// Contract check for a final review that ends without a usable verdict (runner/lane.mjs finishFinalReview),
// end to end against the fake CodeArts server. Private registry and settings, no real CodeArts.
//  - a review with no VERDICT line: the runner asks the SAME review session once for only that line; a
//    reply with the line completes the review, a reply without it ends the lane "needs review"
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
const [askOk, askMissing] = await pool(4, [
  () => lane('askok', [[ASK, 'VERDICT: ready'], ['VERDICT', '1. DONE: page1.html is written']]),
  () => lane('askmissing', [[ASK, 'I could not decide.'], ['VERDICT', '1. DONE: page1.html is written']]),
]);
const info = (x) => `code ${x.code} result ${x.st?.result} verdict ${x.st?.verdict} reviews ${x.reviews.length} asks ${x.asks.length} reason ${x.st?.reason}`;

check('no VERDICT line: one ask for only the line, in the same review session', askOk.asks.length === 1 && askOk.reviews.length === 1 && askOk.asks[0].sid === askOk.reviews[0].sid, info(askOk));
check('no VERDICT line, the ask answers it: lane done with verdict ready', askOk.code === 0 && askOk.st?.result === 'done' && askOk.st?.verdict === 'ready', info(askOk));
check('the recovered verdict is kept with the review findings', /page1\.html is written/.test(askOk.reviewMd) && /VERDICT: ready/.test(askOk.reviewMd), askOk.reviewMd);
check('no VERDICT line after the ask: needs review, asked exactly once', askMissing.code === 4 && askMissing.st?.result === 'needs review' && /^missing/.test(askMissing.st?.verdict || '') && askMissing.asks.length === 1, info(askMissing));

for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fails ? 1 : 0);
