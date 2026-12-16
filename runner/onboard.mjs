#!/usr/bin/env node
// runner/onboard.mjs: guided first-run setup for `ca onboard`. Steps are {name, status, detail, fix, notes};
// --json prints {harness, repo, scope, ready, steps, next}; exit 0 when ready, 1 otherwise.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CA_MJS = path.join(HERE, 'ca.mjs');
const CA_HOME = path.join(os.homedir(), '.codeartsdoer');
const EXE = process.env.CODEARTS_EXE || path.join(CA_HOME, 'installers', 'bin', process.platform === 'win32' ? 'codearts.exe' : 'codearts');
const INSTALL_BASE = 'https://apsoutheast1-cloudide-marketplace.obs.ap-southeast-1.myhuaweicloud.com/codearts/cli_tui/install_script';
const INSTALL_PS = `irm ${INSTALL_BASE}/install.ps1 | iex`;
const INSTALL_SH = `curl -fsSL ${INSTALL_BASE}/install.sh | bash`;
const INSTALL = process.env.CA_INSTALL_CMD
  ? { cmd: process.env.CA_INSTALL_CMD, args: [], shell: true, show: process.env.CA_INSTALL_CMD }
  : process.platform === 'win32'
    ? { cmd: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', INSTALL_PS], show: INSTALL_PS }
    : { cmd: 'bash', args: ['-c', INSTALL_SH], show: INSTALL_SH };
const SETTINGS = process.env.CA_SETTINGS || path.join(CA_HOME, 'cli-data', 'settings.json');
const STATE_DIR = path.join(os.homedir(), '.config', 'codearts-lanes');
const HARNESSES = ['kiro', 'cursor', 'claude', 'codex', 'vscode', 'opencode'];
const MARKERS = [['kiro', '.kiro'], ['cursor', '.cursor'], ['claude', '.claude'], ['claude', 'CLAUDE.md'],
  ['opencode', 'opencode.json'], ['opencode', '.opencode'], ['codex', '.codex'], ['codex', 'AGENTS.md'], ['vscode', '.vscode']];
const NEXT = {
  kiro: ['In Kiro chat: #codearts-lanes then describe the goal', 'Restart Kiro, then in any repo type: #codearts-lanes <goal>'],
  cursor: ['In Cursor chat: @codearts-lanes then describe the goal', 'Restart Cursor, then in any repo ask: use CodeArts lanes to <goal>'],
  claude: ['Restart Claude Code in this repo (or run /mcp), then type: /codearts-build <goal>',
    'Restart Claude Code (or run /mcp), then in any repo type: /codearts-build <goal>'],
  codex: ['In Codex: ask it to follow AGENTS.md CodeArts lanes section', 'Restart Codex, then in any repo ask: use CodeArts lanes to <goal>'],
  vscode: ['In VS Code chat (agent mode): use the codearts MCP tools', 'Restart VS Code, then in any repo ask: use CodeArts lanes to <goal>'],
  opencode: ['In opencode: ask it to follow the CodeArts lanes section of AGENTS.md (codearts MCP tools)',
    'Restart opencode, then in any repo ask: use CodeArts lanes to <goal>'],
};
const PORTAL = 'https://codearts.ap-southeast-1.huaweicloud.com/portal/settings/cli-auth';
const DASH = 'http://127.0.0.1:4777';
const oneLine = (s, n = 200) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const dur = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  return s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h`;
};
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, input: '', ...opts });
const git = (cwd, ...args) => run('git', args, { cwd });
const usage = (msg) => {
  process.stderr.write(`${msg}\nusage: ca onboard [--harness h] [--repo dir] [--yes] [--smoke] [--dry-run] [--json] [--repo-only]\n`);
  process.exit(2);
};

function loadSettings() {
  if (!fs.existsSync(SETTINGS)) return { obj: {}, err: null };
  try {
    const v = JSON.parse(fs.readFileSync(SETTINGS, 'utf8').replace(/^\uFEFF/, ''));
    return v && typeof v === 'object' && !Array.isArray(v) ? { obj: v, err: null } : { obj: null, err: 'not a JSON object' };
  } catch (e) { return { obj: null, err: e.message }; }
}
const trustedList = (obj) => [].concat(obj?.security?.trustedFolders || []).map(String).filter(Boolean);
const isUnder = (list, p) => {
  const a = path.resolve(p).toLowerCase();
  return list.some((f) => { const b = path.resolve(f).toLowerCase(); return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep); });
};
function addTrusted(folder) {
  const re = loadSettings();
  if (re.err) return re.err;
  const obj = re.obj;
  obj.security = obj.security && typeof obj.security === 'object' && !Array.isArray(obj.security) ? obj.security : {};
  if (!Array.isArray(obj.security.trustedFolders)) obj.security.trustedFolders = [];
  if (!isUnder(trustedList(obj), folder)) obj.security.trustedFolders.push(folder);
  fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(obj, null, 2) + '\n');
  return '';
}

const readFileSafe = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const authReason = (file) => {
  const lines = readFileSafe(file).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const keys = lines.find((l) => l.startsWith('keys:'));
  if (keys) return keys.replace(/^keys:\s*/, '');
  return lines.find((l) => !l.startsWith('===') && /AK\/SK|MaaS|auth/i.test(l)) || '';
};
const finishedReason = (file) => {
  const hit = readFileSafe(file).split(/\r?\n/).find((l) => l.startsWith('== finished:'));
  return hit ? hit.replace(/^== finished:\s*/, '').trim() || hit.trim() : 'see the lane log';
};
const smokeBaseDir = () => process.env.CA_SMOKE_DIR || path.join(CA_HOME, 'ca-smoke');

function recordSmoke() {
  try {
    const r = run(EXE, ['--version'], { timeout: 20000, windowsHide: true });
    const version = (String(r.stdout || '').split(/\r?\n/).find((l) => l.trim())
      || String(r.stderr || '').split(/\r?\n/).find((l) => l.trim()) || '').trim();
    if (!version) return;
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(path.join(STATE_DIR, 'smoke.json'), JSON.stringify({ version, at: new Date().toISOString() }, null, 2) + '\n');
  } catch {}
}

function commitFirst(dir, msg) {
  let c = git(dir, 'commit', '--allow-empty', '-m', msg);
  if (c.status !== 0) c = git(dir, '-c', 'user.email=ca@localhost', '-c', 'user.name=ca', 'commit', '--allow-empty', '-m', msg);
  return c.status === 0 ? '' : String(c.stderr || '').trim();
}

function relPath(repo, p) {
  const rr = path.relative(repo, p);
  if (rr && !rr.startsWith('..') && !path.isAbsolute(rr)) return rr;
  const rh = path.resolve(os.homedir());
  const rp = path.resolve(p);
  if (rp === rh) return '~';
  if (rp.startsWith(rh + path.sep)) return '~/' + path.relative(rh, rp).replace(/\\/g, '/');
  return p;
}

export default async function onboard(args) {
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const ri = args.indexOf('--repo'), hi = args.indexOf('--harness');
  if (ri >= 0 && (ri + 1 >= args.length || args[ri + 1].startsWith('--'))) usage('--repo needs a directory');
  if (hi >= 0 && (hi + 1 >= args.length || args[hi + 1].startsWith('--'))) usage('--harness needs a name');
  const harnessArg = hi >= 0 ? args[hi + 1] : '';
  if (harnessArg && !HARNESSES.includes(harnessArg)) usage(`unknown harness "${harnessArg}" (one of ${HARNESSES.join(', ')})`);
  const pos = args.filter((a, i) => !a.startsWith('--') && i !== ri + 1 && i !== hi + 1);
  const repo = path.resolve((ri >= 0 ? args[ri + 1] : '') || pos[0] || process.cwd());
  const yes = flags.has('--yes'), dry = flags.has('--dry-run'), asJson = flags.has('--json'), smoke = flags.has('--smoke');
  const scope = flags.has('--repo-only') ? 'repo' : 'user';
  const interactive = !yes && !asJson && !dry && !!(process.stdin.isTTY && process.stdout.isTTY);
  const wants = async (q) => yes || (interactive && await confirm(q));
  const envRows = [], repoRows = [], harnessRows = [], smokeRows = [];
  const add = (rows, name, status, detail, fix = '', notes = []) => rows.push({ name, status, detail, fix, notes });

  const dr = run(process.execPath, [CA_MJS, 'doctor', '--json', repo], { timeout: 45000 });
  let docChecks = null;
  try { docChecks = JSON.parse(dr.stdout || '').checks; } catch {}
  if (!Array.isArray(docChecks) || !docChecks.length) {
    const why = String(dr.stderr || dr.error?.message || 'no JSON output').trim();
    add(envRows, 'doctor', 'fail', `could not run doctor: ${why}`, `node ca.mjs doctor --json ${repo}`);
  } else {
    const credFix = ['run: ca auth   (opens a local form for the human; then: ca auth --wait)',
      `the human creates an AK/SK at ${PORTAL}`].join('\n');
    for (const c of docChecks) {
      if (/^trusted folder$/i.test(c.name)) continue;
      let fix = c.fix || '';
      if (/^credentials$/i.test(c.name) && c.status !== 'ok') fix = credFix;
      else if (/^maas key$/i.test(c.name) && c.status !== 'ok') {
        fix = 'optional: ca auth --force (the form takes a MaaS API key from the Huawei Cloud ModelArts MaaS console)';
      }
      add(envRows, c.name, c.status, c.detail || '', fix);
    }
    if (interactive) await offerSecrets(envRows);
    await offerInstall(envRows, { yes, dry, interactive, asJson });
  }

  const isRepo = git(repo, 'rev-parse', '--git-dir').status === 0;
  const hasCommit = isRepo && git(repo, 'rev-parse', 'HEAD').status === 0;
  if (isRepo && hasCommit) add(repoRows, 'git repo', 'ok', `${repo} is a git repo with commits`);
  else {
    const why = isRepo ? 'a git repo, but it has no commits yet' : 'not a git repo yet';
    const cmd = isRepo ? 'git commit --allow-empty -m "first commit"' : 'git init && git commit --allow-empty -m "first commit"';
    const q = `${isRepo ? 'Create the first (empty) commit' : 'Run git init and create the first (empty) commit'} in ${repo}?`;
    if (dry) add(repoRows, 'git repo', 'planned', why, cmd);
    else if (await wants(q)) {
      let err = '';
      if (!isRepo) { const r = git(repo, 'init'); if (r.status !== 0) err = String(r.stderr || '').trim(); }
      if (!err) err = commitFirst(repo, 'first commit');
      if (err) add(repoRows, 'git repo', 'fail', `git init/commit failed: ${err}`, cmd);
      else add(repoRows, 'git repo', 'fixed', isRepo ? 'created the first (empty) commit' : 'git init + first (empty) commit');
    } else add(repoRows, 'git repo', 'planned', why, cmd);
  }

  const { obj: settingsObj, err: settingsErr } = loadSettings();
  const notTrusted = `${repo} is not in security.trustedFolders`;
  const trustFix = `ca onboard --yes adds it (or add it to ${SETTINGS})`;
  const trustFail = 'fix the JSON (or rename the file) and rerun; nothing was overwritten';
  if (settingsErr) add(repoRows, 'trusted folder', 'fail', `cannot parse ${SETTINGS}: ${settingsErr}`, trustFail);
  else if (isUnder(trustedList(settingsObj), repo)) add(repoRows, 'trusted folder', 'ok', `${repo} is in security.trustedFolders`);
  else if (dry) add(repoRows, 'trusted folder', 'warn', notTrusted, trustFix);
  else if (await wants(`Add ${repo} to the CodeArts trusted folders?`)) {
    const terr = addTrusted(repo);
    if (terr) add(repoRows, 'trusted folder', 'fail', `cannot parse ${SETTINGS}: ${terr}`, trustFail);
    else add(repoRows, 'trusted folder', 'fixed', `added ${repo} to security.trustedFolders`);
  } else add(repoRows, 'trusted folder', 'planned', notTrusted, trustFix);

  let harness = harnessArg || null;
  let via = harnessArg ? `--harness ${harnessArg}` : '';
  if (!harness) {
    const hit = MARKERS.find(([, m]) => fs.existsSync(path.join(repo, m)));
    if (hit) { harness = hit[0]; via = `detected from ${hit[1]}`; }
  }
  if (!harness) {
    const detail = 'no harness detected (no .kiro, .cursor, .claude or CLAUDE.md, .codex or AGENTS.md, .vscode, opencode.json)';
    add(harnessRows, 'harness', 'warn', detail, `ca onboard --harness <${HARNESSES.join('|')}>`);
  } else {
    add(harnessRows, 'harness', 'ok', `${harness} (${via})`);
    const setupArgs = [CA_MJS, 'setup', harness, repo, ...(dry ? ['--dry-run'] : []), ...(scope === 'repo' ? [] : ['--user'])];
    const setupFix = `run node ca.mjs setup ${harness} ${repo}${scope === 'repo' ? '' : ' --user'}`;
    if (dry) {
      const r = run(process.execPath, setupArgs, { timeout: 30000 });
      if (r.status !== 0) {
        const why = String(r.stderr || r.stdout || '').trim();
        add(harnessRows, 'harness setup', 'fail', `ca setup ${harness} --dry-run exited ${r.status ?? '?'}: ${why}`,
          `run node ca.mjs setup ${harness} ${repo}`);
      } else {
        const planned = (r.stdout || '').split(/\r?\n/).map((l) => l.trim())
          .filter((l) => { const lo = l.toLowerCase(); return lo === repo.toLowerCase() || lo.startsWith(repo.toLowerCase() + path.sep); });
        const detail = planned.length ? `would write: ${planned.join(', ')}` : `ca setup ${harness} ${repo} (dry run)`;
        add(harnessRows, 'harness setup', 'planned', detail, 'ca onboard --yes');
      }
    } else if (await wants(`Run ca setup ${harness} for ${repo} (writes the MCP server and rules config)?`)) {
      const r = run(process.execPath, setupArgs, { timeout: 30000 });
      if (r.status !== 0) {
        add(harnessRows, 'harness setup', 'fail', `ca setup ${harness} exited ${r.status ?? '?'}: ${(r.stderr || r.stdout || '').trim()}`, setupFix);
      } else {
        const lines = (r.stdout || '').split(/\r?\n/).filter(Boolean);
        const acts = lines.map((l) => l.match(/^(wrote|updated|unchanged) (.+)$/)).filter(Boolean);
        const notes = lines.filter((l) => !/^(wrote|updated|unchanged) /.test(l) && !/^\w+: restart /i.test(l));
        const detail = acts.map((m) => `${m[1]} ${relPath(repo, m[2])}`).join(', ');
        add(harnessRows, 'harness setup', acts.some((m) => m[1] !== 'unchanged') ? 'fixed' : 'ok', detail || `ca setup ${harness} ran`, '', notes);
      }
    } else add(harnessRows, 'harness setup', 'planned', `ca setup ${harness} ${repo} writes the MCP server and rules config`, 'ca onboard --yes');
  }

  const smokeBase = smokeBaseDir();
  if (!smoke) add(smokeRows, 'smoke test', 'skipped', 'not requested; ca onboard --smoke runs a throwaway probe lane');
  else if (dry) add(smokeRows, 'smoke test', 'planned', `dry run: would run a probe lane in ${smokeBase}`, 'ca onboard --smoke --yes');
  else {
    let err = '';
    try {
      fs.mkdirSync(smokeBase, { recursive: true });
      const olds = fs.readdirSync(smokeBase).filter((n) => /^ca-smoke-\d+$/.test(n))
        .map((n) => ({ n, t: Number(n.slice('ca-smoke-'.length)) })).sort((a, b) => b.t - a.t);
      for (const x of olds.slice(3)) fs.rmSync(path.join(smokeBase, x.n), { recursive: true, force: true });
    } catch (e) { err = e.message; }
    if (err) add(smokeRows, 'smoke test', 'fail', `could not prepare ${smokeBase}: ${err}`, '');
    else {
      if (await wants(`Add ${smokeBase} to the CodeArts trusted folders?`)) addTrusted(smokeBase);
      const dir = path.join(smokeBase, `ca-smoke-${Math.floor(Date.now() / 1000)}`);
      let perr = '';
      try {
        fs.mkdirSync(dir, { recursive: true });
        if (git(dir, 'init').status !== 0) perr = 'git init failed';
        if (!perr) perr = commitFirst(dir, 'init');
        if (!perr) {
          fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true });
          fs.writeFileSync(path.join(dir, 'tasks', 'probe.md'), 'Run `git log --oneline -1` with your bash tool once, reply with its output.\n');
        }
      } catch (e) { perr = e.message; }
      if (perr) add(smokeRows, 'smoke test', 'fail', `could not prepare ${dir}: ${perr}`, '');
      else {
        const laneId = `${path.basename(dir)}--probe`;
        const t0 = Date.now();
        const r = run(process.execPath, [CA_MJS, 'lane', dir, 'probe'], { timeout: 180000, env: { ...process.env, NO_REVIEW: '1', CA_NO_PLAN: '1' } });
        const took = dur(Date.now() - t0);
        if (r.status === 0) {
          run(process.execPath, [CA_MJS, 'ack', laneId, '--note', 'onboard smoke test'], { timeout: 30000 });
          recordSmoke();
          add(smokeRows, 'smoke test', 'ok', `probe lane done in ${took} (${dir})`);
          const vr = envRows.find((x) => x.name === 'codearts version');
          if (vr && vr.status === 'warn') { vr.status = 'ok'; vr.detail = 'smoke-tested just now'; vr.fix = ''; }
        } else if (r.status === 3) {
          const reason = authReason(path.join(dir, 'tasks', 'probe.lane', 'summary.md')) || finishedReason(path.join(dir, 'tasks', 'probe.lane', 'live.log'));
          add(smokeRows, 'smoke test', 'fail', `keys rejected: ${reason}`, 'ca auth --force (re-enter the keys), then ca onboard --smoke');
        } else {
          const reason = finishedReason(path.join(dir, 'tasks', 'probe.lane', 'live.log'));
          add(smokeRows, 'smoke test', 'fail', reason, `ca tail ${laneId}`);
        }
      }
    }
  }

  const steps = [...envRows, ...repoRows, ...harnessRows, ...smokeRows];
  const fails = steps.filter((s) => s.status === 'fail').length;
  const ready = fails === 0;
  const next = [harness ? NEXT[harness][scope === 'repo' ? 0 : 1] : `ca onboard --harness <${HARNESSES.join('|')}>`,
    `Dashboard: ${DASH}`];

  if (asJson) {
    const jsonSteps = steps.map((s) => ({ name: s.name, status: s.status, detail: oneLine(s.detail, 200), fix: s.fix, notes: s.notes || [] }));
    console.log(JSON.stringify({ harness, repo, scope, ready, steps: jsonSteps, next }, null, 2));
  } else {
    const L = (s) => process.stdout.write(s + '\n');
    const show = { ok: 'ok', warn: 'warn', fail: 'FAIL', fixed: 'fixed', planned: 'planned', skipped: 'skipped' };
    const indented = (v) => { for (const ln of String(v).split(/\r?\n/)) L(`${' '.repeat(11)}${ln}`); };
    const section = (n, title, rows) => {
      L('');
      L(`${n}. ${title}`);
      for (const r of rows) {
        L(`  ${(show[r.status] || r.status).padEnd(7)}  ${r.name}${r.detail ? `: ${r.detail}` : ''}`);
        if (r.notes && r.notes.length) for (const note of r.notes) indented(note);
        if (r.fix && ['fail', 'warn', 'planned'].includes(r.status)) indented(r.fix);
      }
    };
    L('CodeArts lanes onboarding');
    L(`repo: ${repo}${harness ? `  harness: ${harness}` : ''}`);
    L(`scope: ${scope === 'repo' ? 'this repo' : 'machine-wide'}`);
    section(1, 'Environment', envRows);
    section(2, 'Repository', repoRows);
    section(3, 'Harness', harnessRows);
    section(4, 'Smoke test', smokeRows);
    L('');
    L('Next:');
    for (const n of next) L(`  - ${n}`);
    L('');
    L(ready ? 'onboard: ready' : `onboard: not ready (${fails} to fix)`);
  }
  process.exit(ready ? 0 : 1);
}

function askLine() {
  return new Promise((res) => {
    const on = (d) => { process.stdin.removeListener('data', on); process.stdin.pause(); res(d.toString().replace(/\r?\n$/, '')); };
    process.stdin.resume(); process.stdin.on('data', on);
  });
}
async function confirm(q) { process.stdout.write(`${q} [y/N] `); return /^y(es)?$/i.test((await askLine()).trim()); }

function askHidden(prompt) {
  return new Promise((res) => {
    process.stdout.write(prompt);
    let buf = Buffer.alloc(0);
    const finish = () => {
      process.stdin.removeListener('data', on);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write('\n');
      res(buf.toString('utf8'));
    };
    const on = (d) => {
      for (const b of d) {
        if (b === 0x0d || b === 0x0a) return finish();
        if (b === 0x03) { process.stdout.write('^C\n'); process.exit(130); }
        buf = b === 0x08 || b === 0x7f ? buf.subarray(0, -1) : Buffer.concat([buf, Buffer.from([b])]);
      }
    };
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', on);
  });
}

function storeUserEnv(name, value) {
  const r = process.platform === 'win32' && run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    `[Environment]::SetEnvironmentVariable('${name}', $env:CA_ONBOARD_SECRET, 'User')`],
    { env: { ...process.env, CA_ONBOARD_SECRET: value }, timeout: 20000 });
  return !!r && r.status === 0;
}

async function offerInstall(rows, { yes, dry, interactive, asJson }) {
  const r = rows.find((x) => x.name.toLowerCase() === 'codearts' && x.status === 'fail' && /not found/.test(x.detail));
  if (!r) return;
  if (dry) { r.status = 'planned'; r.detail = 'not installed; ca onboard --yes runs the official installer'; r.fix = INSTALL.show; return; }
  const go = yes || (interactive && await confirm('Install the CodeArts Agent CLI now (official Huawei Cloud installer)?'));
  if (!go) { r.fix = `${INSTALL.show}\nor: ca onboard --yes`; return; }
  if (!asJson) process.stdout.write(`installing the CodeArts CLI: ${INSTALL.show}\n`);
  const opts = { stdio: asJson ? ['ignore', 'ignore', 'pipe'] : 'inherit', shell: !!INSTALL.shell, timeout: 600000 };
  const res = spawnSync(INSTALL.cmd, INSTALL.args, { ...opts, windowsHide: true, encoding: 'utf8' });
  if (fs.existsSync(EXE)) {
    r.status = 'fixed'; r.detail = `installed at ${EXE}`; r.fix = '';
  } else {
    r.detail = `installer ${res.status === 0 ? 'finished' : `failed (exit ${res.status ?? res.error?.code ?? '?'})`} but ${EXE} is still missing`;
    r.fix = `run it by hand and read its output: ${INSTALL.show}`;
  }
}

async function offerSecrets(rows) {
  const groups = [
    { name: 'credentials', keys: ['CODEARTS_CLI_AK', 'CODEARTS_CLI_SK'], what: 'CodeArts AK/SK' },
    { name: 'maas key', keys: ['MAAS_API_KEY'], what: 'MaaS API key' },
  ];
  for (const g of groups) {
    const r = rows.find((x) => x.name.toLowerCase() === g.name && ['fail', 'warn'].includes(x.status));
    if (!r) continue;
    const missing = g.keys.filter((k) => !process.env[k]);
    if (!missing.length) continue;
    const q = `Enter the missing ${g.what} (${missing.join(', ')}) now and store it in the user environment? Input is hidden`;
    if (!(await confirm(q))) continue;
    const vals = [];
    for (const k of missing) {
      const v = await askHidden(`${k}: `);
      if (!v) break;
      vals.push([k, v]);
    }
    if (vals.length < missing.length) { process.stdout.write('  skipped, no value entered (the manual steps below still apply)\n'); continue; }
    const failed = [];
    for (const [k, v] of vals) {
      process.env[k] = v;
      if (!storeUserEnv(k, v)) failed.push(k);
    }
    if (!failed.length) {
      r.status = 'fixed';
      r.detail = `${missing.join(', ')} stored in the user environment; open a new terminal so other programs see it`;
      r.fix = '';
    } else {
      const done = vals.map(([k]) => k).filter((k) => !failed.includes(k));
      r.detail = `${r.detail}; could not store ${failed.join(', ')} automatically (PowerShell failed)${done.length ? `, stored ${done.join(', ')}` : ''}`;
    }
  }
}
