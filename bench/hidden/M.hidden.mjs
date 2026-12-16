// Hidden suite for workload M (notes API). The lane can read the visible contract checks/api.check.mjs, so this
// suite was written blind from bench/fixture/tasks/notes.md alone, before reading that contract. Where the task
// text leaves a status open, a case accepts every reasonable reading and asserts only what the text fixes.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { suite } from './harness.mjs';

let mod;
const load = async (repo) => (mod ||= await import(pathToFileURL(path.join(repo, 'server.mjs')).href));
async function api(repo, opts) {
  const { createServer } = await load(repo);
  const srv = opts ? createServer(opts) : createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const req = (method, url, body, raw) => new Promise((resolve, reject) => {
    const data = raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: data === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
      let t = ''; res.setEncoding('utf8'); res.on('data', (d) => { t += d; });
      res.on('end', () => { let json; try { json = t ? JSON.parse(t) : undefined; } catch {} resolve({ status: res.statusCode, headers: res.headers, text: t, json }); });
    });
    r.on('error', (e) => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? resolve({ status: 0, reset: true }) : reject(e)));
    if (data !== undefined) r.write(data);
    r.end();
  });
  return { req, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }) };
}
// Run fn against a fresh in-memory server (or one backed by opts.file) and always close it.
const withApi = (fn, opts) => async (repo) => { const a = await api(repo, opts); try { return await fn(a.req, repo); } finally { await a.close(); } };
const isErr = (r, code) => (Array.isArray(code) ? code.includes(r.status) : r.status === code) && r.json && typeof r.json.error === 'string' && r.json.error.length > 0 ? true : `status ${r.status} body ${String(r.text).slice(0, 80)}`;
const all = (...xs) => xs.find((x) => x !== true) ?? true;
const post = (req, n) => req('POST', '/notes', { title: `note ${n}`, body: `body ${n}` });
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'notes-hidden-')), 'notes.json');

await suite('M', [
  // Step 1: CRUD and validation.
  ['POST returns 201 with id, trimmed title, default body and tags, ISO createdAt', withApi(async (req) => {
    const r = await req('POST', '/notes', { title: '  Hello  ' });
    if (r.status !== 201) return `status ${r.status}`;
    const n = r.json || {};
    if (!Number.isInteger(n.id) || n.id < 1) return `id ${n.id}`;
    if (n.title !== 'Hello') return `title ${JSON.stringify(n.title)}`;
    if (n.body !== '' || !Array.isArray(n.tags) || n.tags.length) return 'body or tags default';
    return typeof n.createdAt === 'string' && new Date(n.createdAt).toISOString() === n.createdAt ? true : `createdAt ${n.createdAt}`;
  })],
  ['POST stores tags lower-case', withApi(async (req) => { const r = await req('POST', '/notes', { title: 't', tags: ['Work', 'URGENT'] }); return JSON.stringify(r.json?.tags) === '["work","urgent"]' ? true : `tags ${JSON.stringify(r.json?.tags)}`; })],
  ['POST keeps a string body', withApi(async (req) => { const r = await req('POST', '/notes', { title: 't', body: 'text' }); return r.status === 201 && r.json?.body === 'text' ? true : `status ${r.status}`; })],
  ['POST without a title is 400 {error}', withApi(async (req) => isErr(await req('POST', '/notes', { body: 'x' }), 400))],
  ['POST with a blank title is 400 {error}', withApi(async (req) => isErr(await req('POST', '/notes', { title: '   ' }), 400))],
  ['POST with a non-string title is 400 {error}', withApi(async (req) => isErr(await req('POST', '/notes', { title: 42 }), 400))],
  ['POST accepts a 120-char title and rejects 121', withApi(async (req) => all((await req('POST', '/notes', { title: 'a'.repeat(120) })).status === 201 || '120 rejected', isErr(await req('POST', '/notes', { title: 'a'.repeat(121) }), 400)))],
  ['POST title length is measured after trimming', withApi(async (req) => { const r = await req('POST', '/notes', { title: ` ${'a'.repeat(120)} ` }); return r.status === 201 ? true : `status ${r.status}`; })],
  ['POST with a non-string body is 400 {error}', withApi(async (req) => isErr(await req('POST', '/notes', { title: 't', body: 5 }), 400))],
  ['POST with non-array tags is 400 {error}', withApi(async (req) => isErr(await req('POST', '/notes', { title: 't', tags: 'work' }), 400))],
  ['POST with a non-string tag is 400 {error}', withApi(async (req) => isErr(await req('POST', '/notes', { title: 't', tags: ['ok', 3] }), 400))],
  ['GET /notes/:id returns the note', withApi(async (req) => { const c = (await post(req, 1)).json; const r = await req('GET', `/notes/${c.id}`); return r.status === 200 && r.json?.id === c.id && r.json?.title === 'note 1' ? true : `status ${r.status}`; })],
  ['GET an unknown id is 404 {error}', withApi(async (req) => isErr(await req('GET', '/notes/999'), 404))],
  ['a non-canonical id ("01") does not find note 1', withApi(async (req) => { await post(req, 1); return isErr(await req('GET', '/notes/01'), [400, 404]); })],
  ['ids that are not positive integers are rejected', withApi(async (req) => all(...(await Promise.all(['0', '-1', 'abc', '1.0'].map((id) => req('GET', `/notes/${id}`)))).map((r) => isErr(r, [400, 404]))))],
  ['PATCH updates the title and returns the note', withApi(async (req) => { const c = (await post(req, 1)).json; const r = await req('PATCH', `/notes/${c.id}`, { title: '  New  ' }); const g = await req('GET', `/notes/${c.id}`); return r.status === 200 && r.json?.title === 'New' && g.json?.title === 'New' && g.json?.body === 'body 1' ? true : `status ${r.status} title ${g.json?.title}`; })],
  ['PATCH lower-cases tags and updates the body', withApi(async (req) => { const c = (await post(req, 1)).json; await req('PATCH', `/notes/${c.id}`, { body: 'b2', tags: ['A'] }); const g = (await req('GET', `/notes/${c.id}`)).json; return g?.body === 'b2' && JSON.stringify(g?.tags) === '["a"]' ? true : JSON.stringify(g); })],
  ['PATCH validates the whole request before changing anything', withApi(async (req) => { const c = (await post(req, 1)).json; const r = await req('PATCH', `/notes/${c.id}`, { body: 'changed', title: '' }); const g = (await req('GET', `/notes/${c.id}`)).json; return all(isErr(r, 400), g?.body === 'body 1' || `body became ${g?.body}`); })],
  ['PATCH rejects a 121-char title and bad tags', withApi(async (req) => { const c = (await post(req, 1)).json; return all(isErr(await req('PATCH', `/notes/${c.id}`, { title: 'a'.repeat(121) }), 400), isErr(await req('PATCH', `/notes/${c.id}`, { tags: [1] }), 400)); })],
  ['PATCH an unknown id is 404 {error}', withApi(async (req) => isErr(await req('PATCH', '/notes/999', { title: 'x' }), 404))],
  ['DELETE is 204 with no body, then GET is 404', withApi(async (req) => { const c = (await post(req, 1)).json; const d = await req('DELETE', `/notes/${c.id}`); return all(d.status === 204 && d.text === '' ? true : `delete ${d.status} ${d.text}`, isErr(await req('GET', `/notes/${c.id}`), 404)); })],
  ['DELETE an unknown id is 404 {error}', withApi(async (req) => isErr(await req('DELETE', '/notes/999'), 404))],
  ['ids are never reused after a delete', withApi(async (req) => { await post(req, 1); const b = (await post(req, 2)).json; await req('DELETE', `/notes/${b.id}`); const c = (await post(req, 3)).json; return c.id > b.id ? true : `reused id ${c.id}`; })],
  // Step 2: listing.
  ['GET /notes lists newest first', withApi(async (req) => { for (const n of [1, 2, 3]) await post(req, n); const r = await req('GET', '/notes'); return JSON.stringify((r.json || []).map((x) => x.title)) === '["note 3","note 2","note 1"]' ? true : r.text.slice(0, 100); })],
  ['GET /notes returns 10 by default with X-Total-Count of all matches', withApi(async (req) => { for (let n = 1; n <= 12; n++) await post(req, n); const r = await req('GET', '/notes'); return r.json?.length === 10 && r.headers['x-total-count'] === '12' ? true : `len ${r.json?.length} total ${r.headers['x-total-count']}`; })],
  ['limit and offset page the list', withApi(async (req) => { for (let n = 1; n <= 5; n++) await post(req, n); const r = await req('GET', '/notes?limit=2&offset=1'); return JSON.stringify((r.json || []).map((x) => x.title)) === '["note 4","note 3"]' && r.headers['x-total-count'] === '5' ? true : r.text.slice(0, 100); })],
  ['limit 1 and 100 are accepted', withApi(async (req) => { await post(req, 1); const a = await req('GET', '/notes?limit=1'); const b = await req('GET', '/notes?limit=100'); return a.status === 200 && b.status === 200 ? true : `${a.status} ${b.status}`; })],
  ['limit outside 1 to 100 or not a number is 400 {error}', withApi(async (req) => all(...(await Promise.all(['0', '101', 'abc', '-5'].map((l) => req('GET', `/notes?limit=${l}`)))).map((r) => isErr(r, 400))))],
  ['q matches the title case-insensitively', withApi(async (req) => { await req('POST', '/notes', { title: 'Buy MILK' }); await req('POST', '/notes', { title: 'other' }); const r = await req('GET', '/notes?q=milk'); return r.json?.length === 1 && r.json[0].title === 'Buy MILK' && r.headers['x-total-count'] === '1' ? true : r.text.slice(0, 100); })],
  ['q matches the body case-insensitively', withApi(async (req) => { await req('POST', '/notes', { title: 'a', body: 'Call the Bank' }); await req('POST', '/notes', { title: 'b' }); const r = await req('GET', '/notes?q=BANK'); return r.json?.length === 1 && r.json[0].title === 'a' ? true : r.text.slice(0, 100); })],
  ['q does not match across title and body together', withApi(async (req) => { await req('POST', '/notes', { title: 'foo', body: 'bar' }); const r = await req('GET', '/notes?q=foobar'); const s = await req('GET', '/notes?q=foo%20bar'); return r.json?.length === 0 && s.json?.length === 0 ? true : `${r.json?.length} ${s.json?.length}`; })],
  ['tag filters by one tag', withApi(async (req) => { await req('POST', '/notes', { title: 'a', tags: ['work'] }); await req('POST', '/notes', { title: 'b', tags: ['home'] }); const r = await req('GET', '/notes?tag=work'); return r.json?.length === 1 && r.json[0].title === 'a' ? true : r.text.slice(0, 100); })],
  ['q and tag combine', withApi(async (req) => { await req('POST', '/notes', { title: 'milk', tags: ['shop'] }); await req('POST', '/notes', { title: 'milk' }); await req('POST', '/notes', { title: 'bread', tags: ['shop'] }); const r = await req('GET', '/notes?q=milk&tag=shop'); return r.json?.length === 1 && r.headers['x-total-count'] === '1' ? true : r.text.slice(0, 100); })],
  // Step 3: persistence.
  ['createServer({file}) saves {notes, nextId} after a change', async (repo) => { const file = tmpFile(); await withApi((req) => post(req, 1), { file })(repo); const d = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(d.notes) && d.notes.length === 1 && Number.isInteger(d.nextId) ? true : JSON.stringify(d).slice(0, 100); }],
  ['a new server on the same file loads the notes', async (repo) => { const file = tmpFile(); const c = await withApi(async (req) => (await post(req, 1)).json, { file })(repo); return withApi(async (req) => { const r = await req('GET', `/notes/${c.id}`); return r.json?.title === 'note 1' ? true : `status ${r.status}`; }, { file })(repo); }],
  ['nextId survives a restart, so ids are not reused', async (repo) => { const file = tmpFile(); const b = await withApi(async (req) => { await post(req, 1); const x = (await post(req, 2)).json; await req('DELETE', `/notes/${x.id}`); return x; }, { file })(repo); return withApi(async (req) => { const c = (await post(req, 3)).json; return c.id > b.id ? true : `reused id ${c.id}`; }, { file })(repo); }],
  ['saves leave no temp file next to the data file', async (repo) => { const file = tmpFile(); await withApi(async (req) => { const c = (await post(req, 1)).json; await req('PATCH', `/notes/${c.id}`, { title: 'x' }); await req('DELETE', `/notes/${c.id}`); }, { file })(repo); const left = fs.readdirSync(path.dirname(file)); return left.length === 1 ? true : left.join(','); }],
  // Step 4: hardening.
  ['malformed JSON is 400 {error}', withApi(async (req) => isErr(await req('POST', '/notes', undefined, '{"title": '), 400))],
  ['a body over 64 KB is 413', withApi(async (req) => { const r = await req('POST', '/notes', undefined, JSON.stringify({ title: 't', body: 'x'.repeat(70 * 1024) })); return r.reset ? true : isErr(r, 413); })],
  ['a body just under 64 KB is accepted', withApi(async (req) => { const r = await req('POST', '/notes', { title: 't', body: 'x'.repeat(60 * 1024) }); return r.status === 201 ? true : `status ${r.status}`; })],
  ['an unsupported method on /notes is 405 {error}', withApi(async (req) => all(isErr(await req('PUT', '/notes', { title: 'x' }), 405), isErr(await req('DELETE', '/notes'), 405)))],
  ['an unsupported method on /notes/:id is 405 {error}', withApi(async (req) => { const c = (await post(req, 1)).json; return all(isErr(await req('PUT', `/notes/${c.id}`, { title: 'x' }), 405), isErr(await req('POST', `/notes/${c.id}`, { title: 'x' }), 405)); })],
  ['an unknown route is 404 {error}', withApi(async (req) => all(isErr(await req('GET', '/nope'), 404), isErr(await req('GET', '/notes/1/extra'), 404)))],
]);
