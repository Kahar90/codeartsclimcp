// runner/modelcheck.mjs: compare the configured maas/ models with the MaaS key's live /models list.
// `ca doctor` shows one row per model and `ca lane` refuses to start when a model is missing. Only a
// list that was fetched and lacks the model counts as missing: an unreachable endpoint is unknown.
import fs from 'node:fs';
import path from 'node:path';
import { CFG, MAAS_MODELS, MAAS_URL, userEnv } from './common.mjs';

// The model ID MaaS receives for a maas/ reference (an alias such as -fast sends its `id`), else null.
export function maasApiId(ref) {
  const m = String(ref || '').trim().match(/^maas\/(.+)$/);
  return m ? (MAAS_MODELS[m[1]]?.id || m[1]) : null;
}

// { ok: true, ids } when HTTP 200 returned a model list; { ok: false, reason } otherwise. Never logs the key.
export async function fetchMaasModels({ key = userEnv('MAAS_API_KEY'), base = MAAS_URL, timeoutMs = 8000 } = {}) {
  if (!key) return { ok: false, reason: 'no MAAS_API_KEY' };
  try {
    const r = await fetch(`${String(base).replace(/\/+$/, '')}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (r.status !== 200) return { ok: false, reason: `HTTP ${r.status}` };
    const j = await r.json();
    if (!Array.isArray(j?.data)) return { ok: false, reason: 'no model list in the reply' };
    return { ok: true, ids: j.data.map((m) => String(m?.id || '')).filter(Boolean) };
  } catch (e) {
    return { ok: false, reason: e?.name === 'TimeoutError' ? 'timed out' : String(e?.cause?.code || e?.code || e?.message || 'network error') };
  }
}

// The listed ID nearest to `id`: one that extends it (a dated rename), else the longest shared prefix.
export function closestId(id, ids) {
  const ext = ids.filter((x) => x.startsWith(id)).sort();
  if (ext.length) return ext[ext.length - 1];
  const shared = (x) => { let i = 0; while (i < x.length && i < id.length && x[i] === id[i]) i++; return i; };
  return [...ids].sort((a, b) => shared(b) - shared(a))[0] || '';
}

// One entry per maas/ model: { role, ref, id, listed, closest }. Non-maas references are skipped.
export function compareModels(models, ids) {
  return models.filter((m) => maasApiId(m.ref)).map((m) => {
    const id = maasApiId(m.ref);
    const listed = ids.includes(id);
    return { ...m, id, listed, closest: listed ? id : closestId(id, ids) };
  });
}

// Which reviews a lane runs, so a model is checked only when the lane calls it. NO_REVIEW=1 runs none. Step
// reviews are off by default since 0.13.0: a brief line `STEP_REVIEW: on` (or `off`) wins, then env
// STEP_REVIEW=1. runner/lane.mjs decides with this at lane start and `ca doctor` for its model rows.
export function reviewRoles(brief = '', env = process.env) {
  const review = env.NO_REVIEW !== '1';
  const line = (String(brief).match(/^\s*STEP_REVIEW:\s*([\w-]+)/m) || [])[1];
  return { review, stepReview: review && (line ? /^on$/i.test(line) : env.STEP_REVIEW === '1') };
}

// The lane's own models, each with the env var that sets it; a review model only when that review runs.
export const configModels = (env = process.env) => {
  const on = reviewRoles('', env);
  return [
    { role: 'build', ref: CFG.build, env: 'BUILD_MODEL' }, on.review && { role: 'review', ref: CFG.review, env: 'REVIEW_MODEL' },
    on.stepReview && { role: 'step review', ref: CFG.stepReview, env: 'STEP_REVIEW_MODEL' }, { role: 'think fallback', ref: CFG.thinkFallback, env: 'THINK_FALLBACK_MODEL' },
  ].filter((m) => m && m.ref && m.ref !== 'none');
};

// Model lines in the repo's briefs (tasks/*.md), read the way runner/lane.mjs reads them.
const BRIEF_LINES = [['build', 'MODEL'], ['think fallback', 'FALLBACK_MODEL'], ['review', 'REVIEW_MODEL'], ['step review', 'STEP_REVIEW_MODEL']];
export function briefModels(repo, env = process.env) {
  const dir = path.join(repo, 'tasks');
  let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort(); } catch { return []; }
  const out = [];
  for (const f of files) {
    let text = ''; try { text = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
    const on = reviewRoles(text, env);
    for (const [role, line] of BRIEF_LINES) {
      if ((role === 'review' && !on.review) || (role === 'step review' && !on.stepReview)) continue;
      const ref = (text.match(new RegExp(`^\\s*${line}:\\s*([\\w.-]+\\/[\\w.-]+)`, 'm')) || [])[1];
      if (ref) out.push({ role, ref, brief: `tasks/${f}`, line });
    }
  }
  return out;
}

export const missingMessage = (m) => `${m.role} model ${m.ref} is not in your MaaS key's /models list${m.closest ? ` (closest available: maas/${m.closest})` : ''}`;

// For `ca lane`: the refusal message when a model is missing from a fetched list, a warning when the list
// could not be fetched, or neither. `models` is [{ role, ref }].
export async function laneModelIssue(models, opts = {}) {
  const maas = models.filter((m) => maasApiId(m.ref));
  if (!maas.length || !(opts.key ?? userEnv('MAAS_API_KEY'))) return {};
  const list = await fetchMaasModels({ timeoutMs: 5000, ...opts });
  if (!list.ok) return { warn: `could not check the MaaS model list (${list.reason}); starting anyway` };
  const byRef = new Map();
  for (const m of compareModels(maas, list.ids).filter((x) => !x.listed)) byRef.set(m.ref, { ...m, role: byRef.has(m.ref) ? `${byRef.get(m.ref).role}, ${m.role}` : m.role });
  return byRef.size ? { refuse: `${[...byRef.values()].map(missingMessage).join('; ')}. Fix the model (env var or brief line) and run ca doctor.` } : {};
}
