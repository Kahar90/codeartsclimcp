// Contract check for the E1 measurement tools (tools/lane-profile.mjs, tools/bench.mjs, tools/bench-report.mjs).
//   A. lane-profile on the recorded pilot lane (bench/recorded/pilot-usage.lane) reproduces the plan's profile:
//      18 builder turns whose role totals equal the lane's own tokensBy, turns 1-6 / 7-15 / 16-18 at about
//      135k / 286k / 107k tokens, hand-testing on turns 7-14, and a 2-turn 51k reviewer.
//   B. Token fields a provider does not report stay unknown (null, "?"), never zero.
//   C. bench-report applies the section 5 rule to a synthetic results file: adopt, reject on a hidden-rate drop,
//      reject on a new out-of-scope file, insufficient without route C; legacy and fake rows are skipped.
//   D. One fake-server bench run of route C (and one of route D) on workload S: the brief gains the acceptance CHECK, the builder rule
//      and the E2 line, the acceptance file is in the lane and the hidden suite is not, and the row is complete.
//   E. bench-report --compare <candidate>,<baseline> groups by variant (a row without one counts as its route),
//      applies the same rule and decision text per workload and overall; bench --variant records the name and a
//      row without --variant records its route letter.
//   F. tools/meter.mjs forwards every request unchanged and counts each chat completion's usage per run key
//      (streamed or not, errors included); bench --meter stores row.metered; bench-report prints the metered
//      numbers next to fresh and decides the same with or without them. Every route but B lets a lane add a
//      new test file under checks/ without counting it as out of scope.
import './lib/offline.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { startMeter } from '../tools/meter.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-benchharness-')));
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).replace(/\s+/g, ' ').slice(0, 300) : ''}`);
const node = (args, opts = {}) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 180000, ...opts });
const json = (r) => { try { return JSON.parse(r.stdout.trim().split(/\r?\n/).pop()); } catch { return null; } };
const near = (x, want, tol) => Math.abs(x - want) <= tol;

// A. The pilot profile.
const lane = path.join(ROOT, 'bench', 'recorded', 'pilot-usage.lane');
const p = json(node(['tools/lane-profile.mjs', lane, '--json']));
const st = JSON.parse(fs.readFileSync(path.join(lane, 'state.json'), 'utf8'));
const b = p?.roles?.build; const rv = p?.roles?.review;
check('the builder has 18 turns and the reviewer 2', b?.turns === 18 && rv?.turns === 2, JSON.stringify({ b: b?.turns, r: rv?.turns }));
check('role totals equal the lane state tokensBy', ['build', 'review'].every((r) => ['input', 'output', 'reasoning', 'cacheRead'].every((f) => p?.roles?.[r]?.[f] === st.tokensBy[r][f])));
const span = (lo, hi) => (p?.turns || []).filter((t) => t.role === 'build' && t.turn >= lo && t.turn <= hi).reduce((a, t) => a + ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite'].reduce((s, f) => s + (t.tokens[f] || 0), 0), 0);
check('builder turns 1-6, 7-15 and 16-18 are about 135k, 286k and 107k tokens', near(span(1, 6), 135000, 2000) && near(span(7, 15), 286000, 2000) && near(span(16, 18), 107000, 2000), [span(1, 6), span(7, 15), span(16, 18)].join(' '));
check('the reviewer is about 51k tokens', near(rv?.total ?? 0, 51000, 1000), rv?.total);
check('hand-testing is turns 7-14 and the commit work 15-17', JSON.stringify(p?.tags?.['hand-test']?.range) === '[7,8,9,10,11,12,13,14]' && JSON.stringify(p?.tags?.commit?.range) === '[15,16,17]', JSON.stringify(p?.tags && Object.fromEntries(Object.entries(p.tags).map(([k, v]) => [k, v.range]))));
check('code is written on turns 3-4 and checked on turn 6', JSON.stringify(p?.tags?.implement?.range) === '[3,4]' && JSON.stringify(p?.tags?.check?.range) === '[6]');

// B. Unknown token fields.
const sparse = path.join(tmp, 'sparse.lane'); fs.mkdirSync(sparse);
const ev = (o) => JSON.stringify(o);
fs.writeFileSync(path.join(sparse, 'events.jsonl'), [
  ev({ t: 1000, type: 'message.updated', properties: { info: { id: 'u1', role: 'user', agent: 'build', sessionID: 's1' } } }),
  ev({ t: 2000, type: 'message.part.updated', properties: { part: { id: 'k1', sessionID: 's1', type: 'tool', tool: 'read', state: { status: 'completed', input: { filePath: 'a.mjs' } } } } }),
  ev({ t: 3000, type: 'message.part.updated', properties: { part: { id: 'f1', sessionID: 's1', type: 'step-finish', tokens: { input: 10, output: 2 } } } }),
  ev({ t: 5000, type: 'message.part.updated', properties: { part: { id: 'f2', sessionID: 's1', type: 'step-finish', tokens: { input: 5, output: 1, reasoning: 4, cache: { read: 7 } } } } }),
].join('\n'));
const sp = json(node(['tools/lane-profile.mjs', sparse, '--json']));
check('a missing token field is null on the turn, not zero', sp?.turns?.[0]?.tokens?.reasoning === null && sp?.turns?.[0]?.tokens?.cacheRead === null && sp?.turns?.[0]?.tokens?.input === 10, JSON.stringify(sp?.turns?.[0]?.tokens));
check('role totals count the unknown turns', sp?.roles?.build?.unknown?.cacheWrite === 2 && sp?.roles?.build?.cacheWrite === null && sp?.roles?.build?.unknown?.reasoning === 1, JSON.stringify(sp?.roles?.build));
check('turn wall time runs from the prompt, then from the previous step', sp?.turns?.[0]?.ms === 2000 && sp?.turns?.[1]?.ms === 2000);
const text = node(['tools/lane-profile.mjs', sparse]).stdout;
check('the human table prints unknown as ?', /build\s+1\s+orient\s+2\.0s\s+10\s+2\s+\?\s+\?\s+\?/.test(text), text.split('\n')[2]);

// C. bench-report on synthetic rows.
const row = (workload, route, i, o = {}) => ({ label: `syn-${route}-${workload}`, route, workload, run: i, pass: true, wallMs: 100000, firstCheckPassMs: 50000, builderTurns: 18, reviewerTurns: 2,
  fresh: { input: 40000, output: 5000, reasoning: 12000, cacheWrite: 0, total: 57000 }, freshByRole: { build: 40000, review: 17000 }, reported: 580000, fixRounds: 0, outOfScope: [],
  hidden: { passed: 24, total: 25 }, tags: { 'hand-test': { turns: 8, ms: 90000, fresh: 16000, total: 250000 } }, ...o });
const set = (mk) => [1, 2, 3].flatMap((i) => ['S', 'M'].flatMap((w) => [row(w, 'B', i), row(w, 'C', i, mk(w, i))]));
const better = () => ({ wallMs: 60000, fresh: { input: 20000, output: 3000, reasoning: 6000, cacheWrite: 0, total: 29000 }, tags: {} });
const rep = (rows, extra = []) => { const f = path.join(tmp, `r${Math.random().toString(36).slice(2)}.jsonl`); fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); return json(node(['tools/bench-report.mjs', '--results', f, '--json', ...extra])); };
const adopt = rep([...set(better), { label: 'legacy', wallMs: 1 }, { ...row('S', 'C', 9), fake: true, wallMs: 1 }]);
check('C 40% faster and 49% leaner with the same hidden rate is adopted', adopt?.decision?.verdict === 'adopt' && !adopt.decision.provisional && adopt.workloads.S.decision.verdict === 'adopt', JSON.stringify(adopt?.decision));
check('legacy rows and fake rows are skipped', adopt?.skipped?.legacy === 1 && adopt?.skipped?.fake === 1 && adopt?.workloads?.S?.routes?.C?.runs === 3, JSON.stringify(adopt?.skipped));
check('medians are reported per workload and route', adopt?.workloads?.M?.routes?.C?.metrics?.wallMs?.median === 60000 && adopt?.workloads?.M?.routes?.B?.metrics?.freshTotal?.median === 57000);
const worse = rep(set((w, i) => ({ ...better(), ...(w === 'M' && i === 1 ? { hidden: { passed: 20, total: 25 } } : {}) })));
check('a lower hidden pass rate on one workload rejects C', worse?.workloads?.M?.decision?.verdict === 'reject' && worse?.decision?.verdict === 'reject' && /hidden pass rate/.test(worse.workloads.M.decision.reasons.join()), JSON.stringify(worse?.workloads?.M?.decision));
const scope = rep(set((w, i) => ({ ...better(), ...(w === 'S' && i === 2 ? { outOfScope: ['tokens.mjs'] } : {}) })));
check('a new out-of-scope edit rejects C', scope?.workloads?.S?.decision?.verdict === 'reject' && /tokens\.mjs/.test(scope.workloads.S.decision.reasons.join()));
const slow = rep(set(() => ({ wallMs: 85000, fresh: { input: 20000, output: 3000, reasoning: 6000, cacheWrite: 0, total: 29000 } })));
check('15% less wall time is not enough', slow?.workloads?.S?.decision?.verdict === 'reject' && /wall time 15% less/.test(slow.workloads.S.decision.reasons.join()), JSON.stringify(slow?.workloads?.S?.decision?.reasons));
const onlyB = rep(set(better).filter((r) => r.route === 'B'));
check('without route C the verdict is insufficient', onlyB?.decision?.verdict === 'insufficient');

// E. Variant comparison on synthetic rows: two runner versions, both on route B.
const vset = (mk) => [1, 2, 3].flatMap((i) => ['S', 'M'].flatMap((w) => [row(w, 'B', i, { variant: 'v12' }), row(w, 'B', i, { variant: 'v13', ...mk(w, i) })]));
const vAdopt = rep(vset(better), ['--compare', 'v13,v12']);
check('--compare v13,v12: groups by variant and adopts the faster, leaner one per workload and overall',
  vAdopt?.by === 'variant' && vAdopt?.decision?.verdict === 'adopt' && vAdopt.workloads.S.decision.verdict === 'adopt' && vAdopt.workloads.M.routes.v13?.runs === 3 && vAdopt.workloads.M.routes.v12?.metrics?.wallMs?.median === 100000,
  JSON.stringify({ by: vAdopt?.by, d: vAdopt?.decision, groups: vAdopt && Object.keys(vAdopt.workloads.M.routes) }));
const vSlow = rep(vset(() => ({ wallMs: 85000, fresh: { input: 20000, output: 3000, reasoning: 6000, cacheWrite: 0, total: 29000 } })), ['--compare', 'v13,v12']);
check('--compare uses the same thresholds: 15% less wall time is not enough', vSlow?.decision?.verdict === 'reject' && /wall time 15% less/.test(vSlow.workloads.S.decision.reasons.join()), JSON.stringify(vSlow?.workloads?.S?.decision?.reasons));
const vMissing = rep(vset(better), ['--compare', 'v14,v12']);
check('--compare with an unknown candidate is insufficient and names the missing variant', vMissing?.decision?.verdict === 'insufficient' && /missing variant v14/.test(vMissing.workloads.S.decision.reasons.join()), JSON.stringify(vMissing?.workloads?.S?.decision));
const vDefault = rep(vset(better));
check('without --compare the report still groups by route: C vs B (only route B here, so insufficient)', vDefault?.by === 'route' && vDefault?.decision?.verdict === 'insufficient' && Object.keys(vDefault.workloads.S.routes).join() === 'B' && /missing route C/.test(vDefault.workloads.S.decision.reasons.join()));
const vFallback = rep(set(better), ['--compare', 'C,B']);
check('rows without a variant fall back to their route letter', vFallback?.decision?.verdict === 'adopt' && vFallback.workloads.M.routes.C?.runs === 3, JSON.stringify(vFallback?.decision));
const vText = (() => { const f = path.join(tmp, 'vtext.jsonl'); fs.writeFileSync(f, vset(better).map((x) => JSON.stringify(x)).join('\n') + '\n'); return node(['tools/bench-report.mjs', '--results', f, '--compare', 'v13,v12']).stdout; })();
check('the printed report names the variants and the comparison', /variant v12\s+variant v13/.test(vText) && /decision v13 vs v12: adopt/.test(vText) && /^decision v13 vs v12 across M and S: adopt$/m.test(vText), vText.split('\n').filter((l) => /variant|decision/.test(l)).join(' | '));
const vBad = node(['tools/bench-report.mjs', '--results', path.join(tmp, 'vtext.jsonl'), '--compare', 'v13']);
check('--compare without two names is refused', vBad.status === 2 && /--compare takes/.test(vBad.stderr), vBad.stderr);

// D. A route C dry run against the fake server.
const bdir = path.join(tmp, 'bench'); const out = path.join(tmp, 'results.jsonl');
const r = node(['tools/bench.mjs', '--label', 'hc', '--route', 'C', '--workload', 'S', '--runs', '1', '--fixes', '0', '--fake', '--results', out], { env: { ...process.env, CA_BENCH_DIR: bdir } });
let rows = []; try { rows = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch {}
const d = rows[0] || {};
const brief = (() => { try { return fs.readFileSync(path.join(d.dir, 'tasks', 'usage.md'), 'utf8'); } catch { return ''; } })();
check('the fake run writes one row for route C on workload S', rows.length === 1 && d.route === 'C' && d.workload === 'S' && d.fake === true, (r.stdout + r.stderr).slice(-300));
check('route C lists the acceptance test as a CHECK after the brief\'s own, then HANDTEST: off and the default E2 line', /CHECK: node smoke\.mjs\r?\nCHECK: node checks\/accept\.check\.mjs/.test(brief) && /^HANDTEST: off$/m.test(brief) && /COMMIT: runner\s*$/.test(brief) && !/Builder rule/.test(brief), brief.slice(-300));
check('the acceptance file is in the lane, the hidden suite is not', !!d.dir && fs.existsSync(path.join(d.dir, 'checks', 'accept.check.mjs')) && !fs.readdirSync(d.dir, { recursive: true }).some((f) => /hidden/.test(String(f))));
check('a run without --variant records its route letter as the variant', d.variant === 'C', d.variant);
const out2 = path.join(tmp, 'results-variant.jsonl');
const r2 = node(['tools/bench.mjs', '--label', 'hv', '--route', 'B', '--variant', 'v13-probe', '--workload', 'S', '--runs', '1', '--fixes', '0', '--fake', '--results', out2], { env: { ...process.env, CA_BENCH_DIR: bdir } });
let v2 = {}; try { v2 = JSON.parse(fs.readFileSync(out2, 'utf8').trim().split('\n')[0]); } catch {}
check('bench --variant records the name in the row', v2.variant === 'v13-probe' && v2.route === 'B', (r2.stdout + r2.stderr).slice(-300));
// Route D: route C's acceptance CHECK and E2 line, with HANDTEST: batch in place of off and no checks/ scope line.
const out3 = path.join(tmp, 'results-d.jsonl');
const r3 = node(['tools/bench.mjs', '--label', 'hd', '--route', 'D', '--workload', 'S', '--runs', '1', '--fixes', '0', '--meter', '--fake', 'write:usage.mjs=// fake+write:checks/extra.check.mjs=// a new test+commit:1', 'ok', '--results', out3], { env: { ...process.env, CA_BENCH_DIR: bdir } });
let d3 = {}; try { d3 = JSON.parse(fs.readFileSync(out3, 'utf8').trim().split('\n')[0]); } catch {}
const briefD = (() => { try { return fs.readFileSync(path.join(d3.dir, 'tasks', 'usage.md'), 'utf8'); } catch { return ''; } })();
check('route D writes a row with route and variant D', d3.route === 'D' && d3.variant === 'D' && d3.fake === true, (r3.stdout + r3.stderr).slice(-300));
check('route D adds the acceptance CHECK, HANDTEST: batch and COMMIT: runner, without HANDTEST: off or the checks/ scope line', /CHECK: node smoke\.mjs\r?\nCHECK: node checks\/accept\.check\.mjs/.test(briefD) && /^HANDTEST: batch$/m.test(briefD) && /^COMMIT: runner$/m.test(briefD) && !/HANDTEST: off/.test(briefD) && !/new test files under checks/.test(briefD), briefD.slice(-300));
check('route D copies the acceptance file into the lane', !!d3.dir && fs.existsSync(path.join(d3.dir, 'checks', 'accept.check.mjs')));
check('route D: a new test file under checks/ is not out of scope', JSON.stringify(d3.outOfScope) === '["page1.html"]', JSON.stringify(d3.outOfScope));
check('bench --meter stores row.metered next to fresh (no model call against the fake server)', d3.metered && d3.metered.calls === 0 && d3.metered.fresh === 0 && 'fresh' in d3, JSON.stringify(d3.metered));
check('a run without --meter has no metered numbers', d.metered === null, JSON.stringify(d.metered));
check('the row carries the hidden result, scope and fix rounds', d.hidden?.total === 25 && JSON.stringify(d.outOfScope) === '["page1.html"]' && d.fixRounds === 3 && d.wallMs > 0, JSON.stringify({ h: d.hidden?.total, o: d.outOfScope, f: d.fixRounds }));

// F. The meter against a stub upstream: a streamed completion, a plain JSON completion, an error and a /models read.
{
  const seen = [];
  const sse = ['data: {"choices":[{"delta":{"content":"hi"}}]}', 'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":300,"prompt_tokens_details":{"cached_tokens":600},"completion_tokens_details":{"reasoning_tokens":200}}}', 'data: [DONE]', ''].join('\n\n');
  const upstream = http.createServer((req, res) => {
    const chunks = []; req.on('data', (x) => chunks.push(x)); req.on('end', () => {
      seen.push({ path: req.url, body: Buffer.concat(chunks).toString(), enc: req.headers['accept-encoding'] || '' });
      if (req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"data":[]}'); return; }
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      if (body.model === 'bad') { res.writeHead(500); res.end('{"error":"boom"}'); return; }
      if (body.stream) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(sse.slice(0, 40)); setTimeout(() => res.end(sse.slice(40)), 20); return; }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 10 } }));
    });
  });
  await new Promise((ok) => upstream.listen(0, '127.0.0.1', ok));
  const logs = path.join(tmp, 'meter'); fs.mkdirSync(logs);
  const meter = await startMeter({ upstream: `http://127.0.0.1:${upstream.address().port}/openai/v1`, logFile: (k) => path.join(logs, `${k}.jsonl`) });
  const post = (key, body) => fetch(`${meter.url(key)}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', 'accept-encoding': 'gzip' }, body: JSON.stringify(body) }).then((x) => x.text());
  const streamed = await post('run-1', { model: 'glm-5.3', stream: true });
  await post('run-1', { model: 'glm-5.3' });
  await post('run-1', { model: 'bad' });
  await post('run-2', { model: 'glm-5.3' });
  const models = await fetch(`${meter.url('run-1')}/models`).then((x) => x.text());
  const t1 = meter.totals('run-1'); const t2 = meter.totals('run-2');
  await meter.close(); upstream.close();
  check('meter: the stream reaches the lane unchanged and the upstream path keeps its base', streamed === sse && seen[0]?.path === '/openai/v1/chat/completions' && models === '{"data":[]}' && seen.some((x) => x.path === '/openai/v1/models'), JSON.stringify(seen.map((x) => x.path)));
  check('meter: the request body is forwarded unchanged, without accept-encoding', seen[0]?.body === JSON.stringify({ model: 'glm-5.3', stream: true }) && seen.every((x) => !x.enc), JSON.stringify(seen[0]));
  check('meter: every chat completion is a call, errors included, and /models is not', t1.calls === 3 && t1.errors === 1 && t2.calls === 1, JSON.stringify(t1));
  check('meter: input is prompt minus cached, output is completion minus reasoning, fresh is their sum', t1.input === 400 + 50 && t1.cacheRead === 600 && t1.reasoning === 200 && t1.output === 100 + 10 && t1.fresh === 450 + 110 + 200, JSON.stringify(t1));
  check('meter: totals are kept per run key', t2.input === 50 && t2.output === 10 && t2.fresh === 60, JSON.stringify(t2));
  const logged = fs.readFileSync(path.join(logs, 'run-1.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  check('meter: each call is logged with its model, status and usage', logged.length === 3 && logged[0].model === 'glm-5.3' && logged[0].usage?.prompt_tokens === 1000 && logged[2].status === 500, JSON.stringify(logged.map((x) => [x.model, x.status])));
}
// F. bench-report prints the metered numbers next to fresh; the verdict ignores them.
{
  const metered = (r, k) => ({ ...r, metered: { calls: 20 + k, errors: 0, input: 30000, output: 4000, reasoning: 9000, cacheRead: 200000, fresh: 43000 + k } });
  const plain = set(better); const withMeter = plain.map((r, k) => metered(r, k));
  const a = rep(plain); const m = rep(withMeter);
  check('bench-report: metered fresh and calls are reported per group', m?.workloads?.S?.routes?.C?.metrics?.meteredFresh?.median != null && m.workloads.S.routes.C.metrics.meteredCalls.median != null && a?.workloads?.S?.routes?.C?.metrics?.meteredFresh?.unknown === 3, JSON.stringify(m?.workloads?.S?.routes?.C?.metrics?.meteredFresh));
  check('bench-report: the metered numbers do not change the decision', JSON.stringify(a?.decision) === JSON.stringify(m?.decision) && JSON.stringify(a?.workloads?.S?.decision) === JSON.stringify(m?.workloads?.S?.decision), JSON.stringify(m?.decision));
  const f = path.join(tmp, 'mtext.jsonl'); fs.writeFileSync(f, withMeter.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const lines = node(['tools/bench-report.mjs', '--results', f]).stdout.split('\n');
  const at = (k) => lines.findIndex((l) => l.trim().startsWith(k + ' '));
  check('bench-report: the printed metered rows sit right after fresh', at('freshTotal') >= 0 && at('meteredFresh') === at('freshTotal') + 1 && at('meteredCalls') === at('freshTotal') + 2 && /meteredFresh\s+43\.\dk/.test(lines[at('meteredFresh')]), lines.filter((l) => /fresh|metered/.test(l)).join(' | '));
}

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log(results.join('\n'));
const fails = results.filter((x) => x.startsWith('FAIL')).length;
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
