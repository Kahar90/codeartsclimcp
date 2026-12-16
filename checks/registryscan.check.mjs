import './lib/offline.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-scans-'));
const reg = process.env.CA_REGISTRY = path.join(tmp, 'registry');
const plans = path.join(reg, 'plans');
try {
  fs.mkdirSync(plans, { recursive: true });
  function register(i) {
    const repo = path.join(tmp, 'p' + i), task = 'check', id = 'p' + i + '--check';
    const dir = path.join(repo, 'tasks', task + '.lane'), file = path.join(repo, 'tasks', 'plan.json');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(repo, '.git'));
    const save = (p, v) => fs.writeFileSync(p, JSON.stringify(v));
    save(path.join(reg, id + '.json'), { id, repo, task, dir });
    save(path.join(dir, 'state.json'), { result: 'done', startedAt: 100, finishedAt: 200 });
    save(path.join(plans, id + '.json'), { id, file });
    save(file, { title: id, lanes: [{ task }], status: 'done' });
  }
  for (let i = 0; i < 5; i++) register(i);
  let reads = 0, git = 0;
  const list = fs.readdirSync, spawn = cp.spawnSync;
  fs.readdirSync = (p, ...a) => { if (p === reg || p === plans) reads++; return list(p, ...a); };
  cp.spawnSync = (cmd, ...a) => { if (cmd === 'git') git++; return spawn(cmd, ...a); };
  syncBuiltinESMExports();
  const { cmdStatus, closedPlanLanes } = await import('../runner/commands.mjs');
  const { cmdPlan } = await import('../runner/plan.mjs');
  const { withRegistrySnapshot, lanesSnapshot } = await import('../runner/common.mjs');
  const log = console.log;
  let data;
  console.log = s => { data = JSON.parse(s); };
  for (const fn of [() => cmdStatus(['--all', '--json']), () => cmdPlan(['list', '--json'])]) {
    reads = git = 0;
    await fn();
    assert.equal(data.length, 5);
    assert.ok(reads <= 2, 'registry reads ' + reads);
    assert.equal(git, 0);
  }
  // Closed-plan membership is read fresh by the next command when a plan changes.
  assert.ok(closedPlanLanes().has('p0--check'));
  const planFile = path.join(tmp, 'p0', 'tasks', 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify({ title: 'p0--check', lanes: [{ task: 'check' }], status: 'running' }));
  const future = new Date(Date.now() + 2000); fs.utimesSync(planFile, future, future);
  assert.equal(closedPlanLanes().has('p0--check'), false);
  // A lane and plan registered after a previous scan show up on the next command.
  register(5);
  for (const fn of [() => cmdStatus(['--all', '--json']), () => cmdPlan(['list', '--json'])]) {
    reads = git = 0;
    await fn();
    assert.equal(data.length, 6);
    assert.ok(reads <= 2, 'fresh registry reads ' + reads);
    assert.equal(git, 0);
  }
  // A throwing callback restores the outer scope; reads inside a scope stay cached.
  assert.throws(() => withRegistrySnapshot(() => { lanesSnapshot(); throw new Error('boom'); }), /boom/);
  const before = reads;
  const a = lanesSnapshot(), b = lanesSnapshot();
  assert.notEqual(a, b);
  assert.equal(reads - before, 2);
  withRegistrySnapshot(() => { assert.equal(lanesSnapshot(), lanesSnapshot()); });
  // Plain status keeps the laneRow columns (compact tokens), never an object in the tokens column.
  const lines = [];
  console.log = s => { lines.push(String(s)); };
  cmdStatus(['--all']);
  assert.ok(!lines.join('\n').includes('[object Object]'), 'plain status prints compact tokens');
  console.log = log;
  log('PASS one registry scan per command, fresh reads across commands, no Git for ordinary repositories');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
