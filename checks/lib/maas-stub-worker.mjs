// The local stub checks/lib/offline.mjs starts. /openai/v1/models lists every model in runner/common.mjs;
// /release/package.json and /release/CHANGELOG.md serve this checkout's files, so the update check
// (CA_UPDATE_URL) finds no newer release. Anything else answers 404. It runs in a worker thread and posts
// its port through workerData.shared.
import fs from 'node:fs';
import http from 'node:http';
import { workerData } from 'node:worker_threads';

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && /\/models\/?$/.test(req.url.split('?')[0])) {
    const { MAAS_MODELS } = await import('../../runner/common.mjs');
    const ids = [...new Set(Object.entries(MAAS_MODELS).flatMap(([k, v]) => [k, v.id].filter(Boolean)))];
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }));
  }
  const rel = req.url.match(/^\/release\/(package\.json|CHANGELOG\.md)$/);
  if (req.method === 'GET' && rel) {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end(fs.readFileSync(new URL(`../../${rel[1]}`, import.meta.url)));
  }
  res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}');
});
server.listen(0, '127.0.0.1', () => {
  Atomics.store(workerData.shared, 0, server.address().port);
  Atomics.notify(workerData.shared, 0);
});
