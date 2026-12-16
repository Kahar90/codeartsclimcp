import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const commonUrl = new URL('../runner/common.mjs', import.meta.url).href;
const netwaitUrl = new URL('../runner/netwait.mjs', import.meta.url).href;
const baseEnv = {
  PATH: process.env.PATH || '',
  SystemRoot: process.env.SystemRoot || '',
  TEMP: process.env.TEMP || '',
  TMP: process.env.TMP || '',
  HOME: process.env.HOME || '',
  USERPROFILE: process.env.USERPROFILE || '',
};
function run(env, body) {
  const code = `import assert from 'node:assert/strict';\nconst { caEnv, providerEnv, providerIssue, registerModels, redactEnv } = await import(${JSON.stringify(commonUrl)});\n${body}`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    env: { ...baseEnv, ...env },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(r.status, 0, `child failed:\n${r.stdout}\n${r.stderr}`);
}

Object.assign(process.env, {
  MAAS_API_KEY: 'example-maas-only',
  CA_CUSTOM_BASE_URL: 'https://example.invalid/v1',
  CA_CUSTOM_API_KEY: 'example-custom-only',
  BUILD_MODEL: 'custom/fast-demo',
  REVIEW_MODEL: 'maas/glm-5.3',
});
const { caEnv, providerEnv, providerIssue, registerModels, redactEnv } = await import('../runner/common.mjs');
const env = caEnv();
const p = JSON.parse(env.OPENCODE_CONFIG_CONTENT).provider;
assert.ok(p.custom?.models['fast-demo']);
assert.ok(p.maas?.models['glm-5.3']);
assert.ok(p.custom.options.apiKey === process.env.CA_CUSTOM_API_KEY);
assert.ok(p.maas.options.apiKey === process.env.MAAS_API_KEY);
assert.equal(p.custom.options.baseURL, process.env.CA_CUSTOM_BASE_URL);
assert.equal(env.CUSTOM_PROVIDER_KEYS, 'maas,custom');
const redacted = JSON.stringify(redactEnv(env));
assert.ok(!redacted.includes('example-custom-only'));
assert.ok(!redacted.includes('example-maas-only'));
assert.equal(providerIssue(['custom/fast-demo', 'maas/glm-5.3']), null);

registerModels(['custom/brief-extra']);
const withBrief = JSON.parse(caEnv().OPENCODE_CONFIG_CONTENT).provider;
assert.ok(withBrief.custom.models['brief-extra']);

delete process.env.CA_CUSTOM_API_KEY;
const missingKey = providerIssue(['custom/fast-demo']);
assert.equal(missingKey?.key, 'custom');
assert.match(missingKey.message, /CA_CUSTOM_API_KEY/);
assert.throws(() => providerEnv(['custom/fast-demo']), (e) => e.key === 'custom' && /CA_CUSTOM_API_KEY/.test(e.message));

process.env.CA_CUSTOM_API_KEY = 'example-custom-only';
delete process.env.CA_CUSTOM_BASE_URL;
const missingBase = providerIssue(['custom/fast-demo']);
assert.equal(missingBase?.key, 'custom');
assert.match(missingBase.message, /CA_CUSTOM_BASE_URL/);

process.env.CA_CUSTOM_BASE_URL = 'ftp://example.invalid/v1';
const badBase = providerIssue(['custom/fast-demo']);
assert.equal(badBase?.key, 'custom');
assert.match(badBase.message, /valid http/i);
assert.equal(providerIssue(['maas/glm-5.3']), null);

run({
  MAAS_API_KEY: 'example-maas-only',
  CA_CUSTOM_BASE_URL: 'ftp://example.invalid/v1',
  CA_CUSTOM_API_KEY: 'example-custom-only',
  BUILD_MODEL: 'maas/deepseek-v4.1-flash',
  REVIEW_MODEL: 'maas/glm-5.3',
}, `
assert.equal(providerIssue(), null);
const env = caEnv();
const p = JSON.parse(env.OPENCODE_CONFIG_CONTENT).provider;
assert.equal(p.custom, undefined);
assert.equal(env.CUSTOM_PROVIDER_KEYS, 'maas');
assert.equal(providerIssue(['maas/glm-5.3']), null);
`);

run({
  MAAS_API_KEY: 'example-maas-only',
  CA_CUSTOM_BASE_URL: 'https://example.invalid/v1',
  CA_CUSTOM_API_KEY: 'example-custom-only',
  BUILD_MODEL: 'custom/only-demo',
  REVIEW_MODEL: 'custom/only-demo',
}, `
const env = caEnv();
const p = JSON.parse(env.OPENCODE_CONFIG_CONTENT).provider;
assert.ok(p.custom.models['only-demo']);
assert.equal(p.custom.options.apiKey, 'example-custom-only');
assert.equal(p.maas.options.apiKey, 'example-maas-only');
assert.equal(env.CUSTOM_PROVIDER_KEYS, 'maas,custom');
assert.equal(providerIssue(['custom/only-demo']), null);
assert.ok(!JSON.stringify(redactEnv(env)).includes('example-custom-only'));
assert.ok(!JSON.stringify(redactEnv(env)).includes('example-maas-only'));
`);

run({
  MAAS_API_KEY: 'example-maas-only',
  CA_CUSTOM_BASE_URL: 'https://example.invalid/v1',
  CA_CUSTOM_API_KEY: 'example-custom-only',
}, `
const env = providerEnv(['custom/explicit-model']);
const p = JSON.parse(env.OPENCODE_CONFIG_CONTENT).provider;
assert.ok(p.custom.models['explicit-model']);
assert.equal(p.custom.options.apiKey, 'example-custom-only');
assert.equal(p.maas.options.apiKey, 'example-maas-only');
`);

run({
  MAAS_API_KEY: 'example-maas-only',
  BUILD_MODEL: 'custom/missing-key',
  REVIEW_MODEL: 'maas/glm-5.3',
}, `
const env = caEnv();
const p = JSON.parse(env.OPENCODE_CONFIG_CONTENT).provider;
assert.equal(p.custom, undefined);
assert.ok(p.maas.models['glm-5.3']);
assert.equal(providerIssue(['custom/missing-key'])?.key, 'custom');
assert.match(providerIssue(['custom/missing-key']).message, /CA_CUSTOM_BASE_URL/);
const { defaultProbe, modelHost, modelOrigin } = await import(${JSON.stringify(netwaitUrl)});
assert.equal(modelHost('custom/missing-key'), '');
assert.equal(modelOrigin('custom/missing-key'), '');
assert.equal(await defaultProbe('custom/missing-key'), false);
`);

run({
  MAAS_API_KEY: 'example-maas-only',
  BUILD_MODEL: 'maas/deepseek-v4.1-flash',
  REVIEW_MODEL: 'maas/glm-5.3',
}, `
const env = caEnv();
const p = JSON.parse(env.OPENCODE_CONFIG_CONTENT).provider;
assert.ok(p.maas.models['deepseek-v4.1-flash']);
assert.equal(p.custom, undefined);
assert.equal(env.CUSTOM_PROVIDER_KEYS, 'maas');
`);

run({
  MAAS_API_KEY: 'example-maas-only',
  CA_CUSTOM_BASE_URL: 'https://example.invalid/v1',
  CA_CUSTOM_API_KEY: 'example-custom-only',
  BUILD_MODEL: 'custom/limit-default',
  REVIEW_MODEL: 'maas/glm-5.3',
}, `
const env = caEnv();
const p = JSON.parse(env.OPENCODE_CONFIG_CONTENT).provider;
assert.deepEqual(p.custom.models['limit-default'].limit, { context: 128000, output: 16384 });
assert.deepEqual(p.maas.models['glm-5.3'].limit, { context: 200000, output: 65536 });
`);

run({
  MAAS_API_KEY: 'example-maas-only',
  CA_CUSTOM_BASE_URL: 'https://example.invalid/v1',
  CA_CUSTOM_API_KEY: 'example-custom-only',
  CA_MODEL_CONTEXT: '400000',
  CA_MODEL_OUTPUT: '64000',
  BUILD_MODEL: 'custom/limit-set',
  REVIEW_MODEL: 'maas/glm-5.3',
}, `
const env = caEnv();
const p = JSON.parse(env.OPENCODE_CONFIG_CONTENT).provider;
assert.deepEqual(p.custom.models['limit-set'].limit, { context: 400000, output: 64000 });
assert.deepEqual(p.maas.models['glm-5.3'].limit, { context: 200000, output: 65536 });
`);

run({
  MAAS_API_KEY: 'example-maas-only',
  CA_CUSTOM_BASE_URL: 'https://example.invalid/v1',
  CA_CUSTOM_API_KEY: 'example-custom-only',
  CA_MODEL_CONTEXT: 'nope',
  CA_MODEL_OUTPUT: '0',
  BUILD_MODEL: 'custom/limit-invalid',
}, `
const env = caEnv();
const p = JSON.parse(env.OPENCODE_CONFIG_CONTENT).provider;
assert.deepEqual(p.custom.models['limit-invalid'].limit, { context: 128000, output: 16384 });
`);

run({
  MAAS_API_KEY: 'example-maas-only',
  CA_CUSTOM_BASE_URL: 'https://example.invalid/v1',
  CA_CUSTOM_API_KEY: 'example-custom-only',
  CA_MODEL_CONTEXT: '-5',
  CA_MODEL_OUTPUT: '32000',
  BUILD_MODEL: 'custom/limit-partial',
}, `
const env = caEnv();
const p = JSON.parse(env.OPENCODE_CONFIG_CONTENT).provider;
assert.deepEqual(p.custom.models['limit-partial'].limit, { context: 128000, output: 32000 });
`);

console.log('PASS custom provider contract');
