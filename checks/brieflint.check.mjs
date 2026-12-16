// Contract check for the brief lint (runner/brieflint.mjs, pure): a "do not touch" rule protects only
// the paths its own clause names, never the allow-list earlier on the same line ("Only touch a, b. Do
// not touch c"). Found leading the 0.9.0 lanes: an allow-list line made brief-check warn about every
// allowed file.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = []; const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 300) : ''}`);
const { lintBrief, protectedClauses } = await import(pathToFileURL(path.join(ROOT, 'runner', 'brieflint.mjs')).href);
const files = {
  'runner/state.mjs': 'export const a = 1;\n',
  'runner/view.mjs': "import { a } from './state.mjs';\n",
  'runner/plan.mjs': "import { a } from './state.mjs';\n",
  'checks/state.check.mjs': "import '../runner/state.mjs';\n",
};
const lint = (brief) => lintBrief({ repo: '.', briefText: brief, listFiles: () => Object.keys(files), readFile: (f) => files[f] });
const prot = (ws) => ws.filter((w) => w.kind === 'protected-dependent').map((w) => w.file).sort();

check('protectedClauses keeps only the clause after the phrase', protectedClauses('Only touch runner/view.mjs. Do not touch runner/plan.mjs or the html.') === 'Do not touch runner/plan.mjs or the html.');
check('protectedClauses keeps dotted paths inside the clause', /runner\/plan\.mjs/.test(protectedClauses('Never edit runner/plan.mjs, checks/state.check.mjs')));

let ws = lint('Only touch runner/state.mjs and runner/view.mjs. Do not touch runner/plan.mjs.\n1. Change `runner/state.mjs`. Commit.\n');
check('an allow-list before "do not touch" is not protected', !prot(ws).includes('runner/view.mjs'), JSON.stringify(prot(ws)));
check('the file after "do not touch" still is', prot(ws).includes('runner/plan.mjs'), JSON.stringify(prot(ws)));

ws = lint('Rules: do not edit `checks/`.\n1. Change `runner/state.mjs`. Commit.\n');
check('a protected folder still warns about its dependent', prot(ws).includes('checks/state.check.mjs'), JSON.stringify(prot(ws)));

ws = lint("Do not touch runner/plan.mjs; only touch runner/view.mjs.\n1. Change `runner/state.mjs`. Commit.\n");
check('a semicolon ends the protected clause', prot(ws).join() === 'runner/plan.mjs', JSON.stringify(prot(ws)));

const kinds = (ws) => ws.filter((w) => w.kind === 'weak-check' || w.kind === 'no-check').map((w) => w.kind);
check('a CHECK that swallows its exit code is weak', kinds(lint('1. Change `runner/state.mjs`.\nCHECK: npm test || true\n')).join() === 'weak-check');
check('a syntax-only CHECK is weak', kinds(lint('1. Change `runner/state.mjs`.\nCHECK: node --check runner/state.mjs\n')).join() === 'weak-check');
check('existence and syntax chained are still weak', kinds(lint('1. x.\nCHECK: test -f runner/state.mjs && node --check runner/state.mjs\n')).join() === 'weak-check');
check('a syntax check chained with a real test is fine', !kinds(lint('1. x.\nCHECK: node --check runner/state.mjs && node checks/state.check.mjs\n')).length);
check('a real test command is fine', !kinds(lint('1. x.\nCHECK: npm test\nCHECK: node checks/state.check.mjs\n')).length);
check('|| inside a test command is not a swallow', !kinds(lint('1. x.\nCHECK: npm test || npm run test:ci\n')).length);
check('a pipe into tail is weak', kinds(lint('1. x.\nCHECK: npm test 2>&1 | tail -20\n')).join() === 'weak-check');
check('a trailing echo after ; is weak', kinds(lint('1. x.\nCHECK: node checks/x.check.mjs; echo done\n')).join() === 'weak-check');
check('|| echo is weak', kinds(lint('1. x.\nCHECK: npm test || echo failed\n')).join() === 'weak-check');
check('a pipe into grep -v is weak', kinds(lint('1. x.\nCHECK: npm test | grep -v warning\n')).join() === 'weak-check');
check('a pipe into grep -q is fine', !kinds(lint('1. x.\nCHECK: npm test | grep -q PASS\n')).length);
check('&& echo after a test is fine', !kinds(lint('1. x.\nCHECK: npm test && echo ok\n')).length);
check('a quoted ; or | is not a separator', !kinds(lint('1. x.\nCHECK: node -e "process.exit(1); console.log(1 | 2)"\n')).length);
check('a test after ; is fine', !kinds(lint('1. x.\nCHECK: cd app; npm test\n')).length);
check('steps with no CHECK line warn once', kinds(lint('1. Change `runner/state.mjs`. Commit.\n2. More. Commit.\n')).join() === 'no-check');
check('a template placeholder CHECK is left to the lane', !kinds(lint('1. x.\nCHECK: <exact command>\n')).length);
console.log(results.join('\n'));
const bad = results.filter((x) => x.startsWith('FAIL')).length;
console.log(bad ? `${bad} FAILED` : `all ${results.length} passed`);
process.exitCode = bad ? 1 : 0;
