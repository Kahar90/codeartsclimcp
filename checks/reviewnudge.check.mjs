// A stalled reviewer must receive its review continuation, never builder check/commit instructions.
import './lib/offline.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-reviewnudge-')));
const repo = path.join(tmp, 'work');
fs.mkdirSync(path.join(repo, 'tasks'), { recursive: true });
fs.copyFileSync(path.join(root, 'checks/lib/fake-codearts.cjs'), path.join(repo, 'serve'));
fs.writeFileSync(path.join(repo, 'fake-script.json'), '["ok"]');
fs.writeFileSync(path.join(repo, '.gitignore'), 'fake-*.log\n');
fs.writeFileSync(path.join(repo, 'tasks/work.md'), 'Exercise normal final review without speculative numbered-step eligibility.\nCHECK: node -e 0\n');
fs.writeFileSync(path.join(tmp, 'settings.json'), '{"security":{"trustedFolders":[]}}');
const g = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
g('init', '-q');
g('add', '-A');
g('-c', 'user.name=t', '-c', 'user.email=t@local', 'commit', '-qm', 'fixture');
const env = { ...process.env, CA_REGISTRY: path.join(tmp, 'registry'), CA_SETTINGS: path.join(tmp, 'settings.json'), CA_DASH: '0', CODEARTS_EXE: process.execPath, CODEARTS_CLI_AK: 'fake', CODEARTS_CLI_SK: 'fake', STEP_REVIEW: '0', NO_REVIEW: '0', THINK_S: '1', FAKE_REVIEW_MS: '15000', LANE_TIMEOUT: '60', CA_TOOL_PROFILE: 'full' };
const ca = (...a) => spawnSync(process.execPath, [path.join(root, 'runner/ca.mjs'), ...a], { cwd: repo, env, encoding: 'utf8', timeout: 25000 });
const prompts = () => { try { return fs.readFileSync(path.join(repo, 'fake-prompts.log'), 'utf8').trim().split('\n').map(s => JSON.parse(s)).filter(p => p.agent === 'plan') } catch { return [] } };

try {
  assert.equal(ca('lane', repo, 'work', '--detach').status, 0);
  const end = Date.now() + 20000;
  while (Date.now() < end && prompts().length < 2) await new Promise(r => setTimeout(r, 100));
  const p = prompts();
  assert.ok(p.length >= 2, 'watchdog resumed the stalled review');
  assert.match(p[1].text, /Finish the review/, 'review watchdog must use the supplied read-only review continuation');
  assert.equal(p[1].sid, p[0].sid, 'review resumes in its existing session');
  console.log('PASS review watchdog preserves its review role and session');
} finally {
  ca('stop', 'work--work');
  await new Promise(r => setTimeout(r, 2000));
  if (path.relative(os.tmpdir(), tmp).startsWith('ca-reviewnudge-')) try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
