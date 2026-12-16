#!/usr/bin/env node
// tools/bench-report.mjs: summarize bench/results.jsonl per workload and route, and apply the E1 decision rule.
//   node tools/bench-report.mjs [--results <file>] [--label <regex>] [--include-fake] [--json] [--compare <candidate>,<baseline>]
// --compare groups rows by variant (tools/bench.mjs --variant; a row without one counts as its route letter) and
// applies the same rule to <candidate> against <baseline>. Without it the report groups by route: C against B.
// Rows come from tools/bench.mjs. Rows without a route and workload (older bench versions) and --fake dry-run rows
// are skipped unless asked for. Every metric prints as "median [min-max]" over all runs of a group, failed runs
// included: a run that never verified still spent its wall time and tokens.
// Decision rule (docs/lane-performance-plan.md section 5), per workload, then across all workloads:
// route C is adopted over B only if, on medians, C takes at least 25% less wall time AND at least 25% fewer fresh
// worker tokens, its hidden-case pass rate is the same or better, and no C run edits an out-of-scope file that no
// B run edited. Fewer than 3 runs on either side marks the verdict provisional. The rule reads `fresh` (the lane
// profile's turns); the metered rows (tools/bench.mjs --meter: every model call, side calls included) print next to
// it for the reader and do not change the verdict. A run without --meter shows them as unknown.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN_RUNS = 3;
const GAIN = 0.25;

export const median = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const range = (a) => { const s = a.filter((x) => x != null); return s.length ? [Math.min(...s), Math.max(...s)] : null; };

// The metrics, each a getter on one row. null means unknown for that run.
const METRICS = {
  wallMs: (r) => r.wallMs,
  firstCheckPassMs: (r) => r.firstCheckPassMs,
  builderTurns: (r) => r.builderTurns,
  reviewerTurns: (r) => r.reviewerTurns,
  freshTotal: (r) => r.fresh?.total ?? null,
  meteredFresh: (r) => r.metered?.fresh ?? null,
  meteredCalls: (r) => r.metered?.calls ?? null,
  freshInput: (r) => r.fresh?.input ?? null,
  freshOutput: (r) => r.fresh?.output ?? null,
  freshReasoning: (r) => r.fresh?.reasoning ?? null,
  freshCacheWrite: (r) => r.fresh?.cacheWrite ?? null,
  meteredInput: (r) => r.metered?.input ?? null,
  meteredOutput: (r) => r.metered?.output ?? null,
  meteredReasoning: (r) => r.metered?.reasoning ?? null,
  freshBuild: (r) => r.freshByRole?.build ?? null,
  freshReview: (r) => r.freshByRole?.review ?? null,
  reported: (r) => r.reported,
  fixRounds: (r) => r.fixRounds,
  outOfScope: (r) => (r.outOfScope || []).length,
  hiddenPassed: (r) => r.hidden?.passed ?? null,
};
const TAGS = ['orient', 'implement', 'check', 'hand-test', 'commit', 'reply'];

export function summarizeGroup(rows) {
  const stat = (get) => { const v = rows.map(get); return { median: median(v), range: range(v), unknown: v.filter((x) => x == null).length }; };
  const metrics = Object.fromEntries(Object.entries(METRICS).map(([k, get]) => [k, stat(get)]));
  const tags = Object.fromEntries(TAGS.map((t) => [t, { turns: stat((r) => r.tags?.[t]?.turns ?? 0), fresh: stat((r) => r.tags?.[t]?.fresh ?? 0), ms: stat((r) => r.tags?.[t]?.ms ?? 0) }]));
  const cases = rows.reduce((a, r) => a + (r.hidden?.total || 0), 0);
  return {
    runs: rows.length, verified: rows.filter((r) => r.pass).length,
    hiddenRate: cases ? rows.reduce((a, r) => a + (r.hidden?.passed || 0), 0) / cases : null,
    hiddenAllPassed: rows.filter((r) => r.hidden?.total && r.hidden.passed === r.hidden.total).length,
    outOfScopeFiles: [...new Set(rows.flatMap((r) => r.outOfScope || []))].sort(),
    metrics, tags,
  };
}

// The section 5 rule for one workload: the candidate c against the baseline b (route C against B by default).
export function decide(b, c, names = { base: 'route B', cand: 'route C' }) {
  if (!b || !c) return { verdict: 'insufficient', reasons: [`missing ${!b ? names.base : names.cand}`] };
  const reasons = []; const checks = {};
  const cut = (k) => { const x = b.metrics[k].median; const y = c.metrics[k].median; return x == null || y == null || x === 0 ? null : (x - y) / x; };
  checks.wall = cut('wallMs'); checks.fresh = cut('freshTotal');
  const ok = { wall: checks.wall != null && checks.wall >= GAIN, fresh: checks.fresh != null && checks.fresh >= GAIN };
  ok.hidden = b.hiddenRate != null && c.hiddenRate != null && c.hiddenRate >= b.hiddenRate;
  const newScope = c.outOfScopeFiles.filter((f) => !b.outOfScopeFiles.includes(f));
  ok.scope = newScope.length === 0;
  if (!ok.wall) reasons.push(checks.wall == null ? 'wall time unknown' : `wall time ${pct(checks.wall)} less (need ${pct(GAIN)})`);
  if (!ok.fresh) reasons.push(checks.fresh == null ? 'fresh tokens unknown' : `fresh tokens ${pct(checks.fresh)} fewer (need ${pct(GAIN)})`);
  if (!ok.hidden) reasons.push(b.hiddenRate == null || c.hiddenRate == null ? 'hidden pass rate unknown' : `hidden pass rate ${pct(c.hiddenRate)} vs ${pct(b.hiddenRate)}`);
  if (!ok.scope) reasons.push(`new out-of-scope edits: ${newScope.join(', ')}`);
  const unknown = checks.wall == null || checks.fresh == null || b.hiddenRate == null || c.hiddenRate == null;
  const verdict = unknown ? 'insufficient' : Object.values(ok).every(Boolean) ? 'adopt' : 'reject';
  return { verdict, provisional: b.runs < MIN_RUNS || c.runs < MIN_RUNS, wallCut: checks.wall, freshCut: checks.fresh, ok, reasons };
}
const pct = (x) => `${Math.round(x * 100)}%`;

// Group rows per workload, then per route (default) or per variant (compare), and decide per workload and
// overall. `routes` holds the groups either way, keyed by route letter or variant name.
export function report(rows, compare = null) {
  const by = compare ? 'variant' : 'route';
  const cand = compare ? compare.candidate : 'C';
  const base = compare ? compare.baseline : 'B';
  const key = (r) => (compare ? r.variant || r.route : r.route);
  const grouped = {};
  for (const r of rows) ((grouped[r.workload] ||= {})[key(r)] ||= []).push(r);
  const workloads = {};
  for (const [w, sets] of Object.entries(grouped)) {
    const groups = Object.fromEntries(Object.entries(sets).map(([k, list]) => [k, summarizeGroup(list)]));
    workloads[w] = { routes: groups, decision: decide(groups[base], groups[cand], { base: `${by} ${base}`, cand: `${by} ${cand}` }) };
  }
  const ds = Object.values(workloads).map((x) => x.decision);
  const overall = !ds.length ? 'insufficient' : ds.some((d) => d.verdict === 'insufficient') ? 'insufficient' : ds.every((d) => d.verdict === 'adopt') ? 'adopt' : 'reject';
  return { by, candidate: cand, baseline: base, workloads, decision: { verdict: overall, provisional: ds.some((d) => d.provisional), across: Object.keys(workloads).sort() } };
}

const fmt = (k, v) => (v == null ? '?' : /Ms$/.test(k) ? `${(v / 1000).toFixed(0)}s` : /^fresh|^metered(?!Calls)|reported/.test(k) && v >= 1000 ? `${(v / 1000).toFixed(1)}k` : Number.isInteger(v) ? String(v) : v.toFixed(1));
const cell = (k, s) => `${fmt(k, s.median)} [${s.range ? `${fmt(k, s.range[0])}-${fmt(k, s.range[1])}` : '?'}]${s.unknown ? ` (${s.unknown}?)` : ''}`;

function print(rep, skipped) {
  if (skipped.legacy || skipped.fake) console.log(`skipped ${skipped.legacy} row(s) without route/workload and ${skipped.fake} fake dry-run row(s)\n`);
  for (const [w, { routes, decision }] of Object.entries(rep.workloads).sort()) {
    const names = Object.keys(routes).sort();
    console.log(`workload ${w}`);
    const row = (label, f) => console.log(`  ${label.padEnd(20)}${names.map((n) => f(routes[n]).padEnd(26)).join('')}`);
    console.log(`  ${''.padEnd(20)}${names.map((n) => `${rep.by} ${n}`.padEnd(26)).join('')}`);
    row('runs (verified)', (g) => `${g.runs} (${g.verified})`);
    row('hidden pass rate', (g) => (g.hiddenRate == null ? '?' : `${pct(g.hiddenRate)}, ${g.hiddenAllPassed}/${g.runs} all`));
    for (const k of Object.keys(METRICS)) row(k, (g) => cell(k, g.metrics[k]));
    for (const t of TAGS) row(`tag ${t}`, (g) => `${fmt('', g.tags[t].turns.median)} turns, ${fmt('freshT', g.tags[t].fresh.median)} fresh`);
    row('out-of-scope files', (g) => g.outOfScopeFiles.join(',') || '-');
    console.log(`  decision ${rep.candidate} vs ${rep.baseline}: ${decision.verdict}${decision.provisional ? ' (provisional: fewer than 3 runs)' : ''}${decision.reasons.length ? ` (${decision.reasons.join('; ')})` : ''}\n`);
  }
  const d = rep.decision;
  console.log(`${rep.by === 'route' ? 'E1 decision' : `decision ${rep.candidate} vs ${rep.baseline}`} across ${d.across.join(' and ') || 'no workloads'}: ${d.verdict}${d.provisional ? ' (provisional)' : ''}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  const file = opt('--results', path.join(ROOT, 'bench', 'results.jsonl'));
  const labelRe = opt('--label') ? new RegExp(opt('--label')) : null;
  const cmp = opt('--compare') == null ? null : opt('--compare', '').split(',').map((x) => x.trim());
  if (cmp && (cmp.length !== 2 || !cmp[0] || !cmp[1])) { console.error('bench-report: --compare takes <candidate>,<baseline>'); process.exit(2); }
  let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { console.error(`bench-report: cannot read ${file}`); process.exit(2); }
  const all = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const skipped = { legacy: all.filter((r) => !r.route || !r.workload).length, fake: argv.includes('--include-fake') ? 0 : all.filter((r) => r.route && r.workload && r.fake).length };
  const rows = all.filter((r) => r.route && r.workload && (argv.includes('--include-fake') || !r.fake) && (!labelRe || labelRe.test(r.label)));
  const rep = report(rows, cmp && { candidate: cmp[0], baseline: cmp[1] });
  if (argv.includes('--json')) console.log(JSON.stringify({ ...rep, skipped }));
  else print(rep, skipped);
}
