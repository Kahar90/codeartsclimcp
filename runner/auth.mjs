#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CRED_FILE = process.env.CA_CREDENTIALS || path.join(os.homedir(), '.config', 'codearts-lanes', 'credentials.json');
export const KEYS = ['CODEARTS_CLI_AK', 'CODEARTS_CLI_SK', 'MAAS_API_KEY'];
const REQUIRED = ['CODEARTS_CLI_AK', 'CODEARTS_CLI_SK'];
const PORTAL = 'https://codearts.ap-southeast-1.huaweicloud.com/portal/settings/cli-auth';
const VAULT_PS = [
  "$ErrorActionPreference = 'Stop'",
  '$encrypt = $env:CA_VAULT_MODE -eq "protect"',
  '$names = ConvertFrom-Json $env:CA_VAULT_NAMES',
  '$o = [ordered]@{}',
  'for ($i = 0; $i -lt @($names).Count; $i++) {',
  '  $val = [Environment]::GetEnvironmentVariable("CA_VAULT_$i")',
  '  if ($encrypt) {',
  '    $o[[string]$i] = ConvertFrom-SecureString (ConvertTo-SecureString $val -AsPlainText -Force)',
  '  } else {',
  '    $sec = ConvertTo-SecureString $val',
  '    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)',
  '    $o[[string]$i] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)',
  '    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)',
  '  }',
  '}',
  'ConvertTo-Json $o -Compress',
].join('\n');
const psRun = (command, opts = {}) => spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', command],
  { encoding: 'utf8', windowsHide: true, ...opts });
function psEnv(extra) {
  const env = { ...process.env, ...extra };
  for (const k of Object.keys(env)) if (/^psmodulepath$/i.test(k)) delete env[k];
  return env;
}
let lastVaultError = '';
function psResult(names, r) {
  const fail = (why) => { lastVaultError = String(why || 'unknown error').replace(/\s+/g, ' ').trim().slice(0, 200); return null; };
  if (!r) return fail('PowerShell is only used on Windows');
  if (r.error) return fail(r.error.message);
  if (r.status !== 0) {
    const line = String(r.stderr || '').split(/\r?\n/).find((l) => l.trim());
    return fail(line || `PowerShell exited ${r.status}`);
  }
  let j;
  try { j = JSON.parse(r.stdout); } catch { return fail(`unexpected PowerShell output: ${String(r.stdout || '').slice(0, 80)}`); }
  const out = {};
  for (let i = 0; i < names.length; i++) {
    if (typeof j[String(i)] !== 'string') return fail(`PowerShell returned no value for key ${i + 1} of ${names.length}`);
    out[names[i]] = j[String(i)];
  }
  return out;
}
function vault(mode, map) {
  const names = Object.keys(map);
  const env = psEnv({ CA_VAULT_NAMES: JSON.stringify(names), CA_VAULT_MODE: mode });
  names.forEach((n, i) => { env[`CA_VAULT_${i}`] = map[n]; });
  const r = process.platform === 'win32' && psRun(VAULT_PS, { env });
  return psResult(names, r);
}
const protect = (map) => vault('protect', map);
const unprotect = (map) => vault('decrypt', map);
let cacheKey = '', cacheCreds = {}, problem = '';
export function credsProblem() { return problem; }
function cacheStore(key, creds, why) { cacheKey = key; cacheCreds = creds; problem = why; return creds; }
function writeCredsFile(body, creds) {
  fs.mkdirSync(path.dirname(CRED_FILE), { recursive: true });
  fs.writeFileSync(CRED_FILE, body + '\n', { mode: 0o600 });
  try { fs.chmodSync(CRED_FILE, 0o600); } catch {}
  try { const st = fs.statSync(CRED_FILE); cacheStore(`${st.mtimeMs}:${st.size}`, creds, ''); } catch { cacheStore('', {}, ''); }
}
const isV2 = (v) => v && typeof v === 'object' && !Array.isArray(v) && v.v === 2 && v.protection === 'dpapi' && v.keys && typeof v.keys === 'object';
export function readCreds() {
  let st;
  try { st = fs.statSync(CRED_FILE); } catch { return cacheStore('', {}, ''); }
  const key = `${st.mtimeMs}:${st.size}`;
  if (key === cacheKey) return cacheCreds;
  let v;
  try { v = JSON.parse(fs.readFileSync(CRED_FILE, 'utf8').replace(/^﻿/, '')); } catch { return cacheStore(key, {}, 'the file is not valid JSON'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return cacheStore(key, {}, 'the file is not a key file');
  if (isV2(v)) {
    const dec = unprotect(v.keys);
    return dec ? cacheStore(key, dec, '') : cacheStore(key, {}, 'the file could not be decrypted (another user or machine, or a damaged blob)');
  }
  cacheStore(key, v, '');
  if (process.platform === 'win32' && !lastVaultError) {
    try { const enc = protect(v); if (enc) writeCredsFile(JSON.stringify({ v: 2, protection: 'dpapi', keys: enc }, null, 2), v); } catch {}
  }
  return v;
}
export function readCredsAt(file) {
  let v;
  try { v = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  return isV2(v) ? unprotect(v.keys) || {} : v;
}
export let saveWarning = '';
function saveCreds(values) {
  saveWarning = '';
  const cur = readCreds(), saved = [];
  for (const k of KEYS) {
    const v = typeof values[k] === 'string' ? values[k].trim() : '';
    if (v) { cur[k] = v; saved.push(k); }
  }
  let enc = process.platform === 'win32' ? protect(cur) : null;
  if (enc && Object.keys(cur).some((k) => typeof enc[k] !== 'string' || !enc[k])) enc = null;
  if (process.platform === 'win32' && !enc) {
    saveWarning = 'Windows DPAPI is not available here'
      + ` (${lastVaultError || 'no reason given'}); the keys were saved unencrypted in a file only your user can read`;
  }
  writeCredsFile(enc ? JSON.stringify({ v: 2, protection: 'dpapi', keys: enc }, null, 2) : JSON.stringify(cur, null, 2), cur);
  return saved;
}
const MAAS_BASE = () => (process.env.MAAS_BASE_URL || 'https://api-ap-southeast-1.modelarts-maas.com/openai/v1').replace(/\/+$/, '');
async function verifyMaas(key) {
  try {
    const r = await fetch(`${MAAS_BASE()}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
    if (r.status === 200) return { ok: true };
    if (r.status === 401 || r.status === 403) return { ok: false, status: r.status };
    return { ok: true, warn: `HTTP ${r.status}` };
  } catch (e) {
    return { ok: true, warn: String(e && e.name === 'TimeoutError' ? 'timed out' : (e && (e.code || e.message)) || 'network error') };
  }
}
async function checkMaas(v) {
  if (typeof v.MAAS_API_KEY !== 'string' || !v.MAAS_API_KEY.trim()) return {};
  const vr = await verifyMaas(v.MAAS_API_KEY.trim());
  if (!vr.ok) { delete v.MAAS_API_KEY; return { rejected: `MaaS API key rejected by ModelArts MaaS (HTTP ${vr.status})` }; }
  return vr.warn ? { warn: `could not verify the MaaS API key (${vr.warn}); saved anyway` } : { verified: true };
}
function isSet(k) {
  if (process.env.CA_CREDENTIALS_ONLY === '1') return !!readCreds()[k];
  if (process.env[k] || readCreds()[k]) return true;
  if (process.platform !== 'win32') return false;
  const r = psRun(`[bool][Environment]::GetEnvironmentVariable('${k}','User')`);
  return /true/i.test(r.stdout || '');
}
const status = () => Object.fromEntries(KEYS.map((k) => [k, isSet(k)]));
const ready = (s) => REQUIRED.every((k) => s[k]);
function openBrowser(url) {
  try {
    const cmd = process.platform === 'win32' ? 'cmd.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '""', url] : [url];
    spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return true;
  } catch { return false; }
}
const field = (name, label, small, req) => `<label>${label}${small ? ` <small>${small}</small>` : ''}</label>`
  + `<input name="${name}" type="password" autocomplete="off"${req ? ' required' : ''}>`;
const PAGE = (have) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CodeArts lanes keys</title><style>
:root{--bg:#f6f7f9;--card:#fff;--fg:#1d2330;--muted:#5d6678;--line:#dfe3ea;--accent:#c7000b;--ok:#1a7f37}.done{color:var(--ok);font-weight:600}
@media (prefers-color-scheme:dark){:root{--bg:#14171c;--card:#1d2128;--fg:#e8ebf0;--muted:#9aa3b2;--line:#2e3440;--accent:#ff4d57;--ok:#4ac26b}}
.err{color:var(--accent)}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;
display:grid;place-items:center;min-height:100vh;padding:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px;max-width:460px;width:100%}
h1{font-size:20px;margin:0 0 4px}p{color:var(--muted);margin:0 0 18px}label{display:block;font-weight:600;margin:14px 0 6px}
small{color:var(--muted);font-weight:400}input{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:8px;
background:transparent;color:inherit;font:inherit}input:focus{outline:2px solid var(--accent);border-color:transparent}a{color:var(--accent)}
button{margin-top:22px;width:100%;padding:11px;border:0;border-radius:8px;background:var(--accent);color:#fff;font:600 15px system-ui;cursor:pointer}
</style></head><body><main class="card" id="c">
<h1>Connect CodeArts lanes</h1>
<p>Your coding agent is setting up CodeArts lanes and needs your Huawei Cloud keys. They are saved on this computer only and never shown to the agent.</p>
<form id="f">
${field('CODEARTS_CLI_AK', 'Access key (AK)', have.CODEARTS_CLI_AK ? 'already set, leave blank to keep' : '', !have.CODEARTS_CLI_AK)}
${field('CODEARTS_CLI_SK', 'Secret key (SK)', have.CODEARTS_CLI_SK ? 'already set, leave blank to keep' : '', !have.CODEARTS_CLI_SK)}
<p style="margin:8px 0 0"><small>Create them at <a href="${PORTAL}" target="_blank" rel="noopener">CodeArts CLI auth settings</a>.</small></p>
${field('MAAS_API_KEY', 'MaaS API key', `optional, enables the faster builder models${have.MAAS_API_KEY ? '; already set' : ''}`)}
<p style="margin:8px 0 0"><small>Create one in the ModelArts Studio (MaaS) console under API Key Management (Singapore region).
<a href="https://support.huaweicloud.com/intl/en-us/usermanual-maas-modelarts/maas-modelarts-0073.html"
target="_blank" rel="noopener">Open the guide</a>.</small></p>
<button>Save keys</button><p id="m" style="margin:12px 0 0"></p></form></main>
<script>
document.getElementById('f').onsubmit=async(e)=>{e.preventDefault();const m=document.getElementById('m');m.className='';m.textContent='';
const body=Object.fromEntries(new FormData(e.target));
try{const r=await fetch(location.pathname+'/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const j=await r.json().catch(()=>({}));
if(!r.ok||j.ok===false)throw new Error(j.error||'save failed');
if(j.warning){m.textContent=j.warning;return;}
document.getElementById('c').innerHTML='<h1 class="done">Keys saved</h1>'
+'<p>You can close this tab and go back to your coding agent. It continues on its own.</p>';}
catch(err){m.className='err';m.textContent='Could not save: '+err.message;}};
</script></body></html>`;
function serve(portFile) {
  const token = process.env.CA_AUTH_TOKEN;
  if (!token) process.exit(2);
  const base = `/t/${token}`;
  const hdr = (type) => ({ 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
  const srv = http.createServer((req, res) => {
    const send = (code, body, type = 'text/plain') => { res.writeHead(code, hdr(type)); res.end(body); };
    const json = (code, obj) => send(code, JSON.stringify(obj), 'application/json');
    if (req.method === 'GET' && req.url === base) return send(200, PAGE(status()), 'text/html');
    if (req.method !== 'POST' || req.url !== `${base}/save`) return send(404, 'not found');
    let raw = '';
    req.on('data', (d) => { raw += d; if (raw.length > 20000) req.destroy(); });
    req.on('end', async () => {
      let v;
      try { v = JSON.parse(raw); } catch { return json(400, { ok: false, error: 'bad request' }); }
      const merged = { ...status() };
      for (const k of REQUIRED) if (typeof v[k] === 'string' && v[k].trim()) merged[k] = true;
      if (!ready(merged)) return json(400, { ok: false, error: 'AK and SK are both required' });
      const m = await checkMaas(v);
      try { saveCreds(v); } catch (e) { return json(200, { ok: false, error: e.message }); }
      if (m.rejected) return json(200, { ok: false, error: m.rejected });
      json(200, { ok: true, warning: [m.warn, saveWarning].filter(Boolean).join('; ') });
      setTimeout(() => process.exit(0), 300);
    });
  });
  srv.listen(0, '127.0.0.1', () => fs.writeFileSync(portFile, String(srv.address().port)));
  setTimeout(() => process.exit(0), 15 * 60e3).unref();
}
export default async function auth(args) {
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const asJson = flags.has('--json');
  const out = (obj, line) => console.log(asJson ? JSON.stringify(obj) : line);
  const quit = (obj, line, code = 1) => { out(obj, line); process.exitCode = code; };
  if (flags.has('--serve')) return serve(args[args.indexOf('--serve') + 1]);
  if (flags.has('--status')) {
    const s = status(), p = credsProblem();
    const note = p ? `the keys file could not be read (${p}); run ca auth --force to enter the keys again` : '';
    const lines = KEYS.map((k) => `${k}: ${s[k] ? 'set' : 'not set'}`);
    lines.push(...(note ? [note] : []), ready(s) ? 'auth: ready' : 'auth: missing keys, run: ca auth');
    return out({ ready: ready(s), keys: s, file: CRED_FILE, problem: note || undefined }, lines.join('\n'));
  }
  if (flags.has('--stdin')) {
    const text = fs.readFileSync(0, 'utf8');
    let v = {};
    try { v = JSON.parse(text); } catch {
      for (const ln of text.split(/\r?\n/)) { const m = ln.match(/^\s*(?:export\s+)?([A-Z_]+)\s*=\s*["']?(.*?)["']?\s*$/); if (m) v[m[1]] = m[2]; }
    }
    const { rejected, warn, verified } = await checkMaas(v);
    const msgs = rejected ? [`${rejected}; not saved`] : warn ? [warn] : verified ? ['MAAS_API_KEY verified'] : [];
    let saved;
    try { saved = saveCreds(v); } catch (e) { return quit({ saved: [], ready: false, error: e.message }, `auth: ${e.message}`); }
    const s = status();
    const lines = [`saved: ${saved.join(', ') || 'nothing'}`, ...msgs, ...(saveWarning ? [`warning: ${saveWarning}`] : [])];
    lines.push(ready(s) ? 'auth: ready' : 'auth: AK and SK still missing');
    out({ saved, ready: ready(s), maasRejected: !!rejected }, lines.join('\n'));
    process.exitCode = rejected ? 1 : (ready(s) ? 0 : 3);
    return;
  }
  if (flags.has('--wait')) {
    const ti = args.indexOf('--timeout'), timeout = Number(ti >= 0 ? args[ti + 1] : 540) || 540, t0 = Date.now();
    while (!ready(status())) {
      if (Date.now() - t0 > timeout * 1000) {
        return quit({ ready: false, timeout: true },
          'auth: still waiting for the keys (timeout). Run `ca auth --wait` again, or `ca auth` for a new form link.', 124);
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    out({ ready: true }, 'auth: ready (keys saved)');
    return;
  }
  const s = status();
  if (ready(s) && !flags.has('--force')) return out({ ready: true, keys: s }, 'auth: ready (keys already set; --force opens the form anyway)');
  const token = crypto.randomBytes(18).toString('base64url');
  const portFile = path.join(os.tmpdir(), `ca-auth-${process.pid}-${Date.now()}.port`);
  spawn(process.execPath, [path.join(HERE, 'ca.mjs'), 'auth', '--serve', portFile],
    { cwd: os.tmpdir(), env: { ...process.env, CA_AUTH_TOKEN: token }, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  let port = '';
  for (let i = 0; i < 50 && !port; i++) { await new Promise((r) => setTimeout(r, 100)); try { port = fs.readFileSync(portFile, 'utf8').trim(); } catch {} }
  try { fs.rmSync(portFile, { force: true }); } catch {}
  if (!port) {
    return quit({ ready: false, error: 'could not start the local form' },
      'auth: could not start the local form; use `ca auth --stdin` instead');
  }
  const url = `http://127.0.0.1:${port}/t/${token}`;
  const opened = !flags.has('--no-open') && openBrowser(url);
  out({ ready: false, url, opened, next: 'ca auth --wait' },
    `auth form: ${url}\n${opened ? 'opened in the browser. ' : ''}Ask the human to paste their keys there, then run: ca auth --wait`);
}
