//   F. A file whose path has a non-ASCII character and a space is fingerprinted (reuse still works).
import { pool } from './lib/pool.mjs';
import { harness, finish } from './lib/fakelane.mjs';
const { tmp, results, check, base, lane } = harness('ca-fastgates-');

const count = (n) => `node -e "require('fs').appendFileSync('tasks/work.lane/count${n}.txt','x')"`;
const sleep = (ms) => `node -e "setTimeout(()=>{}, ${ms})"`;
const pass = `node -e "process.exit(0)"`;
const SLOW = [sleep(500), sleep(500), sleep(500), sleep(500)];
const countBrief = `Goal: counter checks.\n1. Write page1.html. Commit.\nCHECK: ${count(1)}\nCHECK: ${count(2)}\n`;
const slowBrief = `Goal: slow checks.\n1. Write page1.html. Commit.\n${SLOW.map((c) => 'CHECK: ' + c).join('\n')}\n`;
const slowBriefParallel = (n) => `Goal: slow checks.\nCHECK_PARALLEL: ${n}\n1. Write page1.html. Commit.\n${SLOW.map((c) => 'CHECK: ' + c).join('\n')}\n`;
const failFirstBrief = `Goal: stop at the first failure.\n1. Write page1.html. Commit.\nCHECK: node -e "process.exit(5)"\nCHECK: ${count(2)}\n`;
const reviewBrief = (goal) => `Goal: ${goal}.\n1. Write page1.html. Commit.\nCHECK: ${pass}\n`;
const BIG = Array.from({ length: 800 }, (_, i) => `LARGE_LINE_${i}_${'x'.repeat(40)}`).join('\n') + '\n';
const UNI = { 'caf\u00e9 notes.txt': 'hello \u03b1\n' };
const REV = { NO_REVIEW: '', STEP_REVIEW: '0', FAKE_REVIEW_MS: '600' };
const multiFailBrief = `Goal: multi fail.\nCHECK_PARALLEL: 4\n1. Write page1.html. Commit.\nCHECK: node -e "process.exit(3)"\nCHECK: ${sleep(300)}\nCHECK: node -e "process.exit(7)"\nCHECK: ${sleep(300)}\n`;

const span = (gates) => Math.max(...gates.map((g) => g.at + (g.ms || 0))) - Math.min(...gates.map((g) => g.at));
const orderOf = (gates) => JSON.stringify(gates.map((g) => g.gate));

const [a, b, c, d, e, f, g, j, k, l, m, o0, p, h, i, n] = await pool(4, [
  () => lane('reuse', countBrief, ['write:page1.html=<p>thing 1</p>\n+run:all+commit:1']),
  () => lane('mutate', countBrief, ['commit:1+run:all+commit:2']),
  () => lane('seq', slowBrief, ['commit:1']),
  () => lane('par', slowBrief, ['commit:1'], { CHECK_PARALLEL: '4' }),
  () => lane('stopfirst', failFirstBrief, ['commit:1'], { MAX_FIXES: '0' }),
  () => lane('unicode', countBrief, ['write:page1.html=<p>thing 1</p>\n+run:all+commit:1'], {}, UNI),
  () => lane('unicode-mutate', countBrief, ['run:all+write:caf\u00e9 notes.txt=CHANGED\n+commit:1'], {}, UNI),
  () => lane('serverreuse', countBrief, ['commit:1+run:all+run:all']),
  () => lane('serverinvalidate', countBrief, ['run:all+write:page1.html=<p>thing 1</p>\n+run:all+commit:1']),
  () => lane('briefpar', slowBriefParallel(4), ['commit:1']),
  () => lane('envwins', slowBriefParallel(1), ['commit:1'], { CHECK_PARALLEL: '4' }),
  () => lane('envzero', slowBriefParallel(4), ['commit:1'], { CHECK_PARALLEL: '0' }),
  () => lane('parmulti', multiFailBrief, ['commit:1'], { MAX_FIXES: '0' }),
  () => lane('revsmall', reviewBrief('review small'), ['commit:1'], REV),
  () => lane('revlarge', reviewBrief('review large'), [`write:big.txt=${BIG}+commit:1`], REV),
  () => lane('specadopt', reviewBrief('review adopt'), ['commit:1'], { NO_REVIEW: '', STEP_REVIEW: '0', FAKE_REVIEW_MS: '8000', STEP_REVIEW_TIMEOUT: '1' }),
]);

check('A lane ends DONE', a.code === 0 && a.st?.result === 'done', `${a.code} ${a.st?.result} ${a.st?.reason || ''}`);
const aWc = a.st?.workerChecks || [];
check('A the worker run records a content fingerprint for every line', aWc.length >= 2 && aWc.every((x) => typeof x.fp === 'string' && x.fp),
  JSON.stringify(aWc.map((x) => [x.n, x.code, x.clean, !!x.fp])).slice(0, 300));
check('A the gate reused the green runs across the commit (reused: true, checks ran once)',
  a.gates.length === 2 && a.gates.every((x) => x.ok && x.reused === true) && a.count1 === 1 && a.count2 === 1,
  `count1 ${a.count1} count2 ${a.count2} gates ${JSON.stringify(a.gates.map((x) => [x.gate.slice(0, 24), x.ok, x.reused]))}`);

check('B a commit that changes content: the gate runs the checks again (no reuse)',
  b.code === 0 && b.count1 === 2 && b.count2 === 2 && !b.gates.some((x) => x.reused),
  `${b.code} count1 ${b.count1} count2 ${b.count2} reused ${b.gates.filter((x) => x.reused).length}`);

check('C default: the CHECK lines run one at a time and all pass', c.code === 0 && c.gates.length === 4 && c.gates.every((x) => x.ok && !x.reused), JSON.stringify(c.gates.map((x) => [x.gate.slice(0, 30), x.ok, x.ms])));
check('C default: the gate output keeps CHECK order', orderOf(c.gates) === JSON.stringify(SLOW), orderOf(c.gates).slice(0, 200));
const seqSpan = c.gates.length === 4 ? span(c.gates) : 0;

check('D CHECK_PARALLEL: the CHECK lines run together and all pass', d.code === 0 && d.gates.length === 4 && d.gates.every((x) => x.ok), JSON.stringify(d.gates.map((x) => [x.gate.slice(0, 30), x.ok, x.ms])));
check('D parallelism keeps the gate output in CHECK order', orderOf(d.gates) === JSON.stringify(SLOW), orderOf(d.gates).slice(0, 200));
const parSpan = d.gates.length === 4 ? span(d.gates) : 0;
check('D parallelism cuts the gate span by more than half', seqSpan > 1500 && parSpan > 0 && parSpan * 2 < seqSpan, `sequential ${seqSpan}ms parallel ${parSpan}ms`);

check('E the lane fails on the first failing CHECK line', e.code !== 0 && e.st?.result !== 'done', `${e.code} ${e.st?.result}`);
check('E the second CHECK line never ran its side effect', e.count2 === 0 && e.gates.length === 1 && e.gates[0].ok === false,
  `count2 ${e.count2} gates ${JSON.stringify(e.gates.map((x) => [x.gate.slice(0, 30), x.ok, x.code]))}`);

// F / G: a non-ASCII path with a space must still be fingerprinted (and its change must invalidate).
check('F a non-ASCII, spaced filename is fingerprinted: the gate still reuses',
  f.code === 0 && f.count1 === 1 && f.count2 === 1 && f.gates.every((x) => x.ok && x.reused === true),
  `${f.code} count1 ${f.count1} count2 ${f.count2} reused ${f.gates.filter((x) => x.reused).length}`);
check('G changing the non-ASCII file after the run disables the reuse',
  g.code === 0 && g.count1 === 2 && g.count2 === 2 && !g.gates.some((x) => x.reused),
  `${g.code} count1 ${g.count1} count2 ${g.count2} reused ${g.gates.filter((x) => x.reused).length}`);

check('J a repeated helper on identical content executes the check only once',
  j.code === 0 && j.count1 === 1 && j.count2 === 1 && (j.st?.workerChecks || []).some((x) => x.cached === true),
  `${j.code} count1 ${j.count1} count2 ${j.count2} cached ${(j.st?.workerChecks || []).filter((x) => x.cached).length}`);

check('K a content change between helper runs invalidates the check-service cache',
  k.code === 0 && k.count1 === 2 && k.count2 === 2,
  `${k.code} count1 ${k.count1} count2 ${k.count2}`);

check('L a CHECK_PARALLEL brief line opts in without env',
  l.code === 0 && l.gates.length === 4 && l.gates.every((x) => x.ok) && orderOf(l.gates) === JSON.stringify(SLOW) && span(l.gates) * 2 < seqSpan,
  `span ${span(l.gates)} vs sequential ${seqSpan}`);

check('M the CHECK_PARALLEL env var overrides the brief line',
  m.code === 0 && m.gates.length === 4 && span(m.gates) * 2 < seqSpan,
  `span ${span(m.gates)} vs sequential ${seqSpan}`);

check('O CHECK_PARALLEL=0 forces sequential over the brief value',
  o0.code === 0 && o0.gates.length === 4 && o0.gates.every((x) => x.ok) && orderOf(o0.gates) === JSON.stringify(SLOW) && span(o0.gates) > parSpan * 2,
  `span ${span(o0.gates)} parallel ${parSpan}`);

check('P a parallel run records every CHECK line that ran, in CHECK order',
  p.code !== 0 && p.st?.result !== 'done' && p.gates.length === 4 && p.gates.map((x) => x.ok).join() === 'false,true,false,true',
  `${p.code} ${p.st?.result} gates ${JSON.stringify(p.gates.map((x) => [x.gate.slice(0, 24), x.ok]))}`);

const htext = (h.prompts || []).filter((p) => p.agent === 'plan').map((p) => p.text).join('\n\n');
check('H the final review still runs once and keeps its gate',
  h.code === 0 && h.st?.result === 'done' && h.st?.verdict === 'ready' && (h.st?.reviewRounds || []).length === 1,
  `${h.code} ${h.st?.result} ${h.st?.verdict} rounds ${(h.st?.reviewRounds || []).length}`);
check('H the review prompt carries the brief, the commits, the diff stat and the small diff',
  htext.includes('Task brief (tasks/work.md):') && htext.includes('Goal: review small') && htext.includes('Commits (') &&
  htext.includes('step 1: thing 1') && htext.includes('Diff stat (') && htext.includes('Diff (') && htext.includes('page1.html') &&
  !htext.includes('not inlined here'),
  htext.slice(0, 300));

const itext = (i.prompts || []).filter((p) => p.agent === 'plan').map((p) => p.text).join('\n\n');
check('I the large diff falls back to the diff stat and a read-it-yourself pointer, not the whole diff',
  i.code === 0 && itext.includes('Diff stat (') && itext.includes('big.txt') && itext.includes('not inlined here') &&
  itext.includes('git diff ') && !itext.includes('LARGE_LINE_'),
  itext.slice(0, 300));
check('I the review still runs and keeps its gate',
  i.st?.result === 'done' && i.st?.verdict === 'ready' && (i.st?.reviewRounds || []).length === 1,
  `${i.st?.result} ${i.st?.verdict} rounds ${(i.st?.reviewRounds || []).length}`);

const np = (n.prompts || []).filter((p) => p.agent === 'plan');
check('N a speculative review past its polling budget is adopted on the same session',
  n.code === 0 && n.st?.result === 'done' && n.st?.verdict === 'ready' && (n.st?.reviewRounds || []).length === 1,
  `${n.code} ${n.st?.result} ${n.st?.verdict} rounds ${(n.st?.reviewRounds || []).length}`);
check('N exactly one final-review prompt for the HEAD (no replay)',
  np.length === 1 && np[0].text.includes('Prepared context from the runner'),
  `prompts ${np.length} aborts ${JSON.stringify(n.aborts.slice(0, 120))}`);

finish(results, tmp);
