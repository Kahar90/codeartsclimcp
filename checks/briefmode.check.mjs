// Contract check for the step prompts built in runner/briefmode.mjs: the first build prompt maps every
// numbered step to the CHECK lines the runner checks it with, a step prompt under COMMIT: runner names the
// current step's own CHECK lines (or says it has none and that the last step is checked with all of them),
// and the first prompt says tasks/<task>.lane/ is the runner's folder. Pure functions, no lane.
import './lib/offline.mjs';
import { builderRules, checksByStep, nextStepPrompt } from '../runner/briefmode.mjs';

const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 400) : ''}`);

// Step 1 has no CHECK line, step 2 owns line 1, step 3 (the last) gets every line.
const brief = 'Goal: a server.\n1. Scaffold the package.\n2. Add the parser.\nCHECK: node parser.check.mjs\n3. Add the server.\nCHECK: node server.check.mjs\nCOMMIT: runner\n';
const stepList = [{ n: 1, text: 'Scaffold the package.' }, { n: 2, text: 'Add the parser.' }, { n: 3, text: 'Add the server.' }];
const stepChecks = checksByStep(brief, stepList);
const base = { task: 'work', stepList, stepChecks, checkCount: 2, stepCount: 3 };

const runner1 = builderRules({ ...base, runnerCommit: true, step: stepList[0] });
check('runner commit, step 1: says step 1 has no CHECK line of its own', /step 1 has no CHECK line of its own/i.test(runner1), runner1);
check('runner commit, step 1: says the last step (3) is checked with every CHECK line', /step 3[^.]*every CHECK line|every CHECK line[^.]*step 3/i.test(runner1), runner1);
check('runner commit, step 1: says a CHECK line failing before its step is expected', /expected|may fail|can fail/i.test(runner1), runner1);
check('first prompt maps each step to its CHECK lines', /step 1: none/.test(runner1) && /step 2: line 1\b/.test(runner1) && /step 3: every line/.test(runner1), runner1);
check('first prompt: tasks/work.lane/ is the runner\'s folder, not to read, edit or commit', /tasks\/work\.lane\/ is the runner's folder/.test(runner1) && /do not read, edit or commit/i.test(runner1), runner1);

const worker = builderRules({ ...base, runnerCommit: false, step: stepList[0] });
check('worker commit: the first prompt still carries the step map and the runner folder rule', /step 2: line 1\b/.test(worker) && /tasks\/work\.lane\/ is the runner's folder/.test(worker), worker);
check('worker commit: no runner-commit wording', !/COMMIT: runner is set/.test(worker), worker);

const next2 = nextStepPrompt({ subject: 'step 1: Scaffold', next: stepList[1], lines: stepChecks(2), lastStep: 3 });
check('next step prompt names the step\'s own CHECK line', /step 2 with CHECK line 1\b/.test(next2), next2);
const next3 = nextStepPrompt({ subject: 'step 2: Add the parser.', next: stepList[2], lines: stepChecks(3), lastStep: 3 });
check('next step prompt for the last step says every CHECK line', /step 3 with every CHECK line/.test(next3), next3);

const noChecks = builderRules({ ...base, checkCount: 0, stepChecks: () => [], runnerCommit: false, step: stepList[0] });
check('a brief with no CHECK line gets no step map but keeps the runner folder rule', !/CHECK lines by step/.test(noChecks) && /tasks\/work\.lane\//.test(noChecks), noChecks);

const off = builderRules({ ...base, runnerCommit: true, handtest: 'off', step: stepList[0] });
check('HANDTEST: off with per-step commits: the stop rule is per step, not "every CHECK line passes"', /When this step is done and its CHECK lines pass, end your turn/.test(off) && !/Once every CHECK line passes/.test(off), off);

for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
process.exit(fails ? 1 : 0);
