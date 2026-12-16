// Contract check for the brief lines COMMIT: runner (E2, the runner commits each step once its CHECK lines
// pass) and HANDTEST: off|batch (E1, the builder rule), and for the fix-round count: state.fixes and the summary
// count the fix rounds actually sent, never the final failing gate as one more. Since 0.14.0 a brief with a CHECK
// line and neither line runs COMMIT: runner and HANDTEST: batch; COMMIT: worker and HANDTEST: on opt out, and a
// brief with no CHECK line keeps the worker committing and hand-testing on.
// Temp repos and the fake CodeArts server only.
import './lib/offline.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run, pool } from './lib/pool.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-runnercommit-')));
const settings = path.join(tmp, 'settings.json'); fs.writeFileSync(settings, '{"security":{"trustedFolders":[]}}');
const FAKE = path.join(root, 'checks/lib/fake-codearts.cjs');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 300) : ''}`);
const g = (repo, ...a) => spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@local', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true });
const has = (f) => `node -e "process.exit(require('fs').existsSync('${f}') ? 0 : 1)"`;

async function lane(name, { brief, script, env = {}, prep }) {
  const repo = path.join(tmp, name); fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
  fs.copyFileSync(FAKE, path.join(repo, 'serve'));
  fs.writeFileSync(path.join(repo, 'fake-script.json'), JSON.stringify(script));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\nserve\nfake-*.json\n');
  fs.writeFileSync(path.join(repo, 'tasks/work.md'), brief);
  fs.writeFileSync(path.join(repo, 'notes.txt'), 'original\n'); fs.writeFileSync(path.join(repo, 'staged.txt'), 'original\n');
  g(repo, 'init', '-q'); g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'fixture');
  if (prep) prep(repo);
  const r = await run(process.execPath, [path.join(root, 'runner/ca.mjs'), 'lane', repo, 'work'], {
    cwd: repo, timeout: 120000,
    env: { ...process.env, CA_REGISTRY: path.join(tmp, 'registry'), CA_SETTINGS: settings, CA_DASH: '0', CA_NO_PLAN: '1', CA_NO_UPDATE_CHECK: '1', CODEARTS_EXE: process.execPath, NO_REVIEW: '1', STEP_REVIEW: '0', CODEARTS_CLI_AK: 'fake', CODEARTS_CLI_SK: 'fake', STALL_S: '120', THINK_S: '0', ...env },
  });
  let st = null; try { st = JSON.parse(fs.readFileSync(path.join(repo, 'tasks/work.lane/state.json'), 'utf8')); } catch {}
  let summary = ''; try { summary = fs.readFileSync(path.join(repo, 'tasks/work.lane/summary.md'), 'utf8'); } catch {}
  let all = []; try { all = fs.readFileSync(path.join(repo, 'fake-prompts.log'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l)); } catch {}
  const prompts = all.filter((p) => p.agent !== 'plan'); const reviews = all.filter((p) => p.agent === 'plan');
  const log = g(repo, 'log', '--reverse', '--format=%s%x09%b%x1e', 'HEAD').stdout.split('\x1e').map((x) => x.trim()).filter(Boolean).map((x) => { const [subject, ...b] = x.split('\t'); return { subject, body: b.join('\t') }; }).filter((c) => !/^(fixture|chore:)/.test(c.subject));
  const files = g(repo, 'log', '--format=', '--name-only', 'HEAD~' + log.length + '..HEAD').stdout.split(/\r?\n/).filter(Boolean);
  return { repo, code: r.status, st, summary, prompts, reviews, log, files, dirty: g(repo, 'status', '--porcelain').stdout.replace(/\s+$/, '') };
}
const brief1 = (extra) => `Goal: one page.\n1. Write page1.html. Commit.\nCHECK: ${has('page1.html')}\n${extra}`;
const brief2 = `Goal: two pages.\n1. Write page1.html. Commit.\nCHECK: ${has('page1.html')}\n2. Write page2.html. Commit.\nCHECK: ${has('page2.html')}\nCOMMIT: runner\n`;
const failing = 'node -e "process.exit(1)"';

// The user's own edits from before the lane: notes.txt changed in the tree, staged.txt changed and staged.
const userEdits = (repo) => { fs.writeFileSync(path.join(repo, 'notes.txt'), 'user edit\n'); fs.writeFileSync(path.join(repo, 'staged.txt'), 'user staged edit\n'); g(repo, 'add', 'staged.txt'); };
const userEditsKept = (l) => fs.readFileSync(path.join(l.repo, 'notes.txt'), 'utf8') === 'user edit\n' && fs.readFileSync(path.join(l.repo, 'staged.txt'), 'utf8') === 'user staged edit\n'
  && /^ M notes\.txt$/m.test(l.dirty) && /^M  staged\.txt$/m.test(l.dirty) && !l.files.some((f) => /notes|staged/.test(f));
const refusal = "fatal: Unable to create '.git/index.lock': Permission denied";
// carry: step 1's own CHECK line needs step 2's page. It fails, gets one fix round, fails again, and the
// runner commits step 1 anyway with that line carried; step 2 then passes every line.
const briefCarry = `Goal: two pages.\n1. Write page1.html. Commit.\nCHECK: ${has('page2.html')}\n2. Write page2.html. Commit.\nCHECK: ${has('page1.html')}\nCOMMIT: runner\n`;
const [one, two, none, defaults, asked, nochecks, red, unknown, redWorker, handOnly, preDirty, preDirtyFallback, carry] = await pool(4, [
  () => lane('one', { brief: brief1('COMMIT: runner\nHANDTEST: off\n'), script: ['write:page1.html=<p>1</p>'] }),
  () => lane('two', { brief: `${brief2}HANDTEST: batch\n`, script: ['write:page1.html=<p>1</p>', 'write:page2.html=<p>2</p>'] }),
  () => lane('none', { brief: brief1('COMMIT: worker\nHANDTEST: on\n'), script: ['write:page1.html=<p>1</p>', 'commit:1'] }),
  () => lane('defaults', { brief: brief1(''), script: ['write:page1.html=<p>1</p>'] }),
  () => lane('asked', { brief: `Goal: one page.\n1. Write page1.html, then commit as "step 1: add the page".\nCHECK: ${has('page1.html')}\n`, script: ['write:page1.html=<p>1</p>'], env: { NO_REVIEW: '' } }),
  () => lane('nochecks', { brief: 'Goal: one page.\n1. Write page1.html. Commit.\n', script: ['write:page1.html=<p>1</p>', 'commit:1'] }),
  () => lane('red', { brief: `Goal: one page.\n1. Write page1.html. Commit.\nCHECK: ${failing}\nCOMMIT: runner\n`, script: ['write:page1.html=<p>1</p>'], env: { MAX_FIXES: '2' } }),
  () => lane('unknown', { brief: brief1('COMMIT: runner\n'), script: ['write:page1.html=<p>1</p>+write:.git/index=garbage', 'ok'] }),
  () => lane('redworker', { brief: `Goal: one page.\n1. Write page1.html. Commit.\nCHECK: ${failing}\nCOMMIT: worker\n`, script: ['commit:1', 'ok'], env: { MAX_FIXES: '2' } }),
  () => lane('handonly', { brief: brief1('COMMIT: worker\nHANDTEST: off\n'), script: ['commit:1'] }),
  () => lane('predirty', { brief: brief2, script: ['write:page1.html=<p>1</p>', 'write:page2.html=<p>2</p>'], prep: userEdits }),
  () => lane('predirtyfallback', { brief: brief1('COMMIT: worker\n'), script: ['write:page1.html=<p>1</p>', 'ok'], prep: userEdits, env: { FAKE_CHAIN_REPLY: refusal } }),
  () => lane('carry', { brief: briefCarry, script: ['write:page1.html=<p>1</p>', 'ok', 'write:page2.html=<p>2</p>'], env: { MAX_FIXES: '2' } }),
]);
const brief = (l) => `exit ${l.code} ${l.st?.result} ${String(l.st?.reason || '').slice(0, 120)} commits ${JSON.stringify(l.log.map((c) => c.subject))}`;

// one step, both lines
check('one step: the lane ends done with the runner\'s commit "step 1: <step title>"', one.code === 0 && one.st?.result === 'done' && one.log.length === 1 && one.log[0].subject === 'step 1: Write page1.html. Commit.' && /committed by the runner \(COMMIT: runner\)/.test(one.log[0].body), brief(one));
check('one step: the first prompt tells the builder not to commit', /COMMIT: runner is set/.test(one.prompts[0]?.text || '') && /Never run git commit/.test(one.prompts[0]?.text || ''), (one.prompts[0]?.text || '').slice(-400));
check('HANDTEST: off: the first prompt carries the builder rule', /Once every CHECK line passes, stop and end your turn\. Do not hand-test/.test(one.prompts[0]?.text || '') && /add it as a test file/.test(one.prompts[0]?.text || ''));
check('one step: state records the runner commit and the modes', one.st?.runnerCommits?.length === 1 && one.st?.modes?.commit === 'runner' && one.st?.modes?.handTest === 'off', JSON.stringify({ rc: one.st?.runnerCommits, modes: one.st?.modes }));
check('one step: the tree is clean at the end', !one.dirty, one.dirty);

// two steps: a commit at each step boundary, the next prompt names the previous commit
check('two steps: the runner commits each step in order with its title', two.code === 0 && two.st?.result === 'done' && JSON.stringify(two.log.map((c) => c.subject)) === JSON.stringify(['step 1: Write page1.html. Commit.', 'step 2: Write page2.html. Commit.']) && two.log.every((c) => /committed by the runner/.test(c.body)), brief(two));
check('two steps: the first prompt asks for step 1 only', /do step 1 now, then end your turn/.test(two.prompts[0]?.text || ''), (two.prompts[0]?.text || '').slice(-300));
check('two steps: the next prompt says step 1 was committed and asks for step 2', /The runner committed the previous step as "step 1: Write page1\.html\. Commit\."\. Now do step 2/.test(two.prompts[1]?.text || ''), (two.prompts[1]?.text || '').slice(0, 200));
check('two steps: the first prompt names step 1\'s CHECK line, maps the steps and claims the lane folder for the runner', /The runner checks step 1 with CHECK line 1\b/.test(two.prompts[0]?.text || '') && /step 1: line 1; step 2: every line/.test(two.prompts[0]?.text || '') && /tasks\/work\.lane\/ is the runner's folder/.test(two.prompts[0]?.text || ''), (two.prompts[0]?.text || '').slice(-900));
check('two steps: the next prompt says the last step is checked with every CHECK line', /The runner checks step 2 with every CHECK line/.test(two.prompts[1]?.text || ''), (two.prompts[1]?.text || '').slice(0, 400));
check('HANDTEST: batch: step 1 defers the hand-test, the last step prompt carries the one-script batch, state records it', /Do not hand-test this step/.test(two.prompts[0]?.text || '') && !/ONE throwaway script/.test(two.prompts[0]?.text || '') && /ONE throwaway script/.test(two.prompts[1]?.text || '') && two.st?.modes?.handTest === 'batch', JSON.stringify(two.st?.modes));
check('two steps: step 1 ran only its own CHECK line, step 2 every line', JSON.stringify((two.st?.runnerCommits || []).map((c) => c.checks)) === '[1,2]', JSON.stringify(two.st?.runnerCommits));

// a step gate that fails twice: one fix round, then the runner commits the step with the line carried
const carryFix = carry.prompts.filter((p) => /Runner check failed/.test(p.text));
check('carry: the lane ends done with both steps committed by the runner', carry.code === 0 && carry.st?.result === 'done' && JSON.stringify(carry.log.map((c) => c.subject)) === JSON.stringify(['step 1: Write page1.html. Commit.', 'step 2: Write page2.html. Commit.']), brief(carry));
check('carry: the failure went back once (one fix round), not twice', carryFix.length === 1 && carry.st?.fixes === 1, `sent ${carryFix.length} fixes ${carry.st?.fixes}`);
check('carry: the fix prompt says a line that needs a later step is fine to leave', /cannot pass until a later step/.test(carryFix[0]?.text || ''), carryFix[0]?.text.slice(-400));
check('carry: step 1\'s commit body names the CHECK line still failing and the final gate', /CHECK line 1 still failing/.test(carry.log[0]?.body || '') && /final gate/.test(carry.log[0]?.body || ''), carry.log[0]?.body);
check('carry: state.carriedChecks records step 1, line 1', JSON.stringify((carry.st?.carriedChecks || []).map((c) => [c.step, c.lines])) === '[[1,[1]]]', JSON.stringify(carry.st?.carriedChecks));
check('carry: the summary lists the carried check', /carried checks: step 1 line 1/.test(carry.summary), carry.summary.split('\n').slice(0, 8).join(' | '));
check('carry: the next step prompt says step 1 was committed with line 1 still failing', /CHECK line 1 still failing/.test(carry.prompts.find((p) => /Now do step 2/.test(p.text))?.text || ''), carry.prompts.find((p) => /Now do step 2/.test(p.text))?.text.slice(0, 400));
check('carry never applies to the last step: a red single-step lane still commits nothing', red.log.length === 0 && !(red.st?.carriedChecks || []).length, JSON.stringify(red.st?.carriedChecks));

// no line: the worker-commit path is unchanged
check('COMMIT: worker: the worker commits, the runner does not', none.code === 0 && none.st?.result === 'done' && !none.st?.runnerCommits && none.log.length === 1 && !/committed by the runner/.test(none.log[0].body), brief(none));
check('COMMIT: worker: the dirty turn end goes through the git clean gate as before', (none.st?.gates || []).some((x) => x.gate === 'git clean' && !x.ok), JSON.stringify(none.st?.gates));
check('COMMIT: worker and HANDTEST: on: the prompts carry no runner-commit or hand-test rule', !none.prompts.some((p) => /COMMIT: runner|Do not hand-test/.test(p.text)));
// No COMMIT or HANDTEST line, with a CHECK line: the v2 defaults (runner commits, one batch hand-test).
check('no COMMIT line: the runner commits the step', defaults.code === 0 && defaults.st?.result === 'done' && defaults.log.length === 1 && /committed by the runner \(COMMIT: runner\)/.test(defaults.log[0].body) && defaults.st?.modes?.commit === 'runner', brief(defaults));
check('no HANDTEST line: the builder gets the batch hand-test rule', defaults.st?.modes?.handTest === 'batch' && /COMMIT: runner is set/.test(defaults.prompts[0]?.text || '') && /ONE throwaway script/.test(defaults.prompts[0]?.text || ''), defaults.prompts[0]?.text.slice(-500));
// A step that names its commit subject gets it from the runner, and the reviewer is told not to judge messages.
check('runner commit: a step\'s "commit as" subject is the commit subject', asked.code === 0 && asked.log.length === 1 && asked.log[0].subject === 'step 1: add the page' && /committed by the runner/.test(asked.log[0].body), brief(asked));
check('runner commit: the final review is told the runner chose the commit subjects', asked.reviews.length >= 1 && /the runner made its commits and chose their subjects\. Do not judge commit messages/.test(asked.reviews[0].text), asked.reviews[0]?.text.slice(0, 200));
check('worker commit: the review gets no runner-commit note', !none.reviews.some((p) => /chose their subjects/.test(p.text)));
// No CHECK line: both modes gate on CHECK lines, so the worker commits and hand-tests as before.
check('no CHECK line: the worker commits and hand-testing stays on', nochecks.code === 0 && nochecks.st?.result === 'done' && nochecks.st?.modes?.commit === 'worker' && nochecks.st?.modes?.handTest === 'on' && !nochecks.log.some((c) => /committed by the runner/.test(c.body)) && !nochecks.prompts.some((p) => /COMMIT: runner is set|Do not hand-test/.test(p.text)), `${brief(nochecks)} ${JSON.stringify(nochecks.st?.modes)}`);

// a failing CHECK: no commit, bounded fix rounds, counted as sent
const redFixPrompts = red.prompts.filter((p) => /Runner check failed/.test(p.text));
check('failing CHECK: the runner never commits', red.log.length === 0 && red.code !== 0 && red.st?.result !== 'done', brief(red));
check('failing CHECK: the fix prompt asks to end the turn, not to commit', redFixPrompts.length > 0 && redFixPrompts.every((p) => /end your turn; do not commit/.test(p.text) && !/commit the fix/.test(p.text)), redFixPrompts[0]?.text.slice(0, 300));
check('fix count (COMMIT: runner): 2 rounds sent, state.fixes 2, summary "fix rounds 2"', redFixPrompts.length === 2 && red.st?.fixes === 2 && /fix rounds 2\b/.test(red.summary), `sent ${redFixPrompts.length} state ${red.st?.fixes} ${(red.summary.match(/fix rounds \d+/) || [])[0]}`);
const wFix = redWorker.prompts.filter((p) => /Runner check failed/.test(p.text));
check('fix count (worker commits): 2 rounds sent, state.fixes 2, summary "fix rounds 2"', wFix.length === 2 && redWorker.st?.fixes === 2 && /fix rounds 2\b/.test(redWorker.summary) && /after 2 fix rounds/.test(redWorker.st?.reason || ''), `sent ${wFix.length} state ${redWorker.st?.fixes} ${(redWorker.summary.match(/fix rounds \d+/) || [])[0]} ${redWorker.st?.reason}`);

// unknown git status: no runner commit, the reason is logged, the lane does not end done
check('unknown git status: the runner does not commit', !unknown.log.some((c) => /committed by the runner/.test(c.body)) && unknown.st?.result !== 'done' && unknown.code !== 0, brief(unknown));
check('unknown git status: runner commits turn off with the git reason logged', (unknown.st?.interruptions || []).some((i) => i.kind === 'runner-commit-off' && /git state unknown/.test(i.what)) && unknown.st?.modes?.commit === 'worker', JSON.stringify(unknown.st?.interruptions));

// HANDTEST: off without COMMIT: runner: the rule ends with the worker's own commit
check('HANDTEST: off with COMMIT: worker: the worker still commits and the rule says stop after the commit', handOnly.code === 0 && /Once every CHECK line passes, stop after the commit\. Do not hand-test/.test(handOnly.prompts[0]?.text || '') && !/COMMIT: runner is set/.test(handOnly.prompts[0]?.text || ''), brief(handOnly));

// the user's pre-existing edits never ride along in a runner commit
check('pre-existing dirty files: the runner commits only the lane\'s pages, step by step', preDirty.code === 0 && preDirty.st?.result === 'done' && preDirty.log.length === 2 && JSON.stringify([...preDirty.files].sort()) === '["page1.html","page2.html"]', `${brief(preDirty)} files ${JSON.stringify(preDirty.files)}`);
check('pre-existing dirty files: after the runner commits they are still uncommitted and unchanged (one unstaged, one staged)', userEditsKept(preDirty), preDirty.dirty);
check('refused-commit fallback: commits the lane\'s page and leaves the user\'s edits uncommitted and unchanged', preDirtyFallback.code === 0 && (preDirtyFallback.st?.interruptions || []).some((i) => i.kind === 'commit-fallback') && JSON.stringify(preDirtyFallback.files) === '["page1.html"]' && userEditsKept(preDirtyFallback), `${brief(preDirtyFallback)} files ${JSON.stringify(preDirtyFallback.files)} dirty ${JSON.stringify(preDirtyFallback.dirty)}`);

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
process.exit(fails ? 1 : 0);
