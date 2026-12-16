// Contract check for the changed files quoted in the review prompts (runner/reviewquote.mjs, variant v5 of
// step 4f). The final review prompt quotes every file changed since the lane start in full with line numbers;
// a fix-round review quotes the files the fix changed. Runner paths (tasks/) and deleted files are left out.
// Above the quote cap the largest files are quoted as their diff, and the prompt says so.
//   A. quoteChangedFiles on a scratch repo: full numbered text, tasks/ and deleted files left out.
//   B. Above the cap: the largest file becomes its diff, the small one stays whole, the prompt names the cap.
//   C. A fake lane with one review fix round: the final review prompt quotes page1.html, the fix-round prompt
//      quotes only the file the fix changed.
import './lib/offline.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './lib/pool.mjs';
import { quoteChangedFiles, QUOTE_CAP } from '../runner/reviewquote.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-reviewquote-')));
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).replace(/\s+/g, ' ').slice(0, 300) : ''}`);
const repoAt = (name) => {
  const dir = path.join(tmp, name); fs.mkdirSync(dir, { recursive: true });
  const g = (...a) => spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', ...a], { cwd: dir, encoding: 'utf8' });
  return { dir, g, write: (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); } };
};

// ---- A ----
{
  const { dir, g, write } = repoAt('a');
  write('gone.js', 'x\n'); write('keep.txt', 'k\n');
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'init');
  const from = g('rev-parse', 'HEAD').stdout.trim();
  write('src/app.js', 'const a = 1;\nconst b = 2;\n'); write('tasks/work.md', 'brief\n'); fs.rmSync(path.join(dir, 'gone.js'));
  g('add', '-A'); g('commit', '-qm', 'step 1');
  const q = quoteChangedFiles(dir, from);
  check('A: quotes the changed file in full with line numbers', /Full text at HEAD of every changed file, with line numbers:/.test(q) && /src\/app\.js \(2 lines\):\n```\n1  const a = 1;\n2  const b = 2;\n```/.test(q), q);
  check('A: runner paths and deleted files are left out', !/tasks\/work\.md/.test(q) && !/gone\.js/.test(q) && /Changed files \(1\): src\/app\.js/.test(q), q);
  check('A: no change, no text', quoteChangedFiles(dir, g('rev-parse', 'HEAD').stdout.trim()) === '');
}

// ---- B ----
{
  const { dir, g, write } = repoAt('b');
  const big = Array.from({ length: 3000 }, (_, i) => `line ${i} ${'y'.repeat(20)}`).join('\n') + '\n';
  write('big.js', big); write('small.js', 'a\n');
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'init');
  const from = g('rev-parse', 'HEAD').stdout.trim();
  write('big.js', big.replace('line 1500 ', 'CHANGED 1500 ')); write('small.js', 'a\nb\n');
  g('add', '-A'); g('commit', '-qm', 'step 1');
  const q = quoteChangedFiles(dir, from);
  check('B: the cap is 40000 characters', QUOTE_CAP === 40000, QUOTE_CAP);
  check('B: above the cap the prompt names the cap and the file quoted as a diff', new RegExp(`capped at ${QUOTE_CAP} characters`).test(q) && /big\.js \(diff only\)/.test(q), q.slice(0, 400));
  check('B: the large file is quoted as its diff, not in full', /big\.js \(diff only, the file is too large to quote\):\n```\ndiff --git a\/big\.js/.test(q) && /\+CHANGED 1500/.test(q) && !/line 10 y/.test(q), q.length);
  check('B: the small file is still quoted in full', /small\.js \(2 lines\):\n```\n1  a\n2  b\n```/.test(q), q.slice(-200));
  check('B: the quoted text stays under the cap', q.length < QUOTE_CAP, q.length);
}

// ---- C ----
const reg = path.join(tmp, 'registry'); fs.mkdirSync(reg);
const settings = path.join(tmp, 'settings.json'); fs.writeFileSync(settings, JSON.stringify({ security: { trustedFolders: [] } }));
const env = { ...process.env, CA_REGISTRY: reg, CA_SETTINGS: settings, CA_DASH: '0', CODEARTS_EXE: process.execPath, STEP_REVIEW: '0',
  CODEARTS_CLI_AK: 'fake-ak', CODEARTS_CLI_SK: 'fake-sk', STALL_S: '60', THINK_S: '0', LANE_TIMEOUT: '240', FAKE_REVIEW_MS: '800' };
delete env.NO_REVIEW; delete env.REVIEW_FIXES;
{
  const { dir, g, write } = repoAt('lane');
  fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'checks', 'lib', 'fake-codearts.cjs'), path.join(dir, 'serve'));
  write('fake-script.json', JSON.stringify(['steps:1', 'fix', 'ok']));
  write('fake-review.json', JSON.stringify([['Previous review findings', '1. DONE: fixed\nVERDICT: ready'], ['VERDICT', '1. DONE\nBugs:\n- page1.html:1 is wrong\nVERDICT: needs fixes']]));
  write('.gitignore', 'fake-*.log\n');
  write('tasks/work.md', 'COMMIT: worker\nHANDTEST: on\nGoal: one page.\n1. Write page1.html. Commit.\nCHECK: node -e 0\n');
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'init');
  const r = await run(process.execPath, [path.join(ROOT, 'runner', 'ca.mjs'), 'lane', dir, 'work'], { cwd: dir, env, timeout: 200000 });
  let prompts = []; try { prompts = fs.readFileSync(path.join(dir, 'fake-prompts.log'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l)); } catch {}
  const reviews = prompts.filter((p) => p.agent === 'plan').map((p) => p.text);
  check('C: the lane ran a final review and one fix-round review', reviews.length === 2, `${r.status} ${reviews.length} ${(r.stdout || '').slice(-300)}`);
  const [final = '', fix = ''] = reviews;
  check('C: the final review quotes page1.html in full with line numbers', /Full text at HEAD of every changed file, with line numbers:/.test(final) && /page1\.html \(1 lines\):\n```\n1  <p>thing 1<\/p>\n```/.test(final), final.slice(-400));
  check('C: the final review quotes no runner path', !/^tasks\/work\.md \(/m.test(final), final.slice(-400));
  check('C: the fix-round review quotes the file the fix changed, and only that', /Changed files \(1\): fixed\b/.test(fix) && /fixed \(1 lines\):\n```\n1  yes\n```/.test(fix) && !/page1\.html \(1 lines\)/.test(fix), fix.slice(-400));
  check('C: the fix-round prompt says a quoted file is already read', /quoted in full below is already read/.test(fix), fix.slice(0, 900));
}

for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fails ? 1 : 0);
