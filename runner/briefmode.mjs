// Brief lines that change who commits and how the builder verifies (E2 and E1 of docs/e1-method.md).
// Since 0.14.0 a brief with a CHECK line runs COMMIT: runner and HANDTEST: batch unless it says otherwise; a
// brief with no CHECK line keeps the worker committing and hand-testing on, since both modes gate on CHECK lines.
//   COMMIT: runner   the builder never commits: at the end of each builder turn with a dirty tree, the
//                    runner runs the CHECK lines of the current step and, when all pass, commits
//                    "step N: <step title>" itself, then sends the next step.
//   COMMIT: worker   the builder commits each step itself (the default before 0.14.0).
//   HANDTEST: batch  no ad hoc hand-testing while building; once every CHECK passes the builder writes
//                    one throwaway script for the edge cases the brief's rules imply, runs it once,
//                    fixes what fails and deletes it.
//   HANDTEST: off    the builder stops once every CHECK passes, never hand-tests, and adds any extra
//                    case as a test file.
//   HANDTEST: on     the builder hand-tests as it likes (the default before 0.14.0).
// Both HANDTEST modes other than on need a CHECK line.
import { oneLine } from './common.mjs';

const CHECK_RE = /^\s*(?:[-*]\s*)?CHECK:\s*`?(.+?)`?\s*$/;
const STEP_RE = /^\s*(\d+)\.\s+(.+)$/;

// Bench route B in 4d and 4e ran the brief as written: the v2 modes now run there without extra brief lines.
export function briefModes(brief) {
  const text = String(brief);
  const hasChecks = text.split(/\r?\n/).some((l) => CHECK_RE.test(l));
  const commit = (text.match(/^\s*COMMIT:\s*(\S+)/m) || [])[1]?.toLowerCase() || (hasChecks ? 'runner' : 'worker');
  const handtest = (text.match(/^\s*HANDTEST:\s*(\S+)/m) || [])[1]?.toLowerCase() || (hasChecks ? 'batch' : 'on');
  return { runnerCommit: commit === 'runner', commit, handtest };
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

// "line 1", "lines 1 and 3", "lines 1, 2 and 4" for 1-based CHECK line numbers.
export const lineWords = (n) => (n.length === 1 ? `line ${n[0]}` : `lines ${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);
const lineList = (idx) => lineWords(idx.map((i) => i + 1));

// A step's own CHECK line can need a later step (a persistence assertion that needs a later limit). The
// runner sends a failing step gate back once; if the same step fails again it commits the step with the
// line carried to the final gate, which runs every line. Step 4d's builder instead built the later step
// early: 44.2k fresh tokens for that step against 10.2k in base.
export const carryHint = 'If a CHECK line cannot pass until a later step, say so in one line and end your turn: the runner then commits this step with that line carried to the final gate, which runs every CHECK line after the last step.';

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
  if (lines.length) return `The runner checks step ${step.n} with CHECK ${lineList(lines)}; the other CHECK lines may still fail until their steps are done. One of its lines that cannot pass until a later step is fine: say so in one line and end your turn, and if it still fails the runner commits the step with that line carried to the final gate.`;
  return `Step ${step.n} has no CHECK line of its own: when your turn ends with changes the runner commits it without running a check. Every CHECK line runs after step ${lastStep}, the last step, so a CHECK line that fails now is expected; do not try to make it pass yet.`;
}

const runnerFolder = (task) => `tasks/${task}.lane/ is the runner's folder (its state, logs, inbox and check helper): do not read, edit or commit anything in it; only run its check helper as shown below.`;

const handRule = (runnerCommit, perStep) => `${runnerCommit ? (perStep ? 'When this step is done and its CHECK lines pass, end your turn.' : 'Once every CHECK line passes, stop and end your turn.') : 'Once every CHECK line passes, stop after the commit.'} Do not hand-test (no ad hoc node -e, curl, REPL or throwaway script runs to try the code). If you want an extra case, add it as a test file and run it through a CHECK line or the test file itself.`;

// HANDTEST: batch. Step 4e saw HANDTEST: off miss an invalid-argument variant the brief implied but did
// not spell out, which base hand-testing caught in about 17 ad hoc turns. One script keeps the coverage
// in one or two turns. The wording stays generic: it names kinds of cases, never a workload's.
const batchRule = (runnerCommit) => `Do not hand-test while you build (no ad hoc node -e, curl, REPL or script runs between edits). Once every CHECK line passes, hand-test once, in one batch: write ONE throwaway script that exercises the edge cases the brief's rules imply. For each rule about invalid input or errors, cover the stated case and its natural variants: a value missing, repeated, conflicting with another, or malformed; empty input; values at and just past each boundary; and every error path, each checked against the exit code, status or message the brief requires. Run the script once, fix what fails, delete the script (never ${runnerCommit ? 'leave it in the tree' : 'commit it'}), make sure every CHECK line still passes, then ${runnerCommit ? 'end your turn' : 'commit any fix and stop'}.`;
const batchWait = 'Do not hand-test this step: one batch hand-test comes after the last step, once every CHECK line passes.';
const handtestRule = ({ handtest, runnerCommit, perStep, isLast }) => {
  if (handtest === 'off') return handRule(runnerCommit, perStep);
  if (handtest === 'batch') return perStep && !isLast ? batchWait : batchRule(runnerCommit);
  return '';
};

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
  const hand = handtestRule({ handtest, runnerCommit, perStep, isLast: !!step && step.n === lastStep });
  if (hand) out.push(hand);
  return `\n\n${out.join('\n')}`;
}

// Appended to every builder prompt that may lead to a check run. The lane server cuts a bash call that names no
// timeout at 30 s (laneServerEnv in runner/server.mjs): step 4f found 14 of 373 no-timeout calls hung in the
// sandbox and none of 134 with one, and legitimate no-timeout calls took at most 10.2 s.
export const checkHelp = (task) => `\n\nRun a CHECK line with \`node tasks/${task}.lane/check.mjs <N>\` (1 = first line, \`all\` = every line, no argument lists them). It runs outside your sandbox, where the local network works, and prints the output and exit code. Use it instead of running a check command directly.\nPass a timeout of 600000 on the bash call for the check helper and for every test, install and build command: a bash call without a timeout is stopped after 30 s.`;

// The commit subject a numbered step asks for (`commit as "step 1: add usage report"`), per step number. Under
// COMMIT: runner the runner commits with it, so a brief written for a worker commit gets the subject it names:
// on a 0.14.0 candidate S lane the runner's default subject made the reviewer fail the lane over the message.
// A subject without its "step N:" prefix gets one, since the runner tracks steps by that prefix.
const ASKED_RE = /\bcommit(?:\s+(?:it|this|this step|the step|the change|them))?\s+(?:as|-m|with\s+(?:the\s+)?(?:subject|message))\s+["\u201c'`]([^"\u201d'`\r\n]{1,200})["\u201d'`]/i;
export function askedSubjects(brief) {
  const out = new Map();
  for (const m of String(brief).matchAll(/^\s*(\d+)\.\s+(.+)$/gm)) {
    const asked = (m[2].match(ASKED_RE) || [])[1];
    if (!asked) continue;
    const n = Number(m[1]); const s = oneLine(asked, 200);
    out.set(n, new RegExp(`^step\\s*${n}\\s*:`, 'i').test(s) ? s : `step ${n}: ${s}`);
  }
  return out;
}

export const stepSubject = (step, asked) => asked || `step ${step.n}: ${oneLine(step.text, 120)}`;

export function nextStepPrompt({ subject, next, lines = [], lastStep, handtest = 'on', carried = [] }) {
  return `The runner committed the previous step as "${subject}"${carried.length ? ` with CHECK ${lineWords(carried)} still failing; the final gate runs it after the last step` : ''}. Now do step ${next.n}: ${next.text}\nDo not commit; end your turn when step ${next.n} is done, and the runner commits it once its CHECK lines pass. ${stepGate({ step: next, lines, lastStep })}${handtest === 'on' ? '' : ' ' + handtestRule({ handtest, runnerCommit: true, perStep: true, isLast: next.n === lastStep })}`;
}

// The ending of every runner message that asks the builder for more work: "commit" in the default
// mode, "end your turn, the runner commits" with COMMIT: runner.
export const commitAsk = (runnerCommit, subject) => (runnerCommit
  ? 'end your turn; do not commit (the runner commits once the checks pass)'
  : `commit${subject ? ` as "${subject}"` : ' the fix'}`);
