// Decide whether an optional early step review should wait for a foreground builder on the same model,
// so optional reviews do not compete with builders for shared TPM quota. Pure: callers pass fresh state.
// Only alive, unfinished, non-queued peers in build/fix on the same model reserve quota; selfId never blocks itself.

// Peers currently reserving `model`, exposed so a deferred review can publish a bounded reason.
const quotaModel = (model) => model === 'maas/deepseek-v4.1-flash-fast' ? 'maas/deepseek-v4.1-flash' : model;
export function stepReviewBlockers({ model, selfId, lanes } = {}) {
  const wanted = String(model || '');
  if (!wanted || !Array.isArray(lanes)) return [];
  return lanes.filter((l) => {
    if (!l || typeof l !== 'object') return false;
    if (l.alive !== true) return false;                 // dead peer: no slot to reserve
    if (l.id === selfId) return false;                  // this lane's own builder never blocks itself
    const s = l.s;
    if (!s || typeof s !== 'object') return false;      // unreadable/missing state: never assume it reserves
    if (s.result) return false;                         // finished peer: its builders are gone
    if (/^queued/i.test(String(s.activity || ''))) return false; // queued: it holds no builder slot yet
    if (s.phase !== 'build' && s.phase !== 'fix') return false;  // review-only/other phase: no build quota
    return !!(s.models && s.models.build) && quotaModel(s.models.build) === quotaModel(wanted);
  }).map((l) => ({ id: l.id, model: wanted, phase: l.s.phase }));
}

// Conservative: missing liveness or state reads as "do not reserve".
export function shouldDeferStepReview({ model, selfId, lanes } = {}) {
  return stepReviewBlockers({ model, selfId, lanes }).length > 0;
}
