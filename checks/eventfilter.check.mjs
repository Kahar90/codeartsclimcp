// Contract check for smaller event logs (spec B3) and fresh-token reporting (plan E4). events.jsonl no longer
// stores message.part.updated events whose part type is tool-request-delta (CA_EVENTS_ALL=1 keeps them for
// diagnosis); live processing is unchanged, so the same fake stream with and without the filter ends with
// the same result, token categories, review history and commits. ca summary, ca summary --json, ca status
// --json and ca wait --json (compact too) show fresh input, output, reasoning and cache reads next to the
// total, and a field an old state file lacks shows as unknown (null in JSON), never 0. Old lanes still load
// and their files are not rewritten. Fake CodeArts server only.
import './lib/offline.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run, pool } from './lib/pool.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CA = path.join(ROOT, 'runner', 'ca.mjs');
const FAKE = path.join(ROOT, 'checks', 'lib', 'fake-codearts.cjs');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-eventfilter-')));
const reg = path.join(tmp, 'registry'); fs.mkdirSync(reg);
const settings = path.join(tmp, 'settings.json'); fs.writeFileSync(settings, JSON.stringify({ security: { trustedFolders: [] } }));
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 300) : ''}`);
const base = { ...process.env, CA_REGISTRY: reg, CA_SETTINGS: settings, CA_DASH: '0', CA_NO_PLAN: '1', CODEARTS_EXE: process.execPath, STEP_REVIEW: '0', NO_REVIEW: '0',
  CODEARTS_CLI_AK: 'fake-ak', CODEARTS_CLI_SK: 'fake-sk', STALL_S: '60', THINK_S: '0', LANE_TIMEOUT: '240', FAKE_DELTAS: '3', FAKE_TOKENS: '1' };
delete base.CA_EVENTS_ALL;
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8', windowsHide: true });
const ca = (...args) => spawnSync(process.execPath, [CA, ...args], { env: base, encoding: 'utf8', timeout: 60000 });
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

// ---------- 1. the fresh-token view (runner/tokens.mjs) ----------
const T = await import(pathToFileURL(path.join(ROOT, 'runner', 'tokens.mjs')).href);
check('tokens.mjs exports freshTokens and fmtFreshTokens', typeof T.freshTokens === 'function' && typeof T.fmtFreshTokens === 'function');
if (typeof T.freshTokens === 'function' && typeof T.fmtFreshTokens === 'function') {
  const full = T.freshTokens({ input: 100, output: 20, reasoning: 5, cacheRead: 700, steps: 2 });
  check('freshTokens: every category and the total', JSON.stringify(full) === JSON.stringify({ input: 100, output: 20, reasoning: 5, cacheRead: 700, total: 825 }), JSON.stringify(full));
  const old = T.freshTokens({ input: 100, output: 20 });
  check('freshTokens: a missing field is null (unknown), not 0', old.reasoning === null && old.cacheRead === null && old.input === 100 && old.output === 20, JSON.stringify(old));
  check('freshTokens: the total adds the known fields', old.total === 120, JSON.stringify(old));
  const none = T.freshTokens(undefined);
  check('freshTokens: no token block at all is unknown everywhere', none.input === null && none.output === null && none.reasoning === null && none.cacheRead === null && none.total === null, JSON.stringify(none));
  const txt = T.fmtFreshTokens({ input: 100, output: 20, reasoning: 5, cacheRead: 700 });
  check('fmtFreshTokens: names each category with its number and the total', /input 100\b/.test(txt) && /output 20\b/.test(txt) && /reasoning 5\b/.test(txt) && /cache read 700\b/.test(txt) && /total 825\b/.test(txt), txt);
  const otxt = T.fmtFreshTokens({ input: 100, output: 20 });
  check('fmtFreshTokens: a missing field reads "unknown"', /reasoning unknown/.test(otxt) && /cache read unknown/.test(otxt) && !/reasoning 0\b/.test(otxt), otxt);
}

// ---------- 2. one fake stream, with and without the filter ----------
function mkRepo(name) {
  const repo = path.join(tmp, name); fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
  fs.copyFileSync(FAKE, path.join(repo, 'serve'));
  fs.writeFileSync(path.join(repo, 'fake-script.json'), JSON.stringify(['bash:echo one+commit:1+bash:echo two']));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\nserve\nfake-*.json\n');
  fs.writeFileSync(path.join(repo, 'tasks', 'work.md'), 'Goal: one page.\n1. Write page1.html. Commit.\nCHECK: node -e 0\n');
  g(repo, 'init', '-q'); g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'init');
  return repo;
}
async function lane(name, env = {}) {
  const repo = mkRepo(name);
  const r = await run(process.execPath, [CA, 'lane', repo, 'work'], { cwd: repo, env: { ...base, ...env }, timeout: 200000 });
  const dir = path.join(repo, 'tasks', 'work.lane');
  const st = parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(parse).filter(Boolean);
  return { repo, id: `${name}--work`, code: r.status, st, events };
}
const [A, B] = await pool(2, [() => lane('filtered'), () => lane('full', { CA_EVENTS_ALL: '1' })]);
const isDelta = (e) => e.type === 'message.part.updated' && e.properties?.part?.type === 'tool-request-delta';
const partTypes = (l) => new Set(l.events.filter((e) => e.type === 'message.part.updated').map((e) => e.properties?.part?.type));
check('fixture: CA_EVENTS_ALL=1 keeps the tool-request-delta events', B.events.filter(isDelta).length >= 3, `${B.events.filter(isDelta).length}`);
check('default capture: events.jsonl has no tool-request-delta event', A.events.filter(isDelta).length === 0, `${A.events.filter(isDelta).length}`);
check('default capture: tool, text and step-finish parts and session status are still stored', ['tool', 'text', 'step-finish'].every((t) => partTypes(A).has(t)) && A.events.some((e) => e.type === 'session.status'), JSON.stringify([...partTypes(A)]));
check('both runs end done with a ready verdict', A.code === 0 && B.code === 0 && A.st?.result === 'done' && B.st?.result === 'done' && A.st?.verdict === 'ready' && B.st?.verdict === 'ready', `${A.code} ${A.st?.result} / ${B.code} ${B.st?.result}`);
const cats = (t) => JSON.stringify(['input', 'output', 'reasoning', 'cacheRead', 'steps'].map((k) => t?.[k]));
check('same token categories with and without the filter (lane total)', cats(A.st?.tokens) === cats(B.st?.tokens) && A.st?.tokens?.input > 0, `${cats(A.st?.tokens)} vs ${cats(B.st?.tokens)}`);
check('same token categories per agent', ['build', 'review', 'other'].every((k) => cats(A.st?.tokensBy?.[k]) === cats(B.st?.tokensBy?.[k])), JSON.stringify(A.st?.tokensBy));
check('same review history', JSON.stringify((A.st?.reviewRounds || []).map((r) => r.verdict)) === JSON.stringify((B.st?.reviewRounds || []).map((r) => r.verdict)) && (A.st?.reviewRounds || []).length === 1);
check('same commits', JSON.stringify((A.st?.commitLog || []).map((c) => c.subject)) === JSON.stringify((B.st?.commitLog || []).map((c) => c.subject)));

// ---------- 3. fresh tokens in ca summary, status and wait ----------
const tk = A.st?.tokens || {};
const sum = ca('summary', A.id);
check('ca summary shows fresh input, output, reasoning and cache read next to the total',
  [`input ${tk.input}`, `output ${tk.output}`, `reasoning ${tk.reasoning}`, `cache read ${tk.cacheRead}`].every((s) => sum.stdout.includes(s)) && /total \d+/.test(sum.stdout), sum.stdout.split('\n').find((l) => /token/i.test(l)));
const sj = parse(ca('summary', A.id, '--json').stdout);
check('ca summary --json carries tokensFresh and keeps the total', sj?.tokensFresh?.input === tk.input && sj?.tokensFresh?.reasoning === tk.reasoning && sj?.tokensFresh?.cacheRead === tk.cacheRead && typeof sj?.tokens?.total === 'number', JSON.stringify(sj?.tokensFresh));
const rowOf = (out, id) => { const v = parse(out); const list = Array.isArray(v) ? v : (v?.lanes || v?.rows || [v]); return (list || []).find((x) => x && (x.id === id || x.lane === id)); };
const strow = rowOf(ca('status', '--json').stdout, A.id);
check('ca status --json rows carry tokensFresh', strow?.tokensFresh?.output === tk.output, JSON.stringify(strow?.tokensFresh));
const wf = ca('wait', A.id, '--json', '--timeout', '5');
const wrow = rowOf(wf.stdout.trim().split(/\r?\n/).pop(), A.id);
check('ca wait --json rows carry tokensFresh next to the total', wrow?.tokensFresh?.cacheRead === tk.cacheRead && wrow?.tokens !== undefined, `${wf.status} ${JSON.stringify(wrow).slice(0, 200)}`);
const wc = ca('wait', A.id, '--json', '--compact', '--timeout', '5');
const crow = rowOf(wc.stdout.trim().split(/\r?\n/).pop(), A.id);
check('ca wait --json --compact rows (what ca_wait returns) carry tokensFresh', crow?.tokensFresh?.input === tk.input, `${wc.status} ${JSON.stringify(crow).slice(0, 200)}`);

// ---------- 4. an old lane: missing fields read unknown, its files stay as they were ----------
const oldRepo = path.join(tmp, 'old'); const oldDir = path.join(oldRepo, 'tasks', 'old.lane'); fs.mkdirSync(oldDir, { recursive: true });
fs.writeFileSync(path.join(oldRepo, 'tasks', 'old.md'), '1. a. Commit.\n');
const t0 = Date.now() - 3600e3;
const oldState = { v: 1, id: 'old--old', task: 'old', repo: oldRepo, dir: oldDir, pid: 0, startedAt: t0, finishedAt: t0 + 600e3, phase: 'finished', result: 'done', verdict: 'ready',
  commits: 1, steps: 1, commitLog: [{ hash: 'abc1234', subject: 'step 1: a' }], gates: [], steers: [], interruptions: [], tokens: { input: 1000, output: 200, steps: 3 } };
fs.writeFileSync(path.join(oldDir, 'state.json'), JSON.stringify(oldState));
const oldEvents = `${JSON.stringify({ t: t0, type: 'message.part.updated', properties: { part: { type: 'tool-request-delta' } } })}\n`;
fs.writeFileSync(path.join(oldDir, 'events.jsonl'), oldEvents);
fs.writeFileSync(path.join(reg, 'old--old.json'), JSON.stringify({ id: 'old--old', dir: oldDir, repo: oldRepo, task: 'old' }));
const os1 = ca('summary', 'old--old');
check('old lane: ca summary loads it (exit 0)', os1.status === 0, `${os1.status} ${os1.stderr.slice(0, 200)}`);
check('old lane: ca summary reads unknown for the fields it never recorded, not 0', /reasoning unknown/.test(os1.stdout) && /cache read unknown/.test(os1.stdout) && /input 1000\b/.test(os1.stdout), os1.stdout.slice(0, 400));
const oj = parse(ca('summary', 'old--old', '--json').stdout);
check('old lane: ca summary --json has null for unknown fields and keeps a total', oj?.tokensFresh?.reasoning === null && oj?.tokensFresh?.cacheRead === null && oj?.tokensFresh?.input === 1000 && typeof oj?.tokens?.total === 'number', JSON.stringify(oj?.tokensFresh));
const orow = rowOf(ca('status', '--json', '--all').stdout, 'old--old');
check('old lane: ca status --json --all lists it with tokensFresh', orow?.tokensFresh?.reasoning === null, JSON.stringify(orow?.tokensFresh));
check('old lane: its state.json and events.jsonl are not rewritten', fs.readFileSync(path.join(oldDir, 'events.jsonl'), 'utf8') === oldEvents && JSON.stringify(parse(fs.readFileSync(path.join(oldDir, 'state.json'), 'utf8'))) === JSON.stringify(oldState));

for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fails ? 1 : 0);
