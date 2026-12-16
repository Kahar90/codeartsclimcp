// Contract check for TOKEN_BUDGET (fake CodeArts, never starts the real agent): a run that spends more
// tokens than the budget pauses like LANE_TIMEOUT (exit 5, --resume continues it) and its summary names
// the budget; without a budget the same spend finishes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-tokenbudget-')));
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 300) : ''}`);
fs.writeFileSync(path.join(tmp, 'settings.json'), '{"security":{"trustedFolders":[]}}');

function lane(name, script, extra) {
  const repo = path.join(tmp, name);
  fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
  fs.copyFileSync(path.join(root, 'checks/lib/fake-codearts.cjs'), path.join(repo, 'serve'));
  fs.writeFileSync(path.join(repo, 'fake-script.json'), JSON.stringify(script));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\n');
  fs.writeFileSync(path.join(repo, 'tasks/work.md'), '1. Write page1.html and commit.\nCHECK: node -e 0\n');
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('init', '-q'); git('add', '-A'); git('-c', 'user.name=test', '-c', 'user.email=test@local', 'commit', '-qm', 'fixture');
  const env = { ...process.env, CA_REGISTRY: path.join(tmp, 'registry'), CA_SETTINGS: path.join(tmp, 'settings.json'), CA_DASH: '0',
    CODEARTS_EXE: process.execPath, CODEARTS_CLI_AK: 'fake', CODEARTS_CLI_SK: 'fake', MAAS_API_KEY: 'fixture-only',
    STEP_REVIEW: '0', NO_REVIEW: '1', THINK_S: '0', LANE_TIMEOUT: '120', CA_TOOL_PROFILE: 'full', ...extra };
  const ca = (...args) => spawnSync(process.execPath, [path.join(root, 'runner/ca.mjs'), ...args], { cwd: repo, env, encoding: 'utf8', timeout: 90000 });
  const r = ca('lane', repo, 'work');
  let state = {}; try { state = JSON.parse(fs.readFileSync(path.join(repo, 'tasks/work.lane/state.json'), 'utf8')); } catch {}
  return { r, state, out: (r.stdout || '') + (r.stderr || '') };
}

try {
  const capped = lane('capped', ['commit:1+spend:400000+wait:20000'], { TOKEN_BUDGET: '100000' });
  check('over the budget the lane pauses with exit 5', capped.r.status === 5 && capped.state.result === 'paused', `exit ${capped.r.status} result ${capped.state.result}`);
  check('the summary names TOKEN_BUDGET and --resume', /TOKEN_BUDGET 100000/.test(capped.out) && /--resume/.test(capped.out), capped.out.split('\n').filter((l) => /paused/.test(l)).join(' | '));
  const cached = lane('cached', ['commit:1+spend:10000/400000+wait:20000'], { TOKEN_BUDGET: '100000' });
  check('cache reads do not count toward the budget', cached.r.status === 0 && cached.state.result === 'done', `exit ${cached.r.status} result ${cached.state.result}`);
  const free = lane('free', ['commit:1+spend:400000'], {});
  check('without a budget the same spend finishes', free.r.status === 0 && free.state.result === 'done', `exit ${free.r.status} result ${free.state.result}`);
} finally {
  if (path.relative(os.tmpdir(), tmp).startsWith('ca-tokenbudget-')) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
}
console.log(results.join('\n'));
const bad = results.filter((x) => x.startsWith('FAIL')).length;
console.log(bad ? `${bad} FAILED` : `all ${results.length} passed`);
process.exitCode = bad ? 1 : 0;
