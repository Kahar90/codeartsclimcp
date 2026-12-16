// Opt-in brief lines that change who commits and how the builder verifies (E2 and E1 of
// docs/e1-method.md). Both default off, so a brief without them runs exactly as before.
//   COMMIT: runner   the builder never commits: at the end of each builder turn with a dirty tree, the
//                    runner runs the CHECK lines of the current step and, when all pass, commits
//                    "step N: <step title>" itself, then sends the next step.
//   HANDTEST: off    the builder stops once every CHECK passes, never hand-tests, and adds any extra
//                    case as a test file.
import { oneLine } from './common.mjs';

const CHECK_RE = /^\s*(?:[-*]\s*)?CHECK:\s*`?(.+?)`?\s*$/;
const STEP_RE = /^\s*(\d+)\.\s+(.+)$/;

export function briefModes(brief) {
  const commit = (String(brief).match(/^\s*COMMIT:\s*(\S+)/m) || [])[1]?.toLowerCase() || 'worker';
  const handtest = (String(brief).match(/^\s*HANDTEST:\s*(\S+)/m) || [])[1]?.toLowerCase() || 'on';
  return { runnerCommit: commit === 'runner', commit, handTestOff: handtest === 'off', handtest };
}

// CHECK line indices (into the brief's CHECK list, in brief order) per numbered step: a CHECK line
// belongs to the numbered step above it. The last step gets every CHECK line, so the lines that
// follow the step list (the usual place) gate the last step and a brief with one step behaves as
// before. A step with no CHECK line of its own commits on a dirty tree alone; the final gate still
// runs every line before the lane can end done.
export function checksByStep(brief, stepList) {
  const own = new Map(stepList.map((s) => [s.n, []]));
  let cur = null; let i = 0;
  for (const line of String(brief).split(/\r?\n/)) {
    const st = line.match(STEP_RE);
    if (st) cur = Number(st[1]);
    if (CHECK_RE.test(line)) { if (cur !== null && own.has(cur)) own.get(cur).push(i); i++; }
  }
  const all = Array.from({ length: i }, (_, k) => k);
  const last = stepList.length ? stepList[stepList.length - 1].n : null;
  return (n) => (n === null || n === last ? all : own.get(n) || []);
}

// "line 1", "lines 1 and 3", "lines 1, 2 and 4" for CHECK line indices (0-based in, 1-based out).
const lineList = (idx) => {
  const n = idx.map((i) => i + 1);
  return n.length === 1 ? `line ${n[0]}` : `lines ${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
};

// Which CHECK lines gate each numbered step, for the first build prompt. Profiling (step 4e) showed a
// builder told only "the runner runs that step's CHECK lines" spend four turns and about 23k tokens
// reading the lane folder to work out which lines those were.
function checkMap({ stepList, stepChecks, checkCount }) {
  if (!checkCount || stepList.length < 2) return '';
  const last = stepList[stepList.length - 1].n;
  const parts = stepList.map((s) => {
    if (s.n === last) return `step ${s.n}: every line`;
    const own = stepChecks(s.n);
    return `step ${s.n}: ${own.length ? lineList(own) : 'none'}`;
  });
  return `CHECK lines by step (${parts.join('; ')}). A CHECK line can fail until the step it belongs to is done.`;
}

// The CHECK lines the runner gates one step with under COMMIT: runner, in words the builder can act on.
function stepGate({ step, lines, lastStep }) {
  if (step.n === lastStep) return `The runner checks step ${step.n} with every CHECK line.`;
  if (lines.length) return `The runner checks step ${step.n} with CHECK ${lineList(lines)}; the other CHECK lines may still fail until their steps are done.`;
  return `Step ${step.n} has no CHECK line of its own: when your turn ends with changes the runner commits it without running a check. Every CHECK line runs after step ${lastStep}, the last step, so a CHECK line that fails now is expected; do not try to make it pass yet.`;
}

const runnerFolder = (task) => `tasks/${task}.lane/ is the runner's folder (its state, logs, inbox and check helper): do not read, edit or commit anything in it; only run its check helper as shown below.`;

const handRule = (runnerCommit, perStep) => `${runnerCommit ? (perStep ? 'When this step is done and its CHECK lines pass, end your turn.' : 'Once every CHECK line passes, stop and end your turn.') : 'Once every CHECK line passes, stop after the commit.'} Do not hand-test (no ad hoc node -e, curl, REPL or throwaway script runs to try the code). If you want an extra case, add it as a test file and run it through a CHECK line or the test file itself.`;

// Appended to the first build prompt (and to a resumed lane's first prompt).
export function builderRules({ task, runnerCommit, handtest = 'on', step, stepList = [], stepChecks = () => [], checkCount = 0 }) {
  const stepCount = stepList.length;
  const lastStep = stepCount ? stepList[stepCount - 1].n : null;
  const perStep = runnerCommit && stepCount > 1 && !!step;
  const out = [runnerFolder(task)];
  const map = checkMap({ stepList, stepChecks, checkCount });
  if (map) out.push(map);
  if (runnerCommit) {
    out.push(`COMMIT: runner is set for this lane: the runner commits, you do not. Never run git commit, git add, git stash or git reset, and ignore any instruction above to commit.`
      + (perStep
        ? ` Do one numbered step per turn: do step ${step.n} now, then end your turn. The runner then runs that step's CHECK lines, commits it as "step ${step.n}: <title>" when they pass, and sends you the next step. ${stepGate({ step, lines: stepChecks(step.n), lastStep })}`
        : ` Do the work, then end your turn. The runner then runs the CHECK lines and commits when they pass.`));
  }
  if (handtest === 'off') out.push(handRule(runnerCommit, perStep));
  return `\n\n${out.join('\n')}`;
}

export const stepSubject = (step) => `step ${step.n}: ${oneLine(step.text, 120)}`;

export function nextStepPrompt({ subject, next, lines = [], lastStep, handtest = 'on' }) {
  return `The runner committed the previous step as "${subject}". Now do step ${next.n}: ${next.text}\nDo not commit; end your turn when step ${next.n} is done, and the runner commits it once its CHECK lines pass. ${stepGate({ step: next, lines, lastStep })}${handtest === 'off' ? ' ' + handRule(true, true) : ''}`;
}

// The ending of every runner message that asks the builder for more work: "commit" in the default
// mode, "end your turn, the runner commits" with COMMIT: runner.
export const commitAsk = (runnerCommit, subject) => (runnerCommit
  ? 'end your turn; do not commit (the runner commits once the checks pass)'
  : `commit${subject ? ` as "${subject}"` : ' the fix'}`);
