// tools/meter.mjs: count every model call a lane's CodeArts server makes, for tools/bench.mjs --meter.
// A local logging proxy sits in front of the MaaS endpoint. Each bench run gets its own base URL,
// http://127.0.0.1:<port>/m/<key>, passed to its lanes as MAAS_BASE_URL (both runner versions read it), so
// one proxy attributes calls per run. Every request is forwarded unchanged to the upstream base URL; the
// usage block of each chat completion (streamed or not) is read on the way back. The lane profile's `fresh`
// counts only the turns a lane's events report; this counts title, memory and any other call as well, the
// same way for every runner version.
// Fields per run: calls (chat completion requests), errors (non-2xx or no usage block), input (prompt tokens
// minus cached), output, reasoning, cacheRead (cached prompt tokens) and fresh = input + output + reasoning,
// the profile's definition with cache writes at 0 (MaaS reports none). Output follows CodeArts' own
// accounting, measured against lane events: completion tokens minus reasoning tokens.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

export const MAAS_DEFAULT = 'https://api-ap-southeast-1.modelarts-maas.com/openai/v1';
const FIELDS = ['calls', 'errors', 'input', 'output', 'reasoning', 'cacheRead', 'fresh'];
const empty = () => Object.fromEntries(FIELDS.map((f) => [f, 0]));

// Token fields from one OpenAI-style usage block; null when the block is missing.
export function usageFields(u) {
  if (!u || typeof u !== 'object') return null;
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const cacheRead = n(u.prompt_tokens_details?.cached_tokens);
  const reasoning = n(u.completion_tokens_details?.reasoning_tokens);
  const input = Math.max(0, n(u.prompt_tokens) - cacheRead);
  const output = Math.max(0, n(u.completion_tokens) - reasoning);
  return { input, output, reasoning, cacheRead, fresh: input + output + reasoning };
}

// The last usage block in a response body: an SSE stream (data: lines) or one JSON object.
export function lastUsage(text) {
  let usage = null;
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^data:\s*(\{.*\})\s*$/);
    if (!m) continue;
    try { const j = JSON.parse(m[1]); if (j.usage) usage = j.usage; } catch {}
  }
  if (usage) return usage;
  try { return JSON.parse(text)?.usage || null; } catch { return null; }
}

// Start the proxy. upstream: the real base URL. logFile(key): where each call of that key is logged (JSONL),
// or null for no log. Returns { url(key), totals(key), close() }.
export async function startMeter({ upstream = MAAS_DEFAULT, logFile = () => null } = {}) {
  const up = new URL(upstream.replace(/\/+$/, ''));
  const client = up.protocol === 'https:' ? https : http;
  const totals = new Map();
  const add = (key, rec) => {
    const t = totals.get(key) || empty();
    t.calls++;
    const f = usageFields(rec.usage);
    if (!f || rec.status < 200 || rec.status >= 300) t.errors++;
    if (f) for (const k of ['input', 'output', 'reasoning', 'cacheRead', 'fresh']) t[k] += f[k];
    totals.set(key, t);
    const file = logFile(key);
    if (file) fs.appendFileSync(file, JSON.stringify(rec) + '\n');
  };
  const server = http.createServer((req, res) => {
    const m = req.url.match(/^\/m\/([\w.-]+)(\/.*)$/);
    if (!m) { res.writeHead(404); res.end('meter: unknown path'); return; }
    const [, key, rest] = m;
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const counted = req.method === 'POST' && /\/chat\/completions$/.test(rest.split('?')[0]);
      let model = null; if (counted) { try { model = JSON.parse(body).model || null; } catch {} }
      const headers = { ...req.headers, host: up.host, 'content-length': body.length };
      delete headers['accept-encoding']; // an uncompressed answer, so the usage block can be read
      const t0 = Date.now();
      const out = client.request({ protocol: up.protocol, host: up.hostname, port: up.port || undefined, path: up.pathname + rest, method: req.method, headers }, (ur) => {
        res.writeHead(ur.statusCode, ur.headers);
        const kept = [];
        ur.on('data', (c) => { res.write(c); if (counted) kept.push(c); });
        ur.on('end', () => {
          res.end();
          if (counted) add(key, { t: t0, ms: Date.now() - t0, status: ur.statusCode, model, usage: lastUsage(Buffer.concat(kept).toString('utf8')) });
        });
        ur.on('error', () => { res.end(); if (counted) add(key, { t: t0, ms: Date.now() - t0, status: 0, model, usage: null }); });
      });
      out.on('error', (e) => {
        if (!res.headersSent) res.writeHead(502);
        res.end(`meter: upstream error ${e.code || e.message}`);
        if (counted) add(key, { t: t0, ms: Date.now() - t0, status: 0, model, usage: null });
      });
      out.end(body);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    url: (key) => `http://127.0.0.1:${port}/m/${key}`,
    totals: (key) => ({ ...(totals.get(key) || empty()) }),
    close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }),
  };
}
