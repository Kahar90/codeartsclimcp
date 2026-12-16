import './lib/offline.mjs';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-mcpreads-'));
const reg = path.join(tmp, 'registry');
fs.mkdirSync(reg, { recursive: true });
const hook = `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
cp.spawn=()=>{throw new Error("unexpected CLI spawn")};syncBuiltinESMExports();`;
const input = ['ca_status', 'ca_plan_list', 'ca_summary', 'ca_status'].map((name,id) => JSON.stringify({
  jsonrpc:'2.0', id, method:'tools/call', params:{name,arguments:name==='ca_summary'?{lane:'absent'}:{}}
})).join('\n')+'\n';
const r = spawnSync(process.execPath, ['--import','data:text/javascript,'+encodeURIComponent(hook),path.join(ROOT,'runner','mcp.mjs')], {
  cwd:ROOT, input, encoding:'utf8', env:{...process.env, CA_REGISTRY:reg, CA_DASH:'0'}, timeout:5000
});
try {
  assert.equal(r.status,0,r.stderr);
  const rows=r.stdout.trim().split('\n').map(x=>JSON.parse(x)).sort((a,b)=>a.id-b.id);
  assert.equal(rows.length,4);
  assert.ok(!r.stdout.includes('unexpected CLI spawn'));
  assert.equal(rows[0].result.content[0].text,'[]');
  assert.match(rows[1].result.content[0].text,/no plan/);
  assert.match(rows[2].result.content[0].text,/no lane/);
  assert.equal(rows[3].result.content[0].text,'[]');
  console.log('PASS no CLI process per read');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
