// Contract check for folder trust when lanes start together (scripts/trust.mjs). Each lane adds its folder
// to the one shared CodeArts settings.json, and each `codearts serve` reads that file once at start: a
// file it cannot parse counts as an empty trust list, so the server exits "Folder not trusted". Step 4d
// lost a lane that way. Here 24 writers run at once while a reader parses the file in a loop: every folder
// must be present at the end, the reader must never see an unparseable file, and other settings stay.
// Also: a stale lock is broken, a held lock is waited for, and an unparseable file is never overwritten.
import './lib/offline.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRUST = path.join(ROOT, 'scripts', 'trust.mjs');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-trustrace-')));
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 300) : ''}`);
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const covered = (s, d) => (s.security?.trustedFolders || []).some((t) => t.toLowerCase() === path.resolve(d).toLowerCase());
const trust = (file, dir) => new Promise((r) => {
  const ch = spawn(process.execPath, [TRUST, dir], { env: { ...process.env, CA_SETTINGS: file }, windowsHide: true });
  let err = ''; ch.stderr.on('data', (d) => { err += d; }); ch.on('close', (code) => r({ code, err }));
});

// 1. 24 concurrent writers and a reader. A long existing list makes each write big enough to be caught
// half-written by a plain truncate-and-write.
{
  const file = path.join(tmp, 'race.json');
  const pre = Array.from({ length: 400 }, (_, i) => path.join(tmp, 'pre', `folder-${i}`));
  fs.writeFileSync(file, JSON.stringify({ keep: { theme: 'dark' }, security: { folderTrust: { enabled: true }, trustedFolders: pre } }, null, 2));
  const stop = path.join(tmp, 'race.stop');
  const reader = spawn(process.execPath, ['-e', `const fs=require('fs');let bad=0,n=0;const end=Date.now()+60000;while(Date.now()<end&&!fs.existsSync(process.argv[2])){n++;try{JSON.parse(fs.readFileSync(process.argv[1],'utf8'))}catch{bad++}}console.log(JSON.stringify({n,bad}))`, file, stop], { windowsHide: true });
  let rout = ''; reader.stdout.on('data', (d) => { rout += d; });
  await new Promise((r) => setTimeout(r, 300));
  const dirs = Array.from({ length: 24 }, (_, i) => path.join(tmp, 'lanes', `lane-${i}`));
  const runs = await Promise.all(dirs.map((d) => trust(file, d)));
  fs.writeFileSync(stop, '');
  await new Promise((r) => reader.on('close', r));
  let rd = {}; try { rd = JSON.parse(rout.trim()); } catch {}
  const s = read(file);
  check('24 concurrent writers all exit 0', runs.every((x) => x.code === 0), JSON.stringify(runs.filter((x) => x.code !== 0)));
  const missing = dirs.filter((d) => !covered(s, d));
  check('every lane folder is in trustedFolders afterwards (no write lost)', !missing.length, `${missing.length} missing`);
  check('a concurrent reader never saw an unparseable settings.json', rd.n > 0 && rd.bad === 0, JSON.stringify(rd));
  check('other settings and the existing folders are kept', s.keep?.theme === 'dark' && pre.every((d) => covered(s, d)) && s.security.folderTrust?.enabled === true);
  check('no lock or temp file is left behind', !fs.readdirSync(tmp).some((f) => /\.lock$|\.tmp$/.test(f)), fs.readdirSync(tmp).join(','));
}

// 2. A lock left by a crashed writer (older than 30 s) is broken; a fresh one is waited for.
{
  const file = path.join(tmp, 'stale.json'); fs.writeFileSync(file, '{}');
  fs.writeFileSync(`${file}.lock`, '999999'); const old = new Date(Date.now() - 60000); fs.utimesSync(`${file}.lock`, old, old);
  const r = await trust(file, path.join(tmp, 'a'));
  check('a stale lock is removed and the folder is added', r.code === 0 && covered(read(file), path.join(tmp, 'a')) && !fs.existsSync(`${file}.lock`), r.err);
  fs.writeFileSync(`${file}.lock`, '1');
  const p = trust(file, path.join(tmp, 'b'));
  await new Promise((res) => setTimeout(res, 800));
  const before = covered(read(file), path.join(tmp, 'b'));
  fs.rmSync(`${file}.lock`);
  const r2 = await p;
  check('a held lock is waited for: nothing written while held, the folder added once released', !before && r2.code === 0 && covered(read(file), path.join(tmp, 'b')), r2.err);
}

// 3. An unparseable settings.json is reported and left untouched.
{
  const file = path.join(tmp, 'broken.json'); fs.writeFileSync(file, '{ not json');
  const r = spawnSync(process.execPath, [TRUST, path.join(tmp, 'c')], { env: { ...process.env, CA_SETTINGS: file }, encoding: 'utf8', windowsHide: true });
  check('an unparseable settings.json: exit 1, a message, the file unchanged', r.status === 1 && /cannot parse/.test(r.stderr) && fs.readFileSync(file, 'utf8') === '{ not json', `${r.status} ${r.stderr}`);
}

for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fails ? 1 : 0);
