// Contract check for the cache-safe private lane server (laneServerEnv in runner/server.mjs). CodeArts
// rewrote earlier parts of each request on every new user message (the deferred-tools reminder moved,
// a "Memory updated" note toggled in the system prompt), so the provider's prefix cache missed. Every
// lane's private server now starts with ENABLE_TOOL_LAZY_LOADING=false and OPENCODE_MEMORY_DIR set to
// <lane dir>/memory holding status.json {"status": false}, and its config turns the title agent off.
// The check runs the pure merge, then starts the real Server against a tiny fake `codearts serve` and
// reads back the runner's own redacted CA_DUMP_ENV. No CodeArts server and no model are used.
// The lane server also cuts a bash call with no timeout at 30 s (OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS,
// the user's own value wins), and the check help tells the builder to pass 600000 to long commands.
import './lib/offline.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// runner/common.mjs reads CODEARTS_EXE once at import, so point it at node before loading the server.
const savedExe = process.env.CODEARTS_EXE;
process.env.CODEARTS_EXE = process.execPath;
const { Server, laneServerEnv } = await import('../runner/server.mjs');
const { checkHelp } = await import('../runner/briefmode.mjs');

const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 240) : ''}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-laneserver-'));

try {
  // ---- 1. the merge keeps every existing setting and adds only the title switch ----
  {
    const laneDir = path.join(tmp, 'pure.lane');
    const base = {
      provider: { maas: { options: { apiKey: 'fixture-only' } } },
      agent: { plan: { prompt: 'reviewer' }, title: { model: 'maas/small' } },
    };
    const src = { OTHER: 'kept', OPENCODE_CONFIG_CONTENT: JSON.stringify(base) };
    const snapshot = JSON.stringify(src);
    const out = laneServerEnv(src, laneDir);
    const cfg = JSON.parse(out.OPENCODE_CONFIG_CONTENT);
    check('caller env is not mutated', JSON.stringify(src) === snapshot);
    check('lazy tool loading is off', out.ENABLE_TOOL_LAZY_LOADING === 'false');
    check('memory dir is <lane dir>/memory', out.OPENCODE_MEMORY_DIR === path.join(laneDir, 'memory'));
    let st = null; try { st = JSON.parse(fs.readFileSync(path.join(laneDir, 'memory', 'status.json'), 'utf8')); } catch {}
    check('memory status.json says off', st && st.status === false, JSON.stringify(st));
    check('title agent is disabled', cfg.agent.title.disable === true);
    check('existing title settings are kept', cfg.agent.title.model === 'maas/small');
    check('provider and plan agent are kept', cfg.provider.maas.options.apiKey === 'fixture-only' && cfg.agent.plan.prompt === 'reviewer');
    check('other env is kept', out.OTHER === 'kept');
    check('a bash call with no timeout is cut at 30 s', out.OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS === '30000', out.OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS);
    check('the user\'s own bash default timeout wins', laneServerEnv({ OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS: '90000' }, laneDir).OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS === '90000');
    const help = checkHelp('work');
    check('the check help tells the builder to pass a 600000 timeout to the check helper, tests, installs and builds', /node tasks\/work\.lane\/check\.mjs/.test(help) && /timeout of 600000/.test(help) && /check helper/.test(help) && /test, install and build/.test(help) && /30 s/.test(help), help);
    const again = laneServerEnv(out, laneDir);
    check('applying it twice gives the same env', again.OPENCODE_CONFIG_CONTENT === out.OPENCODE_CONFIG_CONTENT && again.OPENCODE_MEMORY_DIR === out.OPENCODE_MEMORY_DIR);
    const bare = JSON.parse(laneServerEnv({}, laneDir).OPENCODE_CONFIG_CONTENT);
    check('no provider config: the title switch is still set', bare.agent.title.disable === true);
    let msg = ''; try { laneServerEnv({ OPENCODE_CONFIG_CONTENT: '{"apiKey":"LEAKME"' }, laneDir); } catch (e) { msg = e.message; }
    check('invalid config fails without echoing it', /not valid JSON/.test(msg) && !msg.includes('LEAKME'), msg);
  }

  // ---- 2. the real Server spawns its child with that env, and the reviewer role survives ----
  {
    const repo = path.join(tmp, 'repo'); fs.mkdirSync(repo, { recursive: true });
    const laneDir = path.join(repo, 'tasks', 'work.lane'); fs.mkdirSync(laneDir, { recursive: true });
    fs.writeFileSync(path.join(repo, 'serve'),
      "const http=require('node:http');const p=Number(process.argv[process.argv.indexOf('--port')+1]);" +
      "http.createServer((q,s)=>{s.writeHead(200,{'content-type':'application/json'});" +
      "s.end(String(q.url).endsWith('/global/health')?JSON.stringify({healthy:true,version:'fake-1'}):'{}');}).listen(p,'127.0.0.1');\n");
    const dump = path.join(tmp, 'env-dump.json');
    const keys = ['CA_DUMP_ENV', 'MAAS_API_KEY', 'CA_REVIEW_ROLE', 'OPENCODE_MEMORY_DIR', 'ENABLE_TOOL_LAZY_LOADING', 'OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS'];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    process.env.CA_DUMP_ENV = dump; process.env.MAAS_API_KEY = 'LANESERVERSECRET123';
    delete process.env.CA_REVIEW_ROLE; delete process.env.OPENCODE_MEMORY_DIR; delete process.env.ENABLE_TOOL_LAZY_LOADING; delete process.env.OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS;
    let server = null; let startErr = '';
    try {
      server = new Server(repo, path.join(laneDir, 'server.log'));
      await server.start();
    } catch (e) { startErr = String((e && e.message) || e); }
    finally {
      try { server?.stop(); } catch {}
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    check('fake server: start() succeeded', !startErr, startErr);
    let env = {}; try { env = JSON.parse(fs.readFileSync(dump, 'utf8')).env; } catch {}
    let cfg = {}; try { cfg = JSON.parse(env.OPENCODE_CONFIG_CONTENT); } catch {}
    check('fake server: spawned with lazy tool loading off', env.ENABLE_TOOL_LAZY_LOADING === 'false');
    check('fake server: spawned with the 30 s bash default timeout', env.OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS === '30000', env.OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS);
    check('fake server: spawned with the lane memory dir', env.OPENCODE_MEMORY_DIR === path.join(laneDir, 'memory'), env.OPENCODE_MEMORY_DIR);
    check('fake server: the lane memory status.json exists', fs.existsSync(path.join(laneDir, 'memory', 'status.json')));
    check('fake server: title agent disabled in the spawned config', cfg.agent?.title?.disable === true);
    check('fake server: reviewer role still on agent.plan', /reviewer/i.test(cfg.agent?.plan?.prompt || ''));
    check('fake server: provider key still redacted', cfg.provider?.maas?.options?.apiKey === '<redacted>');
  }
} catch (e) {
  check('the check ran to the end', false, (e && e.message) || e);
} finally {
  if (savedExe === undefined) delete process.env.CODEARTS_EXE; else process.env.CODEARTS_EXE = savedExe;
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  for (const line of results) console.log(line);
  const failed = results.filter((l) => l.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}
