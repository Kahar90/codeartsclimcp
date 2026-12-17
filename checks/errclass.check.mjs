// The session-error classifier (runner/errclass.mjs) that decides how a lane recovers: a model the
// provider says does not exist is a config error (stop at once), while a session-not-found 404 stays a
// retryable error so resume can handle it, and a content-filter 403 is a refusal, not auth. The end-to-end
// lane replays live in models.check.mjs (config) and reviewverdict.check.mjs (refusal).
import './lib/offline.mjs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { classifyError } = await import(pathToFileURL(path.join(ROOT, 'runner', 'errclass.mjs')).href);
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 240) : ''}`);
const api = (message, extra = {}) => ({ name: 'APIError', data: { message, ...extra } });
const is = (name, err, want, ctx) => { const got = classifyError(err, ctx); check(`${name} -> ${want}`, got === want, got); };

// config: the explicit MaaS text, the ModelArts error code, and "model ... does not exist"
is('MaaS unknown model text', api('The model specified by the model parameter in the request does not exist. See the MaaS API Reference and specify a valid model name.', { statusCode: 404 }), 'config');
is('ModelArts.81009 code', api('{"error_code":"ModelArts.81009","error_msg":"model not found"}'), 'config');
is('model <id> does not exist', api('model deepseek-v4.1-flash does not exist'), 'config');

// not config: a missing session (also a 404), a bare 404, and "does not exist" about something else
is('session-not-found 404', { name: 'NotFoundError', data: { message: 'Session not found: ses_abc123', statusCode: 404 } }, 'other');
is('session does not exist (404)', api('Session ses_abc123 does not exist', { statusCode: 404 }), 'other');
is('"model" and "does not exist" in different sentences', api('The model v4.1 answered. Session ses_1 does not exist.'), 'other');
is('bare HTTP 404', api('Request failed with status code 404'), 'other');
is('a "model" field next to another missing thing', { name: 'APIError', data: { model: 'maas/glm-5.3', message: 'Resource does not exist' } }, 'other');

// refusal: the MaaS content filter answers with HTTP 403 ModelArts.81011. This is the session error the
// bench run v2-S-v2n-3 recorded (events.jsonl), which 0.14.0 classified as auth (exit 3, "run ca auth").
const recorded = { name: 'APIError', data: { message: 'Input text may contain sensitive information. Modify the request and try again.', statusCode: 403, isRetryable: false,
  responseHeaders: { connection: 'keep-alive', 'content-length': '330', 'content-type': 'application/json', server: 'CW', 'x-session-id': 'ses_d7e9981d8ffe4MRXPJxP3KYH6I' },
  responseBody: '{"error":{"code":"ModelArts.81011","message":"Input text may contain sensitive information. Modify the request and try again.","param":null,"type":"Forbidden"},"error_code":"ModelArts.81011","error_msg":"Input text may contain sensitive information. Modify the request and try again.","span_id":"30d6296ce2fc23006df0b3cb4e505823"}',
  metadata: { url: 'http://127.0.0.1:56586/m/v2-S-v2n-3-1-202612170027/chat/completions' } } };
is('recorded 4i event (403 ModelArts.81011)', recorded, 'refusal');
is('ModelArts.81011 code alone, with 403', api('{"error_code":"ModelArts.81011","error_msg":"Forbidden"}', { statusCode: 403 }), 'refusal');
is('"may contain sensitive information" text alone', api('Input text may contain sensitive information.'), 'refusal');

// auth keeps priority over config, and the existing classes are unchanged
is('rejected credentials', api('Authentication failed: 401'), 'auth');
is('plain 403 credential error', api('Forbidden: invalid credentials', { statusCode: 403, responseBody: '{"error_code":"ModelArts.4104","error_msg":"Forbidden"}' }), 'auth');
is('bare HTTP 403', api('Request failed with status code 403'), 'auth');
is('fetch failed', { name: 'UnknownError', data: { message: 'TypeError: fetch failed' } }, 'transport');

// rate: CodeArts retries a 429 itself, then aborts the turn; the abort is a rate limit only when a retry
// that names a standalone 429 came less than 120 s before it
const abort = { name: 'MessageAbortedError', data: { message: 'Aborted' } };
const T = 1_000_000;
is('direct 429', api('HTTP 429'), 'rate');
is('abort after a recent "429" retry', abort, 'rate', { lastRetry: { at: T - 119_999, message: 'HTTP 429' }, now: T });
is('abort after a 429 retry 120 s old', abort, 'other', { lastRetry: { at: T - 120_000, message: 'HTTP 429' }, now: T });
is('abort after a retry naming ID 14290', abort, 'other', { lastRetry: { at: T - 1000, message: 'request 14290 failed' }, now: T });

console.log(results.join('\n'));
const fails = results.filter((x) => x.startsWith('FAIL')).length;
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
