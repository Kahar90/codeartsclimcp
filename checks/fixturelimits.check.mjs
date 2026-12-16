import { run } from './lib/pool.mjs';

const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 260) : ''}`);

const parentEnv = { ...process.env, CODEARTS_EXE: process.execPath, BUILD_MODEL: 'huaweicloud-maas/GLM-5.2' };
delete parentEnv.CA_MAX_LANES_PER_MODEL;
const fake = await run(process.execPath, ['-p', 'process.env.CA_MAX_LANES_PER_MODEL'], { env: parentEnv, timeout: 30000 });
check('fake workers default CA_MAX_LANES_PER_MODEL to off', fake.status === 0 && fake.stdout.trim() === 'off', fake.stdout + fake.stderr);
check('run does not mutate the parent env object', !Object.prototype.hasOwnProperty.call(parentEnv, 'CA_MAX_LANES_PER_MODEL'), JSON.stringify(parentEnv.CA_MAX_LANES_PER_MODEL));

const explicitEnv = { ...parentEnv, CA_MAX_LANES_PER_MODEL: 'maas/glm-5.3=2' };
const explicit = await run(process.execPath, ['-p', 'process.env.CA_MAX_LANES_PER_MODEL'], { env: explicitEnv, timeout: 30000 });
check('explicit CA_MAX_LANES_PER_MODEL is respected', explicit.status === 0 && explicit.stdout.trim() === 'maas/glm-5.3=2', explicit.stdout + explicit.stderr);
check('run does not mutate the explicit env object', explicitEnv.CA_MAX_LANES_PER_MODEL === 'maas/glm-5.3=2');

for (const l of results) console.log(l);
const fails = results.filter((l) => l.startsWith('FAIL')).length;
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
