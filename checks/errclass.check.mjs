// The session-error classifier (runner/errclass.mjs) that decides how a lane recovers: a model the
// provider says does not exist is a config error (stop at once), while a session-not-found 404 stays a
// retryable error so resume can handle it. The end-to-end lane replay lives in models.check.mjs.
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

// auth keeps priority over config, and the existing classes are unchanged
is('rejected credentials', api('Authentication failed: 401'), 'auth');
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
