// Model IDs against the MaaS key's live /models list (runner/modelcheck.mjs): the defaults name models
// MaaS serves, `ca doctor` has a fail row for each configured maas/ model the list lacks (naming the
// closest ID), and `ca lane` refuses to start before its server when the build model is missing. An
// unreachable /models list warns and the lane starts. A stub /models endpoint and the fake CodeArts
// server (checks/lib/fake-codearts.cjs) stand in for MaaS and CodeArts; no real key is used.
import './lib/offline.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run, pool } from './lib/pool.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CA = path.join(ROOT, 'runner', 'ca.mjs');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-models-')));
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 240) : ''}`);

// The key's list on 16 Dec 2026, and a list from after a rename of the flash model.
const LIVE = ['deepseek-v4.1-flash-1017', 'glm-5.3'];
const RENAMED = ['deepseek-v4.1-flash-0901', 'glm-5.3'];
const stub = http.createServer((req, res) => {
  const ids = req.url.startsWith('/live/') ? LIVE : RENAMED;
  const ok = req.url.endsWith('/models') && req.headers.authorization === 'Bearer fake-maas';
  res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
  res.end(ok ? JSON.stringify({ object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }) : '{"error":"unauthorized"}');
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const stubUrl = (list) => `http://127.0.0.1:${stub.address().port}/${list}/openai/v1`;

// ---- 1. pure helpers and the defaults ----
const env0 = { ...process.env };
process.env.MAAS_API_KEY = 'fake-maas';
for (const k of ['BUILD_MODEL', 'REVIEW_MODEL', 'STEP_REVIEW_MODEL', 'THINK_FALLBACK_MODEL']) delete process.env[k];
const M = await import(pathToFileURL(path.join(ROOT, 'runner', 'modelcheck.mjs')).href);
const defaults = M.configModels({ STEP_REVIEW: '1' });
check('every MaaS default (build, review, step review, think fallback) is in the live list', defaults.length === 4 && defaults.every((m) => LIVE.includes(M.maasApiId(m.ref))), JSON.stringify(defaults.map((m) => `${m.role}=${m.ref}`)));
check('the -fast alias sends the live flash ID', M.maasApiId('maas/deepseek-v4.1-flash-fast') === 'deepseek-v4.1-flash-1017', M.maasApiId('maas/deepseek-v4.1-flash-fast'));
check('closest ID: a dated rename of the old ID', M.closestId('deepseek-v4.1-flash', LIVE) === 'deepseek-v4.1-flash-1017');
check('closest ID: the longest shared prefix', M.closestId('deepseek-v4.1-flash-1017', RENAMED) === 'deepseek-v4.1-flash-0901');
check('non-maas models are not compared', M.compareModels([{ role: 'build', ref: 'huaweicloud-maas/GLM-5.2' }], LIVE).length === 0);
process.env = env0;

// ---- 2. ca doctor ----
const settings = path.join(tmp, 'settings.json'); fs.writeFileSync(settings, JSON.stringify({ security: { trustedFolders: [] } }));
const reg = path.join(tmp, 'registry'); fs.mkdirSync(reg);
const base = { ...process.env, CA_REGISTRY: reg, CA_SETTINGS: settings, CA_CREDENTIALS: path.join(tmp, 'creds.json'), CA_DASH: '0', CA_DASH_PORT: '9',
  CODEARTS_EXE: process.execPath, NO_REVIEW: '1', CODEARTS_CLI_AK: 'fake-ak', CODEARTS_CLI_SK: 'fake-sk', MAAS_API_KEY: 'fake-maas', STALL_S: '60', THINK_S: '0', LANE_TIMEOUT: '120' };
for (const k of ['BUILD_MODEL', 'REVIEW_MODEL', 'STEP_REVIEW_MODEL', 'THINK_FALLBACK_MODEL']) delete base[k];
// Doctor checks a review model only when the lane would call it: no NO_REVIEW, and step reviews only when on.
const doctorRows = async (dir, list, env = {}) => {
  const r = await run(process.execPath, [CA, 'doctor', '--json', dir], { env: { ...base, NO_REVIEW: '', STEP_REVIEW: '', MAAS_BASE_URL: list, ...env }, timeout: 60000 });
  try { return JSON.parse(r.stdout).checks.filter((c) => /^model|^maas models/.test(c.name)); } catch { return [{ name: 'parse', status: 'fail', detail: (r.stdout + r.stderr).slice(0, 200) }]; }
};
const docRepo = path.join(tmp, 'doc'); fs.mkdirSync(path.join(docRepo, 'tasks'), { recursive: true });
spawnSync('git', ['init', '-q'], { cwd: docRepo });
let rows = await doctorRows(docRepo, stubUrl('live'));
check('doctor, live list: a row per default model (build, review, think fallback), all ok', rows.length === 3 && rows.every((r) => r.status === 'ok') && !rows.some((r) => r.name === 'model step review'), JSON.stringify(rows));
rows = await doctorRows(docRepo, stubUrl('live'), { STEP_REVIEW_MODEL: 'maas/deepseek-v4.1-flash-gone' });
check('doctor, step reviews off: a missing step-review model has no row', rows.length === 3 && rows.every((r) => r.status === 'ok'), JSON.stringify(rows));
rows = await doctorRows(docRepo, stubUrl('live'), { STEP_REVIEW_MODEL: 'maas/deepseek-v4.1-flash-gone', STEP_REVIEW: '1' });
check('doctor, STEP_REVIEW=1: the missing step-review model is a fail row', rows.find((r) => r.name === 'model step review')?.status === 'fail', JSON.stringify(rows));
rows = await doctorRows(docRepo, stubUrl('live'), { REVIEW_MODEL: 'maas/glm-gone', NO_REVIEW: '1' });
check('doctor, NO_REVIEW=1: no review model row', rows.length === 2 && !rows.some((r) => /review/.test(r.name)), JSON.stringify(rows));
rows = await doctorRows(docRepo, stubUrl('renamed'));
const buildRow = rows.find((r) => r.name === 'model build');
check('doctor, renamed list: the build model has a fail row', buildRow?.status === 'fail', JSON.stringify(rows));
check('the fail row names the missing model and the closest available ID', /deepseek-v4\.1-flash-1017/.test(buildRow?.detail) && /maas\/deepseek-v4\.1-flash-0901/.test(buildRow?.detail) && /BUILD_MODEL=maas\/deepseek-v4\.1-flash-0901/.test(buildRow?.fix), JSON.stringify(buildRow));
check('doctor, renamed list: the listed review model stays ok', rows.find((r) => r.name === 'model review')?.status === 'ok');
fs.writeFileSync(path.join(docRepo, 'tasks', 'old.md'), 'MODEL: maas/deepseek-v4.1-flash\n1. x. Commit.\n');
rows = await doctorRows(docRepo, stubUrl('live'));
const briefRow = rows.find((r) => r.name === 'model build (tasks/old.md)');
check('doctor: a brief MODEL: line the list lacks is a fail row with the fix in that brief', briefRow?.status === 'fail' && /tasks\/old\.md/.test(briefRow.fix) && /maas\/deepseek-v4\.1-flash-1017/.test(briefRow.fix), JSON.stringify(briefRow));
fs.rmSync(path.join(docRepo, 'tasks', 'old.md'));
rows = await doctorRows(docRepo, 'http://127.0.0.1:9/openai/v1');
check('doctor, unreachable /models: one warn row, no fail', rows.length === 1 && rows[0].status === 'warn', JSON.stringify(rows));

// ---- 3. ca lane ----
async function lane(name, list, script = ['ok'], env = {}, brief = 'Reply done.\n') {
  const repo = path.join(tmp, name); fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'checks', 'lib', 'fake-codearts.cjs'), path.join(repo, 'serve'));
  fs.writeFileSync(path.join(repo, 'fake-script.json'), JSON.stringify(script));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\n');
  fs.writeFileSync(path.join(repo, 'tasks', 'probe.md'), brief);
  const g = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  g('init', '-q'); g('add', '-A'); g('-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init');
  const r = await run(process.execPath, [CA, 'lane', repo, 'probe'], { cwd: repo, env: { ...base, MAAS_BASE_URL: list, ...env }, timeout: 100000 });
  const read = (f) => { try { return fs.readFileSync(path.join(repo, f), 'utf8'); } catch { return ''; } };
  let st = null; try { st = JSON.parse(read('tasks/probe.lane/state.json')); } catch {}
  const prompts = read('fake-prompts.log').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  let dump = null; try { dump = JSON.parse(fs.readFileSync(path.join(tmp, `${name}-env.json`), 'utf8')).env; } catch {}
  return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), turns: read('fake-turns.log').split(/\r?\n/).filter(Boolean).length, state: !!st, st, summary: read('tasks/probe.lane/summary.md'), prompts, dump };
}
// The step-review model only matters when step reviews are on (off by default since 0.13.0).
const STEP_GONE = { STEP_REVIEW_MODEL: 'maas/deepseek-v4.1-flash-gone' };
const dumpIn = (name) => ({ CA_DUMP_ENV: path.join(tmp, `${name}-env.json`) });
const [renamed, live, offline, gone, stepOff, stepOn, effort, effortBad, noReview, reviewGone, effGlm, effDefault, effBriefOn, effBriefOff] = await pool(4, [() => lane('renamed', stubUrl('renamed')), () => lane('live', stubUrl('live')), () => lane('offline', 'http://127.0.0.1:9/openai/v1'),
  () => lane('gone', stubUrl('live'), ['nomodel', 'ok']),
  () => lane('stepoff', stubUrl('live'), ['ok'], { ...STEP_GONE, NO_REVIEW: '', STEP_REVIEW: '' }),
  () => lane('stepon', stubUrl('live'), ['ok'], { ...STEP_GONE, NO_REVIEW: '', STEP_REVIEW: '1' }),
  () => lane('effort', stubUrl('live'), ['ok'], { CA_BUILD_EFFORT: 'none', ...dumpIn('effort') }),
  () => lane('effortbad', stubUrl('live'), ['ok'], { CA_BUILD_EFFORT: 'no ne' }),
  () => lane('noreview', stubUrl('live'), ['ok'], { REVIEW_MODEL: 'maas/glm-gone', NO_REVIEW: '1' }),
  () => lane('reviewgone', stubUrl('live'), ['ok'], { REVIEW_MODEL: 'maas/glm-gone', NO_REVIEW: '' }),
  () => lane('effglm', stubUrl('live'), ['ok'], { BUILD_MODEL: 'maas/glm-5.3' }),
  () => lane('effdefault', stubUrl('live'), ['ok'], { CA_BUILD_EFFORT: 'default' }),
  () => lane('effbriefon', stubUrl('live'), ['ok'], { CA_BUILD_EFFORT: 'default' }, 'BUILD_EFFORT: none\nReply done.\n'),
  () => lane('effbriefoff', stubUrl('live'), ['ok'], { CA_BUILD_EFFORT: 'none' }, 'BUILD_EFFORT: default\nReply done.\n')]);
check('lane, renamed list: refused with exit 1', renamed.code === 1, `${renamed.code} ${renamed.out.slice(-300)}`);
check('lane, renamed list: no server started and no turn played', !/starting codearts server/.test(renamed.out) && !renamed.turns && !renamed.state, renamed.out.slice(-300));
check('lane refusal names the build model and the closest ID, not the unused step-review model', /build, think fallback model maas\/deepseek-v4\.1-flash-1017 is not/.test(renamed.out) && /maas\/deepseek-v4\.1-flash-0901/.test(renamed.out), renamed.out.slice(-300));
check('step reviews off: a missing step-review model does not stop the lane', stepOff.code === 0 && stepOff.turns >= 1 && !/step review model/.test(stepOff.out), `${stepOff.code} ${stepOff.out.slice(-300)}`);
check('step reviews on (STEP_REVIEW=1): a missing step-review model refuses the lane', stepOn.code === 1 && !stepOn.turns && /step review model maas\/deepseek-v4\.1-flash-gone is not/.test(stepOn.out), `${stepOn.code} ${stepOn.out.slice(-300)}`);
check('NO_REVIEW=1: a missing review model does not stop the lane', noReview.code === 0 && noReview.turns === 1 && !/review model/.test(noReview.out), `${noReview.code} ${noReview.out.slice(-300)}`);
check('with reviews on, a missing review model refuses the lane', reviewGone.code === 1 && !reviewGone.turns && /review model maas\/glm-gone is not/.test(reviewGone.out), `${reviewGone.code} ${reviewGone.out.slice(-300)}`);
check('lane, live list: starts and finishes', live.code === 0 && live.turns === 1 && /DONE/.test(live.out), `${live.code} ${live.out.slice(-300)}`);
// ---- CA_BUILD_EFFORT: the build model's calls carry options.reasoningEffort, nothing else changes ----
// Since 0.14.1 the default flash builder runs with thinking off unless the brief or env says otherwise.
const buildId = (x) => x.prompts[0]?.model?.modelID;
check('no CA_BUILD_EFFORT: the default flash builder uses the -effort-none alias', buildId(live) === 'deepseek-v4.1-flash-1017-effort-none', JSON.stringify(live.prompts[0]?.model));
check('no CA_BUILD_EFFORT: a glm build model gets no effort (MaaS answers none with HTTP 400)', effGlm.code === 0 && buildId(effGlm) === 'glm-5.3', `${effGlm.code} ${JSON.stringify(effGlm.prompts[0]?.model)}`);
check('CA_BUILD_EFFORT=default: the flash builder gets no effort (thinking on)', effDefault.code === 0 && buildId(effDefault) === 'deepseek-v4.1-flash-1017', `${effDefault.code} ${JSON.stringify(effDefault.prompts[0]?.model)}`);
check('brief BUILD_EFFORT: none wins over CA_BUILD_EFFORT=default', effBriefOn.code === 0 && buildId(effBriefOn) === 'deepseek-v4.1-flash-1017-effort-none', `${effBriefOn.code} ${JSON.stringify(effBriefOn.prompts[0]?.model)}`);
check('brief BUILD_EFFORT: default wins over CA_BUILD_EFFORT=none', effBriefOff.code === 0 && buildId(effBriefOff) === 'deepseek-v4.1-flash-1017', `${effBriefOff.code} ${JSON.stringify(effBriefOff.prompts[0]?.model)}`);
const effortModels = (() => { try { return JSON.parse(effort.dump.OPENCODE_CONFIG_CONTENT).provider.maas.models; } catch { return {}; } })();
const alias = effortModels['deepseek-v4.1-flash-1017-effort-none'];
check('CA_BUILD_EFFORT=none: the lane starts (the alias sends the live model ID) and finishes', effort.code === 0 && effort.turns === 1, `${effort.code} ${effort.out.slice(-300)}`);
check('CA_BUILD_EFFORT=none: the build prompt uses the effort alias', effort.prompts[0]?.model?.modelID === 'deepseek-v4.1-flash-1017-effort-none' && effort.prompts[0]?.model?.providerID === 'maas', JSON.stringify(effort.prompts[0]?.model));
check('CA_BUILD_EFFORT=none: the alias sends the flash model ID with reasoningEffort none', alias?.id === 'deepseek-v4.1-flash-1017' && alias?.options?.reasoningEffort === 'none', JSON.stringify(alias));
check('CA_BUILD_EFFORT=none: the plain flash model (think fallback) keeps its default', effortModels['deepseek-v4.1-flash-1017'] && !effortModels['deepseek-v4.1-flash-1017'].options?.reasoningEffort, JSON.stringify(effortModels['deepseek-v4.1-flash-1017']));
check('CA_BUILD_EFFORT with a malformed level refuses the lane before any turn', effortBad.code === 1 && !effortBad.turns && /CA_BUILD_EFFORT=no ne is not a reasoning effort level/.test(effortBad.out), `${effortBad.code} ${effortBad.out.slice(-200)}`);
// ---- 4. a model that disappears after the start: the provider's "does not exist" error ends the lane at once ----
check('"model does not exist" ends the lane on attempt 1 with exit 1', gone.code === 1 && gone.turns === 1 && gone.st?.result === 'failed', `${gone.code} turns=${gone.turns} ${gone.st?.result} ${gone.out.slice(-300)}`);
check('it is a config interruption and no resume was tried', gone.st?.interruptions?.length === 1 && gone.st.interruptions[0].kind === 'config' && !/resume 1\//.test(gone.out), JSON.stringify(gone.st?.interruptions?.map((i) => i.kind)));
check('the summary names the model ID', /config: model maas\/deepseek-v4\.1-flash-1017 does not exist/.test(gone.summary), gone.summary.split('\n')[0]);
check('the lead hint names the model ID', /maas\/deepseek-v4\.1-flash-1017/.test(gone.st?.reason || ''), gone.st?.reason);
check('lane, unreachable /models: warns and finishes', offline.code === 0 && offline.turns === 1 && /could not check the MaaS model list/.test(offline.out), `${offline.code} ${offline.out.slice(-300)}`);

stub.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(results.join('\n'));
const fails = results.filter((x) => x.startsWith('FAIL')).length;
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
