// Contract check for the lean MCP tool list: by default tools/list shows only the tools a lead uses while
// building (the lead's model reads every listed schema on every turn), the server still answers a hidden
// tool called by name (checks use that; MCP clients do not), and CA_MCP_TOOLS=full lists them again. Private registry, never starts CodeArts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-mcplean-'));
const reg = path.join(tmp, 'registry'); fs.mkdirSync(reg, { recursive: true });
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 220) : ''}`);
const ADMIN = ['ca_plan_list', 'ca_gc', 'ca_rm', 'ca_plan_rm'];
const CORE = ['ca_doctor', 'ca_init', 'ca_brief_check', 'ca_workspace', 'ca_lane_start', 'ca_status', 'ca_wait', 'ca_summary', 'ca_tail',
  'ca_steer', 'ca_stop', 'ca_ack', 'ca_kick', 'ca_resume', 'ca_plan', 'ca_plan_update', 'ca_plan_close', 'ca_note', 'ca_lead_tokens',
  'ca_update_check', 'ca_update'];

function server(extra) {
  const srv = spawn(process.execPath, [path.join(ROOT, 'runner', 'ca.mjs'), 'mcp'], { env: { ...process.env, CA_REGISTRY: reg, CA_DASH: '0', CA_NO_UPDATE_CHECK: '1', ...extra }, stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = ''; const waiters = new Map(); let nid = 0;
  srv.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); let m; try { m = JSON.parse(line); } catch { continue; } if (m.id != null && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); } } });
  const rpc = (method, params, ms = 30000) => new Promise((res) => { const id = ++nid; const to = setTimeout(() => { waiters.delete(id); res({ timeout: true }); }, ms); waiters.set(id, (m) => { clearTimeout(to); res(m); }); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { srv, rpc };
}

const kill = setTimeout(() => { console.log('FAIL timeout after 90 s'); process.exit(1); }, 90000);
const lean = server({ CA_MCP_TOOLS: '' });
const full = server({ CA_MCP_TOOLS: 'full' });
try {
  for (const s of [lean, full]) await s.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } });
  const lt = (await lean.rpc('tools/list', {})).result?.tools || [];
  const ft = (await full.rpc('tools/list', {})).result?.tools || [];
  const names = (ts) => ts.map((t) => t.name);
  check('default list has every core tool', CORE.every((n) => names(lt).includes(n)), names(lt).join(','));
  check('default list hides the housekeeping tools', ADMIN.every((n) => !names(lt).includes(n)), names(lt).filter((n) => ADMIN.includes(n)).join(','));
  check('CA_MCP_TOOLS=full lists everything', [...CORE, ...ADMIN].every((n) => names(ft).includes(n)), names(ft).join(','));
  const size = JSON.stringify(lt).length, fullSize = JSON.stringify(ft).length;
  // Budget for what the lead re-reads every turn. Raise it on purpose, never by accident.
  check('default tool schemas stay under 15000 characters', size < 15000, `${size} chars (full ${fullSize})`);
  const gc = await lean.rpc('tools/call', { name: 'ca_gc', arguments: {} });
  check('the server still answers a hidden tool called by name', gc.result && gc.result.isError === false, JSON.stringify(gc).slice(0, 200));
} catch (e) { check('check script ran', false, String(e && e.stack || e)); }
clearTimeout(kill);
for (const s of [lean, full]) { try { s.srv.stdin.end(); s.srv.kill(); } catch {} }
fs.rmSync(tmp, { recursive: true, force: true });
console.log(results.join('\n'));
const fails = results.filter((x) => x.startsWith('FAIL')).length;
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exitCode = fails ? 1 : 0;
