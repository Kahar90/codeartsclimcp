#!/usr/bin/env node
// tools/bench.mjs: time the lead's real loop on a fixed task, so speed claims are measured, not guessed.
//   node tools/bench.mjs --label <name> [--route B|C|D] [--workload S|M] [--runs 2] [--ca <path to ca.mjs>] [--fixes 2]
//                        [--env K=V ...] [--e2-line "<brief line>"|none] [--fake [scenario ...]] [--results <file>]
//                        [--variant <name>] [--meter]
// --variant names what is being compared (a runner version, a setting) and is recorded in each row; it defaults
// to the route letter. tools/bench-report.mjs --compare <candidate>,<baseline> compares two variants.
// Workloads (WORKLOADS below): M, the default, is the 4-step notes API in bench/fixture; S is the usage.mjs CLI
// from the lane-performance pilot (bench/fixture-s, the pilot's start revision and brief).
// Routes change only the brief: B is the workload's brief as written (CA defaults; since 0.14.0 a brief with a CHECK
// line runs COMMIT: runner and HANDTEST: batch by default). C (experiment E1) lists the
// lead's acceptance tests as CHECK lines (S copies bench/accept/S.check.mjs in as checks/accept.check.mjs; M's
// brief already checks its contract) and adds the runner's own brief lines: HANDTEST: off (E1, the builder rule
// lives in the runner) and the E2 line, COMMIT: runner by default (the runner commits). --e2-line replaces that
// line; --e2-line none drops it (route C without E2). D is route C with HANDTEST: batch in place of off (one
// throwaway edge-case script once every CHECK passes) and without C's checks/ scope line, since batch adds no
// test files; --e2-line applies to it the same way.
// Each run copies the fixture into <tmp>/ca-bench/<label>-<i>-<stamp> (or $CA_BENCH_DIR), commits it, and runs
// `ca lane <dir> <task>` (runs in parallel, like real lanes). Then it does what the lead does: while the lane ends
// without VERDICT ready or a CHECK line fails when rerun here, it writes tasks/<task>-fix<k>.md with the reviewer's
// findings (or the failing check) and runs that as a new lane, up to --fixes times. A run passes when the last lane
// ends done with VERDICT ready AND every CHECK line of the route's brief passes outside the lanes. Only then, after
// the loop, the workload's blind hidden suite (bench/hidden/<W>.hidden.mjs, never copied into a lane) runs.
// Each run appends one row to bench/results.jsonl (gitignored; --results picks another file); tools/bench-report.mjs
// summarizes the rows.
// --meter counts every model call each run's lanes make through a local logging proxy in front of MaaS
// (tools/meter.mjs) and stores it as row.metered { calls, errors, input, output, reasoning, cacheRead, fresh }, next
// to row.fresh, which counts only the turns the lane events report. Use it to compare runner versions that make
// different side calls (0.12.0 also calls the model for session titles and memory). Each call is logged in
// <run dir>.meter.jsonl.
// --fake runs every lane against checks/lib/fake-codearts.cjs (scenarios default to one write + commit, then ok), with
// this checkout's runner, a private settings file and fake credentials: a plumbing dry run, no model calls.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { profileLane, summarize } from './lane-profile.mjs';
import { MAAS_DEFAULT, startMeter } from './meter.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// One entry per workload. scope: the paths a lane may change (prefix match); only: the fix brief's file limit.
const WORKLOADS = {
  M: { fixture: 'bench/fixture', task: 'notes', scope: ['server.mjs', 'data/', '.gitignore'], only: 'Only touch server.mjs and .gitignore.', accept: null },
  S: { fixture: 'bench/fixture-s', task: 'usage', scope: ['usage.mjs'], only: 'Only touch usage.mjs.', accept: { from: 'bench/accept/S.check.mjs', to: 'checks/accept.check.mjs' } },
};
// Each route's own brief lines, before the E2 line. Route C: HANDTEST: off gives the builder the E1 rule
// (runner/briefmode.mjs); the scope line lets the test files that rule invites under checks/ pass the workload's
// file limit. Route D: HANDTEST: batch. Every route but B also lists the acceptance test as a CHECK line, and a new
// test file under checks/ never counts as out of scope there (outsideScope).
const ROUTE_LINES = {
  B: null,
  C: ['HANDTEST: off', 'Scope: new test files under checks/ are allowed (the one exception to the file limits above).'],
  D: ['HANDTEST: batch'],
};

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const fail = (m) => { console.error(m); process.exit(2); };
const label = opt('--label'); if (!label) fail('usage: node tools/bench.mjs --label <name> [--route B|C|D] [--workload S|M] [--runs N] [--ca <ca.mjs>] [--fixes N] [--env K=V ...] [--e2-line "<line>"] [--fake [scenario ...]] [--results <file>] [--variant <name>] [--meter]');
const route = opt('--route', 'B'); if (!(route in ROUTE_LINES)) fail(`unknown route ${route} (${Object.keys(ROUTE_LINES).join(', ')})`);
const variant = opt('--variant', route); if (!variant || variant.startsWith('--')) fail('--variant takes a name');
const workload = opt('--workload', 'M'); const W = WORKLOADS[workload]; if (!W) fail(`unknown workload ${workload} (${Object.keys(WORKLOADS).join(' or ')})`);
const e2Opt = opt('--e2-line', null); if (e2Opt != null && route === 'B') fail('--e2-line does not apply to route B');
const e2Line = route === 'B' || e2Opt === 'none' || e2Opt === '' ? null : (e2Opt ?? 'COMMIT: runner');
const routeLines = route === 'B' ? [] : [...ROUTE_LINES[route], ...(e2Line ? [e2Line] : [])];
const fakeAt = argv.indexOf('--fake');
const fake = fakeAt < 0 ? null : (() => { const s = []; for (let i = fakeAt + 1; i < argv.length && !argv[i].startsWith('--'); i++) s.push(argv[i]); return s.length ? s : [`write:${W.scope[0]}=// fake\n+commit:1`, 'ok']; })();
const runs = Number(opt('--runs', '2'));
const resultsFile = path.resolve(opt('--results', path.join(ROOT, 'bench', 'results.jsonl')));
const maxFixes = Number(opt('--fixes', '2'));
const caPath = opt('--ca', fake ? path.join(ROOT, 'runner', 'ca.mjs') : '');
const extraEnv = Object.fromEntries(argv.flatMap((a, i) => (a === '--env' ? [argv[i + 1]] : [])).map((kv) => [kv.split('=')[0], kv.split('=').slice(1).join('=')]));
const base = process.env.CA_BENCH_DIR || path.join(os.tmpdir(), 'ca-bench');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
const win = process.platform === 'win32';
const caCmd = caPath ? [process.execPath, path.resolve(caPath)] : [win ? 'ca.cmd' : 'ca'];
const version = spawnSync(caCmd[0], [...caCmd.slice(1), '--version'], { encoding: 'utf8', shell: win && !caPath }).stdout?.trim();
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
const mins = (ms) => `${(ms / 60000).toFixed(1)} min`;
const git = (dir, ...a) => spawnSync('git', ['-c', 'user.email=bench@x', '-c', 'user.name=bench', ...a], { cwd: dir, encoding: 'utf8' });

// The fake server's environment: private settings and registry, fake credentials, no real model or MaaS call.
function fakeEnv() {
  const settings = path.join(base, '.fake-settings.json');
  fs.writeFileSync(settings, JSON.stringify({ security: { trustedFolders: [] } }));
  return { CODEARTS_EXE: process.execPath, CODEARTS_CLI_AK: 'fake-ak', CODEARTS_CLI_SK: 'fake-sk', MAAS_API_KEY: '', CA_SETTINGS: settings,
    CA_NO_UPDATE_CHECK: '1', STEP_REVIEW: '0', FAKE_REVIEW_MS: '600', FAKE_STEP_GAP_MS: '300', STALL_S: '60', THINK_S: '0', LANE_TIMEOUT: '240' };
}

// The route's brief: the workload's brief (route B), plus the acceptance CHECK and the route's lines (C, D).
function routeBrief(briefB) {
  if (route === 'B') return briefB;
  const lines = [...(W.accept ? [`CHECK: node ${W.accept.to}`] : []), ...routeLines];
  return `${briefB.replace(/\s*$/, '')}\n${lines.join('\n')}\n`;
}
const checkLines = (brief) => brief.split(/\r?\n/).map((l) => /^\s*(?:[-*]\s*)?CHECK:\s*(.+?)\s*$/i.exec(l)?.[1]).filter(Boolean);

function prepare(i) {
  const dir = path.join(base, `${label}-${i}-${stamp}`);
  fs.cpSync(path.join(ROOT, W.fixture), dir, { recursive: true });
  const briefFile = path.join(dir, 'tasks', `${W.task}.md`);
  const brief = routeBrief(fs.readFileSync(briefFile, 'utf8'));
  fs.writeFileSync(briefFile, brief);
  if (route !== 'B' && W.accept) { fs.mkdirSync(path.dirname(path.join(dir, W.accept.to)), { recursive: true }); fs.copyFileSync(path.join(ROOT, W.accept.from), path.join(dir, W.accept.to)); }
  if (fake) {
    // `serve` loads the CJS fake by dynamic import, so it runs whether the fixture's package.json says module or not.
    fs.copyFileSync(path.join(ROOT, 'checks', 'lib', 'fake-codearts.cjs'), path.join(dir, 'fake-codearts.cjs'));
    fs.writeFileSync(path.join(dir, 'serve'), "import('./fake-codearts.cjs');\n");
    fs.writeFileSync(path.join(dir, 'fake-script.json'), JSON.stringify(fake));
  }
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'bench fixture');
  return { dir, brief, start: git(dir, 'rev-parse', 'HEAD').stdout.trim() };
}

const lane = (dir, task, env) => new Promise((res) => {
  const t0 = Date.now();
  // A private registry: bench lanes and their auto-created plans never reach the user's dashboard.
  const ch = spawn(caCmd[0], [...caCmd.slice(1), 'lane', dir, task], { cwd: dir, env: { ...process.env, CA_DASH: '0', CA_REGISTRY: path.join(base, '.registry'), ...env }, shell: win && !caPath, windowsHide: true });
  ch.stdout.on('data', (d) => fs.appendFileSync(`${dir}.log`, d)); ch.stderr.on('data', (d) => fs.appendFileSync(`${dir}.log`, d));
  ch.on('close', (code) => {
    const laneDir = path.join(dir, 'tasks', `${task}.lane`);
    let st = {}; try { st = JSON.parse(fs.readFileSync(path.join(laneDir, 'state.json'), 'utf8')); } catch {}
    let review = ''; try { review = fs.readFileSync(path.join(laneDir, 'review.md'), 'utf8'); } catch {}
    let profile = null; try { profile = profileLane(laneDir); } catch {}
    const ph = st.phases || []; const byPhase = {};
    ph.forEach((p, k) => { const end = ph[k + 1]?.at ?? st.finishedAt ?? Date.now(); byPhase[p.phase] = (byPhase[p.phase] || 0) + (end - p.at); });
    // Passing checks: the worker's check helper runs and the runner's CHECK gates (end time of each pass).
    const passes = [...(st.workerChecks || []).filter((x) => x.code === 0), ...(st.gates || []).filter((x) => x.gate !== 'git clean' && x.ok)].map((x) => x.at + (x.ms || 0));
    const fixes = st.fixes ?? null;
    res({ task, exit: code, ms: Date.now() - t0, result: st.result, verdict: st.verdict, fixes, byPhase, review, profile,
      firstCheckPassAt: passes.length ? Math.min(...passes) : null,
      stepReviews: (st.stepReviews || []).length, workerChecks: (st.workerChecks || []).filter((x) => !x.runner).length, runnerCommits: (st.runnerCommits || []).length, reusedGate: (st.gates || []).some((x) => x.reused),
      reported: st.tokens ? ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite'].reduce((a, f) => a + (st.tokens[f] || 0), 0) : null });
  });
});
const runChecks = (dir, lines) => {
  const out = lines.map((cmd) => ({ cmd, r: spawnSync(cmd, { cwd: dir, encoding: 'utf8', shell: true, timeout: 120000 }) }));
  const bad = out.find((x) => x.r.status !== 0);
  return { status: bad ? 1 : 0, failing: bad ? `${bad.cmd}\n${((bad.r.stdout || '') + (bad.r.stderr || '')).split(/\r?\n/).filter((l) => /FAIL|Error|passed|assert/i.test(l)).slice(0, 30).join('\n')}` : '' };
};
function fixBrief(dir, k, prev, ck, checks) {
  // Numbered findings become bullets: the runner reads every "N. " line of a brief as a step to commit.
  const bugs = (prev.review.split(/\r?\n/).filter((l) => l.trim() && !/^\s*VERDICT:/i.test(l)).map((l) => l.replace(/^(\s*)(\d+)\.\s+/, '$1- ($2) ')).join('\n') || '(no review text)').slice(0, 4000);
  const failing = ck.status === 0 ? '' : `\nA CHECK line fails:\n\`\`\`\n${ck.failing}\n\`\`\`\n`;
  fs.writeFileSync(path.join(dir, 'tasks', `${W.task}-fix${k}.md`), `You are working in a git repo (current directory). The task is tasks/${W.task}.md; do not edit the
files its CHECK lines run. The previous lane ended "${prev.result}" with verdict "${prev.verdict}".
Reviewer findings:
${bugs}
${failing}
1. Fix every real bug above (ignore a finding that contradicts tasks/${W.task}.md). Run the checks, then
   \`git add -A && git commit -m "step 1: fix review findings"\`. Do not ask questions.

Safety rules (hard): never kill processes you did not start; never change permissions; if git commit fails, stop and report the error.
${checks.map((c) => `CHECK: ${c}`).join('\n')}
Constraints: no em dashes. ${W.only}
${routeLines.map((x) => `${x}\n`).join('')}`);
}

// Files the lanes changed outside the workload's scope. tasks/ is the lead's. Every route that copies the acceptance
// file (all but B) may add new test files under checks/: route C's brief invites them, and holding route D or a
// variant to a stricter rule than C would count the same edit against one route only.
function outsideScope(dir, start, visible) {
  const rows = git(dir, 'diff', '--name-status', `${start}..HEAD`).stdout.split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'));
  return rows.filter(([st, f]) => !(f.startsWith('tasks/') || W.scope.some((s) => f === s || (s.endsWith('/') && f.startsWith(s)))
    || (route !== 'B' && st === 'A' && f.startsWith('checks/') && !visible.includes(f)))).map(([, f]) => f);
}
function hidden(dir) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bench', 'hidden', `${workload}.hidden.mjs`), dir, '--json'], { encoding: 'utf8', timeout: 300000 });
  try { return JSON.parse(r.stdout.trim().split(/\r?\n/).pop()); } catch { return { passed: 0, total: null, failed: [], error: (r.stderr || r.stdout || '').slice(0, 300) }; }
}

async function runOne(i, env0) {
  const { dir, brief, start } = prepare(i);
  const key = path.basename(dir);
  const env = meter ? { ...env0, MAAS_BASE_URL: meter.url(key) } : env0;
  const checks = checkLines(brief);
  const t0 = Date.now(); const lanes = [];
  let l = await lane(dir, W.task, env); lanes.push(l); let ck = runChecks(dir, checks);
  for (let k = 1; k <= maxFixes && !(l.result === 'done' && l.verdict === 'ready' && ck.status === 0); k++) {
    fixBrief(dir, k, l, ck, checks); git(dir, 'add', '-f', `tasks/${W.task}-fix${k}.md`); git(dir, 'commit', '-qm', `lead: fix brief ${k}`);
    l = await lane(dir, `${W.task}-fix${k}`, env); lanes.push(l); ck = runChecks(dir, checks);
  }
  const wallMs = Date.now() - t0;
  const visible = W.accept && route !== 'B' ? [W.accept.to] : [];
  const turns = lanes.flatMap((x) => x.profile?.turns || []);
  const { roles, tags } = summarize(turns);
  const fresh = (f) => Object.values(roles).reduce((a, r) => (r[f] == null ? a : (a ?? 0) + r[f]), null);
  const firsts = lanes.map((x) => x.firstCheckPassAt).filter((x) => x != null);
  const row = { at: new Date().toISOString(), label, version, route, variant, workload, e2: e2Line, fake: !!fake, env: extraEnv, run: i, dir,
    wallMs, firstCheckPassMs: firsts.length ? Math.min(...firsts) - t0 : null,
    builderTurns: roles.build?.turns ?? 0, reviewerTurns: roles.review?.turns ?? 0,
    fresh: { input: fresh('input'), output: fresh('output'), reasoning: fresh('reasoning'), cacheWrite: fresh('cacheWrite'), total: turns.length ? Object.values(roles).reduce((a, r) => a + r.fresh, 0) : null },
    freshByRole: Object.fromEntries(Object.entries(roles).map(([k, r]) => [k, r.fresh])),
    cacheRead: fresh('cacheRead'),
    reported: lanes.some((x) => x.reported != null) ? lanes.reduce((a, x) => a + (x.reported || 0), 0) : null,
    fixRounds: lanes.reduce((a, x) => a + (x.fixes || 0), 0) + lanes.length - 1, fixLanes: lanes.length - 1,
    metered: meter ? meter.totals(key) : null,
    outOfScope: outsideScope(dir, start, visible),
    tags: Object.fromEntries(Object.entries(tags).map(([k, r]) => [k, { turns: r.turns, ms: r.ms, fresh: r.fresh, total: r.total }])),
    lead: null, // lead time and tokens: not measured here (the acceptance tests are pre-written); mission control adds them
    lanes: lanes.map(({ review, profile, ...x }) => x),
    checkOk: ck.status === 0, pass: l.result === 'done' && l.verdict === 'ready' && ck.status === 0 };
  row.hidden = hidden(dir);
  fs.appendFileSync(resultsFile, JSON.stringify(row) + '\n');
  console.log(`run ${i}: ${row.pass ? 'PASS' : 'FAIL'} ${mins(wallMs)} lanes ${lanes.map((x) => `${x.task} ${mins(x.ms)} ${x.result}/${x.verdict || '-'}`).join(' -> ')} check ${row.checkOk ? 'ok' : 'FAIL'} hidden ${row.hidden.passed}/${row.hidden.total} fresh ${row.fresh.total ?? '?'}${row.metered ? ` metered ${row.metered.fresh} in ${row.metered.calls} calls` : ''} turns ${row.builderTurns}+${row.reviewerTurns} outside ${row.outOfScope.length}`);
  return row;
}

fs.mkdirSync(base, { recursive: true });
const env = { ...(fake ? fakeEnv() : {}), ...extraEnv };
const meter = argv.includes('--meter') ? await startMeter({ upstream: env.MAAS_BASE_URL || process.env.MAAS_BASE_URL || MAAS_DEFAULT, logFile: (key) => path.join(base, `${key}.meter.jsonl`) }) : null;
console.log(`bench ${label}: route ${route}${variant !== route ? ` (variant ${variant})` : ''}, workload ${workload}, ${runs} parallel run(s) with ca ${version || '(unknown)'}${fake ? ' against the fake server' : ''}${Object.keys(extraEnv).length ? ' env ' + JSON.stringify(extraEnv) : ''}${meter ? ', metering every model call' : ''}`);
const rows = await Promise.all(Array.from({ length: runs }, (_, i) => runOne(i + 1, env)));
await meter?.close();
const ok = rows.filter((r) => r.pass);
console.log(`bench ${label}: ${ok.length}/${rows.length} passed; median ${ok.length ? mins(median(ok.map((r) => r.wallMs))) : 'n/a'} (all runs: ${rows.map((r) => mins(r.wallMs)).join(', ')})`);
process.exit(ok.length === rows.length ? 0 : 1);
