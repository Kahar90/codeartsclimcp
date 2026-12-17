// Ensure a folder is covered by CodeArts folder trust (prefix match on security.trustedFolders).
// usage: node trust.mjs <path>   adds that folder itself if nothing covers it.
//
// Lanes that start together each add their folder to the one shared settings.json, and every
// `codearts serve` reads it once at start. Two races broke that (step 4d): two unlocked
// read-modify-writes, where one dropped the other's folder; and a plain write that truncates the file
// first, so a server reading it in between fails to parse it, falls back to an empty trust list and
// exits with "Folder not trusted". CodeArts has no per-server way to trust a folder (it checks the
// server's cwd against <data dir>/settings.json), so every change here holds a lock file, writes a temp
// file and renames it over settings.json, then re-reads the file to prove the folder is covered.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const settingsFile = () => process.env.CA_SETTINGS || path.join(os.homedir(), '.codeartsdoer', 'cli-data', 'settings.json');
const LOCK_STALE_MS = 30000;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// BOM tolerant. A file that is not a JSON object is never overwritten.
function load(file) {
  if (!fs.existsSync(file)) return { obj: {} };
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return v && typeof v === 'object' && !Array.isArray(v) ? { obj: v } : { err: 'not a JSON object' };
  } catch (e) { return { err: e.message }; }
}
const trustedList = (obj) => [].concat(obj?.security?.trustedFolders || []).map(String).filter(Boolean);
// Prefix match, case-insensitive (Windows paths differ in case and slash direction).
export const isUnder = (list, p) => {
  const a = path.resolve(p).toLowerCase();
  return list.some((f) => { const b = path.resolve(f).toLowerCase(); return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep); });
};

// Exclusive lock beside the file. A lock older than LOCK_STALE_MS belongs to a crashed writer: remove it.
// On Windows a lock another writer is deleting is still there in a delete-pending state, and creating it fails
// with EPERM instead of EEXIST (checks/trustrace.check.mjs under load): both mean held, so wait.
function lock(file, timeoutMs) {
  const lk = `${file}.lock`; const end = Date.now() + timeoutMs;
  for (;;) {
    try { const fd = fs.openSync(lk, 'wx'); fs.writeSync(fd, String(process.pid)); fs.closeSync(fd); return () => { try { fs.rmSync(lk, { force: true }); } catch {} }; } catch (e) {
      if (e.code !== 'EEXIST' && e.code !== 'EPERM') throw e;
    }
    try { if (Date.now() - fs.statSync(lk).mtimeMs > LOCK_STALE_MS) { fs.rmSync(lk, { force: true }); continue; } } catch {}
    if (Date.now() > end) throw new Error(`settings lock ${lk} held for over ${Math.round(timeoutMs / 1000)}s`);
    sleep(25 + Math.floor(Math.random() * 25));
  }
}

// Temp file plus rename: a reader sees the old file or the new one, never a half-written one. Windows
// refuses the rename while another process has the target open, so retry for a short while.
function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i >= 80 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
      sleep(25);
    }
  }
}

// Add `folder` unless something already covers it, keeping every other setting. Returns { ok, added } or
// { ok: false, error }.
export function trustFolder(folder, { file = settingsFile(), timeoutMs = 20000 } = {}) {
  const target = path.resolve(folder);
  for (let attempt = 1; attempt <= 3; attempt++) {
    let added = false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const unlock = lock(file, timeoutMs);
    try {
      const re = load(file);
      if (re.err) return { ok: false, error: `cannot parse ${file}: ${re.err}; nothing was overwritten` };
      if (!isUnder(trustedList(re.obj), target)) {
        const s = re.obj;
        s.security = s.security && typeof s.security === 'object' && !Array.isArray(s.security) ? s.security : {};
        s.security.folderTrust ??= { enabled: true };
        s.security.trustedFolders = [...trustedList(s), target];
        writeAtomic(file, JSON.stringify(s, null, 2) + '\n');
        added = true;
      }
    } finally { unlock(); }
    // Re-read outside the lock: a writer that does not take it (an older runner) can still drop the folder.
    const check = load(file);
    if (!check.err && isUnder(trustedList(check.obj), target)) return { ok: true, added };
  }
  return { ok: false, error: `${target} is still not in security.trustedFolders of ${file} after 3 attempts` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) { process.stderr.write('usage: node trust.mjs <path>\n'); process.exit(2); }
  let r;
  try { r = trustFolder(process.argv[2]); } catch (e) { r = { ok: false, error: e.message }; }
  if (!r.ok) { process.stderr.write(`${r.error}\n`); process.exit(1); }
  if (r.added) console.log(`codearts: trusted ${path.resolve(process.argv[2])}`);
}
