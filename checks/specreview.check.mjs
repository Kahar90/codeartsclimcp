import path from 'node:path';
import { pool } from './lib/pool.mjs';
import { harness, finish, jsonl } from './lib/fakelane.mjs';
const { tmp, results, check, lane: runLane } = harness('ca-specreview-', { env: { STEP_REVIEW: '0', FAKE_REVIEW_MS: '3000' }, unset: ['NO_REVIEW', 'REVIEW_FIXES'] });
async function lane(name, { script, review = [['VERDICT', '1. DONE\n2. DONE\nVERDICT: ready']], env = {} }) {
  const t0 = Date.now();
  const r = await runLane(name, 'Goal: two pages.\n1. Write page1.html. Commit.\n2. Write page2.html. Commit.\nCHECK: node -e 0\n', script, env, { 'fake-review.json': JSON.stringify(review) });
  return { ...r, ms: Date.now() - t0, aborts: jsonl(path.join(r.repo, 'fake-aborts.log')), review: r.read('tasks/work.lane/review.md') };
}
const finals = (r) => r.prompts.filter((p) => p.agent === 'plan' && !/STEP VERDICT/.test(p.text));
const gateAt = (r) => (r.st?.phases || []).find((p) => p.phase === 'gate')?.at;

const [used, stale, noreview, partial] = await pool(4, [
  () => lane('used', { script: ['commit:1+commit:2+wait:10000+ok'] }),
  () => lane('stale', { script: ['commit:1+commit:2+wait:7000+commit:3+wait:1000+ok'] }),
  () => lane('noreview', { script: ['commit:1+commit:2+wait:3000+ok'], env: { NO_REVIEW: '1' } }),
  () => lane('partial', { script: ['commit:1+wait:6000+ok', 'commit:2+ok'] }),
]);

let f = finals(used);
check('lane DONE with VERDICT ready', used.code === 0 && used.st?.result === 'done' && used.st?.verdict === 'ready', `${used.code} ${used.st?.result} ${used.st?.verdict}`);
check('exactly one final review ran', f.length === 1, `${f.length}`);
check('it started while the builder was still wrapping up (before the gate phase)', f.length === 1 && gateAt(used) && f[0].t < gateAt(used) - 3000, `prompt ${f[0]?.t} gate ${gateAt(used)}`);
check('state.specReview records head, at and used: true', used.st?.specReview?.used === true && used.st.specReview.head && Number.isFinite(used.st.specReview.at), JSON.stringify(used.st?.specReview));
check('the speculative review used the plan agent and the normal review template', f.length === 1 && f[0].agent === 'plan' && /VERDICT: ready/.test(f[0].text) && /tasks\/work\.md/.test(f[0].text), f[0]?.text?.slice(0, 200));
check('review.md holds the review text', /VERDICT: ready/.test(used.review), used.review.slice(0, 120));
check('the lane finished soon after the gates (no second review wait)', used.ms < 40000, `${used.ms} ms`);

f = finals(stale);
check('stale speculative review: lane DONE, ready', stale.code === 0 && stale.st?.result === 'done' && stale.st?.verdict === 'ready', `${stale.code} ${stale.st?.result}`);
check('the stale review was aborted and a second final review ran on the new HEAD', f.length === 2 && stale.aborts.some((a) => a.agent === 'plan') && stale.st?.specReview?.used === false, `${f.length} aborts ${JSON.stringify(stale.aborts)} ${JSON.stringify(stale.st?.specReview)}`);

check('NO_REVIEW=1: no speculative review', noreview.code === 0 && !noreview.prompts.some((p) => p.agent === 'plan'), `${noreview.code}`);

f = finals(partial);
check('only step 1 of 2 committed: the review starts only after the builder is idle', f.length === 1 && gateAt(partial) && f[0].t >= gateAt(partial) - 500, `prompt ${f[0]?.t} gate ${gateAt(partial)}`);

finish(results, tmp);
