// Shared harness for checks that drive a fake CodeArts lane in a throwaway repo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from './pool.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CA = path.join(ROOT, 'runner', 'ca.mjs');

export const jsonl = (p) => {
  try {
    return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
};

export function checks(max = 300) {
  const results = [];
  const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, max) : ''}`);
  return { results, check };
}

export function sandbox(prefix, withSettings = true) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const reg = path.join(tmp, 'registry'); fs.mkdirSync(reg, { recursive: true });
  const settings = path.join(tmp, 'settings.json');
  if (withSettings) fs.writeFileSync(settings, JSON.stringify({ security: { trustedFolders: [] } }));
  return { tmp, reg, settings };
}

export function harness(prefix = 'ca-check-', opts = {}) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const reg = path.join(tmp, 'registry'); fs.mkdirSync(reg);
  const settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ security: { trustedFolders: [] } }));
  const { results, check } = checks(opts.max ?? 300);
  const base = { ...process.env, CA_REGISTRY: reg, CA_SETTINGS: settings, CA_DASH: '0', CODEARTS_EXE: process.execPath, NO_REVIEW: '1',
    CODEARTS_CLI_AK: 'fake-ak', CODEARTS_CLI_SK: 'fake-sk', STALL_S: '60', THINK_S: '0', LANE_TIMEOUT: '240' };
  delete base.STEP_REVIEW; delete base.CHECK_PARALLEL;
  if (opts.env) Object.assign(base, opts.env);
  for (const k of opts.unset || []) delete base[k];

  async function lane(name, brief, script, env = {}, extra = {}, o = {}) {
    const task = o.task || 'work';
    const repo = path.join(tmp, name); fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
    for (const [rel, text] of Object.entries(extra)) {
      const full = path.join(repo, rel); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, text);
    }
    fs.copyFileSync(path.join(ROOT, 'checks', 'lib', 'fake-codearts.cjs'), path.join(repo, 'serve'));
    fs.writeFileSync(path.join(repo, 'fake-script.json'), JSON.stringify(script));
    fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\n');
    fs.writeFileSync(path.join(repo, 'tasks', `${task}.md`), brief);
    const g = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
    g('init', '-q'); g('add', '-A'); g('-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init');
    const r = await run(process.execPath, [CA, 'lane', repo, task], { cwd: repo, env: { ...base, ...env }, timeout: o.timeout ?? 220000 });
    const read = (f) => { try { return fs.readFileSync(path.join(repo, f), 'utf8'); } catch { return ''; } };
    let st = null; try { st = JSON.parse(read(`tasks/${task}.lane/state.json`)); } catch {}
    const gates = (st?.gates || []).filter((x) => x.gate !== 'git clean');
    return { repo, code: r.status, out: (r.stdout || '') + (r.stderr || ''), st, gates, read,
      count1: read(`tasks/${task}.lane/count1.txt`).length, count2: read(`tasks/${task}.lane/count2.txt`).length,
      prompts: jsonl(path.join(repo, 'fake-prompts.log')), aborts: read('fake-aborts.log'),
      status: g('status', '--porcelain').stdout };
  }

  return { tmp, reg, settings, results, check, base, lane };
}

export function finish(results, tmp, code) {
  for (const l of results) console.log(l);
  const fails = results.filter((l) => l.startsWith('FAIL')).length;
  console.log(`\n${results.length - fails}/${results.length} passed`);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(code ?? (fails ? 1 : 0));
}
