#!/usr/bin/env node
// tools/lane-profile.mjs: where a lane spent its turns, time and tokens, from its events.jsonl.
//   node tools/lane-profile.mjs <lane dir | state.json> [--json] [--calls]
// One row per model turn (a step-finish): role, turn number within the role, wall time, fresh input, output,
// reasoning, cache read, cache write and tool calls. Builder turns get a tag inferred from their tool calls:
//   implement  a write or edit
//   check      runs a brief CHECK command or a check.mjs
//   commit     git commit, or git status/log/diff/add/show (with read-only shell) once code exists
//   hand-test  any other bash or node run with no write since the last check
//   orient     reads only (read/grep/glob/list tools, read-only shell, git state before any write)
//   reply      no tool call (the final answer)
// A run before any check, with writes since the last check, is "implement" (trying the code being written).
// Wall time runs from the previous boundary in the same session (the last step-finish, or the prompt that started
// the turn) to this step-finish, so it includes tool execution and excludes idle time between prompts.
// Token fields a provider does not report are unknown (null, "?"), never zero.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TAGS = ['orient', 'implement', 'check', 'hand-test', 'commit', 'reply'];
const FIELDS = ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite'];
const WRITE_TOOLS = /^(write|edit|multiedit|patch|apply_patch|str_replace\w*|create|notebookedit)$/i;
const READ_TOOLS = /^(read|view|glob|grep|list|ls|codesearch|webfetch|websearch|todoread|todowrite|skill|task)$/i;
const READ_SHELL = /^(ls|dir|cat|type|head|tail|pwd|find|wc|grep|rg|echo|tree|stat|file|which|where|sed\s+-n|Get-Content|Get-ChildItem|Select-String|git\s+(status|log|diff|show|ls-files|rev-parse|branch))\b/i;
const GIT = /^git\s+(status|log|diff|show|add|commit|rev-parse|branch)\b/i;

// Split a shell line into its commands (&&, ||, ;, |) and drop `cd x` hops.
const segments = (cmd) => String(cmd || '').split(/&&|\|\||;|\|/).map((s) => s.trim().replace(/^\(+|\)+$/g, '').trim()).filter((s) => s && !/^cd\s/i.test(s) && !/^(true|:)$/.test(s));

// Classify one tool call as write, read, check, commit, git or run.
export function callKind(call, checks = []) {
  if (WRITE_TOOLS.test(call.tool)) return 'write';
  if (call.tool !== 'bash' && call.tool !== 'shell' && call.tool !== 'powershell') return READ_TOOLS.test(call.tool) ? 'read' : 'run';
  const cmd = String(call.command || '');
  if (checks.some((c) => c && cmd.includes(c)) || /check\.mjs\b/.test(cmd)) return 'check';
  if (/\bgit\s+commit\b/.test(cmd)) return 'commit';
  const segs = segments(cmd);
  // Read-only shell that looks at git state (git status && git diff && ls) is commit work once code exists.
  if (segs.length && segs.every((s) => GIT.test(s) || READ_SHELL.test(s))) return segs.some((s) => GIT.test(s)) ? 'git' : 'read';
  return 'run';
}

// Tag one builder turn from its call kinds and the lane so far (ctx: wroteSinceCheck, wroteEver).
export function tagTurn(kinds, ctx) {
  if (!kinds.length) return 'reply';
  if (kinds.includes('write')) return 'implement';
  if (kinds.includes('check')) return 'check';
  if (kinds.includes('commit') || (ctx.wroteEver && kinds.every((k) => k === 'git' || k === 'read') && kinds.includes('git'))) return 'commit';
  if (kinds.includes('run')) return ctx.wroteSinceCheck ? 'implement' : 'hand-test';
  return 'orient';
}

const roleOf = (agent, title = '') => (agent === 'build' ? 'build' : agent === 'plan' || /\breview\b/i.test(title) ? 'review' : 'other');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Parse events.jsonl text into turns. state (optional) supplies CHECK commands and session roles.
export function profileEvents(text, state = {}) {
  const checks = state.checks || [];
  const sess = new Map(); // sid -> { agent, title, boundary, pending: [partId] }
  const calls = new Map(); // partId -> { tool, command, file }
  const seenSteps = new Set();
  const turns = [];
  const S = (sid) => { if (!sess.has(sid)) sess.set(sid, { agent: null, title: '', boundary: null, pending: [] }); return sess.get(sid); };
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    const p = e.properties || {}; const at = e.t ?? e.at ?? null;
    if (e.type === 'session.created' || e.type === 'session.updated') { if (p.info?.id) S(p.info.id).title = p.info.title || S(p.info.id).title; continue; }
    if (e.type === 'message.updated' && p.info?.sessionID) {
      const s = S(p.info.sessionID);
      if (p.info.agent) s.agent = p.info.agent;
      if (p.info.role === 'user' && !s.userSeen?.has(p.info.id)) { (s.userSeen ||= new Set()).add(p.info.id); s.boundary = at; }
      continue;
    }
    if (e.type !== 'message.part.updated' || !p.part) continue;
    const part = p.part; const s = S(part.sessionID);
    if (part.type === 'tool') {
      if (!calls.has(part.id)) { calls.set(part.id, {}); s.pending.push(part.id); }
      const inp = part.state?.input || {};
      Object.assign(calls.get(part.id), { tool: part.tool, ...(inp.command ? { command: inp.command } : {}), ...(inp.filePath || inp.path ? { file: inp.filePath || inp.path } : {}) });
    } else if (part.type === 'step-finish' && !seenSteps.has(part.id)) {
      seenSteps.add(part.id);
      const t = part.tokens || {};
      const tk = { input: num(t.input), output: num(t.output), reasoning: num(t.reasoning), cacheRead: num(t.cache?.read), cacheWrite: num(t.cache?.write) };
      const role = part.sessionID === state.reviewSession ? 'review' : part.sessionID === state.buildSession ? 'build' : roleOf(s.agent, s.title);
      turns.push({ role, sid: part.sessionID, at, ms: s.boundary == null || at == null ? null : at - s.boundary, tokens: tk, calls: s.pending.map((id) => calls.get(id)) });
      s.pending = []; s.boundary = at;
    }
  }
  // Number turns per role and tag builder turns in order.
  const n = {}; const ctx = { wroteSinceCheck: false, wroteEver: false };
  for (const t of turns) {
    t.turn = n[t.role] = (n[t.role] || 0) + 1;
    t.toolCalls = t.calls.length;
    if (t.role !== 'build') { t.tag = null; continue; }
    const kinds = t.calls.map((c) => callKind(c, checks));
    t.tag = tagTurn(kinds, ctx);
    if (kinds.includes('write')) { ctx.wroteSinceCheck = true; ctx.wroteEver = true; }
    if (kinds.includes('check') && !kinds.includes('write')) ctx.wroteSinceCheck = false;
  }
  return turns;
}

// Sum token fields; a field with no reported value on any turn stays null, partly unknown fields count `unknown`.
function sumTurns(list) {
  const r = { turns: list.length, ms: 0, toolCalls: 0, unknown: {} };
  for (const f of FIELDS) { const known = list.map((t) => t.tokens[f]).filter((v) => v != null); r[f] = known.length ? known.reduce((a, b) => a + b, 0) : null; if (known.length < list.length) r.unknown[f] = list.length - known.length; }
  for (const t of list) { r.ms += t.ms || 0; r.toolCalls += t.toolCalls; }
  r.fresh = ['input', 'output', 'reasoning', 'cacheWrite'].reduce((a, f) => a + (r[f] || 0), 0);
  r.total = r.fresh + (r.cacheRead || 0);
  return r;
}

export function summarize(turns) {
  const roles = {}; const tags = {};
  for (const role of [...new Set(turns.map((t) => t.role))]) roles[role] = sumTurns(turns.filter((t) => t.role === role));
  for (const tag of TAGS) { const l = turns.filter((t) => t.tag === tag); if (l.length) tags[tag] = { ...sumTurns(l), range: l.map((t) => t.turn) }; }
  return { roles, tags };
}

// Profile a lane dir (or the dir holding a state.json).
export function profileLane(target) {
  const isDir = fs.statSync(target).isDirectory();
  let state = {}; try { state = JSON.parse(fs.readFileSync(isDir ? path.join(target, 'state.json') : target, 'utf8')); } catch {}
  // A state.json copied out of its lane (pilot evidence) still finds the events through its own `dir`.
  const dir = [isDir ? target : path.dirname(target), state.dir].find((d) => d && fs.existsSync(path.join(d, 'events.jsonl'))) || (isDir ? target : path.dirname(target));
  const ev = path.join(dir, 'events.jsonl');
  if (!fs.existsSync(ev)) throw new Error(`no events.jsonl in ${dir}`);
  const turns = profileEvents(fs.readFileSync(ev, 'utf8'), state);
  return { dir, lane: state.id || path.basename(dir), result: state.result ?? null, verdict: state.verdict ?? null, turns, ...summarize(turns) };
}

const k = (v) => (v == null ? '?' : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v));
const sec = (ms) => (ms == null ? '?' : `${(ms / 1000).toFixed(1)}s`);
const partial = (r, f) => `${k(r[f])}${r[f] != null && r.unknown[f] ? `(+${r.unknown[f]}?)` : ''}`;
const pad = (s, w) => String(s).padStart(w);

function print(p, showCalls) {
  console.log(`lane ${p.lane}  result ${p.result ?? '-'}  verdict ${p.verdict ?? '-'}`);
  console.log(['role', 'turn', 'tag', 'wall', 'fresh in', 'out', 'reason', 'cache rd', 'cache wr', 'tools'].map((h, i) => (i < 3 ? h.padEnd(i === 2 ? 10 : 7) : pad(h, 9))).join(''));
  for (const t of p.turns) {
    console.log([t.role.padEnd(7), String(t.turn).padEnd(7), (t.tag || '-').padEnd(10), ...[sec(t.ms), k(t.tokens.input), k(t.tokens.output), k(t.tokens.reasoning), k(t.tokens.cacheRead), k(t.tokens.cacheWrite), t.toolCalls].map((v) => pad(v, 9))].join(''));
    if (showCalls) for (const c of t.calls) console.log(`${' '.repeat(24)}${c.tool}${c.command ? `: ${c.command.replace(/\s+/g, ' ').slice(0, 110)}` : c.file ? `: ${c.file}` : ''}`);
  }
  const block = (title, rows) => {
    console.log(`\n${title}`);
    console.log(['', 'turns', 'wall', 'fresh in', 'out', 'reason', 'cache rd', 'cache wr', 'fresh', 'total'].map((h, i) => (i ? pad(h, 10) : h.padEnd(10))).join(''));
    for (const [name, r] of rows) console.log([name.padEnd(10), ...[r.turns, sec(r.ms), partial(r, 'input'), partial(r, 'output'), partial(r, 'reasoning'), partial(r, 'cacheRead'), partial(r, 'cacheWrite'), k(r.fresh), k(r.total)].map((v) => pad(v, 10))].join(''));
  };
  block('per role', Object.entries(p.roles));
  block('builder turns by tag', Object.entries(p.tags).map(([tag, r]) => [tag, r]));
  for (const [tag, r] of Object.entries(p.tags)) console.log(`  ${tag}: turns ${r.range.join(',')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const target = argv.find((a) => !a.startsWith('--'));
  if (!target) { console.error('usage: node tools/lane-profile.mjs <lane dir | state.json> [--json] [--calls]'); process.exit(2); }
  let p; try { p = profileLane(target); } catch (e) { console.error(`lane-profile: ${e.message}`); process.exit(1); }
  if (argv.includes('--json')) { const { turns, ...rest } = p; console.log(JSON.stringify({ ...rest, turns: turns.map(({ calls, ...t }) => (argv.includes('--calls') ? { ...t, calls } : t)) })); }
  else print(p, argv.includes('--calls'));
}
