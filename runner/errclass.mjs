// runner/errclass.mjs: the class of a session error, which decides how a lane recovers from it.
//   rate       wait on the rate budget, no retry spent
//   refusal    the provider's content filter refused the input (MaaS 403 ModelArts.81011): one fresh
//              session for that turn, then end with exit 1 naming the content filter (never exit 3)
//   auth       stop at once with exit 3 (the lead runs ca auth)
//   config     the provider rejected the model or configuration: stop at once with exit 1, no retry helps
//   transport  retry with backoff (a network outage waits for the network instead)
//   other      retry
// Pure: the caller passes the last retry status it saw and the clock.

// "model ... does not exist" stays inside one sentence and one JSON string, so a session-not-found 404 or a
// "model" key elsewhere in the error never matches. A bare 404 is not a config error.
const CONFIG = /ModelArts\.81009|\bmodel\b(?:(?!\.\s)[^"\n])*\bdoes not exist/i;

// MaaS answers a content-filter refusal with HTTP 403, so it is checked before auth's bare 403.
const REFUSAL = /ModelArts\.81011|may contain sensitive information/i;

// Per-session retry ledger: the newest model-service retry each session reported, so a bare abort is
// attributed only to the session and turn whose retry came before it. A step reviewer's or a final
// reviewer's 429 never turns a builder abort into rate (and the reverse). Pure.
export function recordRetry(retries, { sid, turn, at, message } = {}) {
  if (!retries || typeof retries !== 'object' || Array.isArray(retries) || !sid) return retries;
  retries[sid] = { turn, at, message: typeof message === 'string' ? message : '' };
  return retries;
}

export function retryFor(retries, sid, turn) {
  if (!retries || typeof retries !== 'object' || Array.isArray(retries) || !sid) return null;
  const r = retries[sid];
  if (!r || r.turn !== turn) return null;
  return r;
}

export function classifyError(err, { lastRetry = null, now = Date.now() } = {}) {
  const m = JSON.stringify(err || {});
  // CodeArts retries a rate limit itself and then aborts the turn: the error is a bare
  // MessageAbortedError, the reason is in the retry events just before it.
  const recentRate = !!(lastRetry && now - lastRetry.at < 120000 && /\b429\b|rate.?limit|too many requests|quota|Queuing/i.test(lastRetry.message || ''));
  if (/Abort/i.test(m) && recentRate) return 'rate';
  if (REFUSAL.test(m)) return 'refusal';
  if (/Authentication failed|MISSING_CREDENTIAL|\b401\b|\b403\b|AK\/SK|invalid.*credential/i.test(m)) return 'auth';
  if (CONFIG.test(m)) return 'config';
  if (/\b429\b|rate.?limit|too many requests|quota|Queuing/i.test(m)) return 'rate';
  if (/timeout|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|socket|\b50[0234]\b|Cannot connect|network/i.test(m)) return 'transport';
  return 'other';
}
