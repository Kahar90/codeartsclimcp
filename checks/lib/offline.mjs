// checks/lib/offline.mjs: keep every check off the network. Import it first in each check (hygiene
// enforces that). It points MAAS_BASE_URL at a local stub MaaS whose /models lists every model the
// runner knows, so a fake lane start passes its model check without the real endpoint, and
// CA_UPDATE_URL at the stub's copy of this checkout's release files. A check that sets either itself
// still wins, since it sets it after this module runs. It also loads
// checks/lib/netguard.mjs here and, through NODE_OPTIONS, in every child node process: a connection to
// a non-loopback host is refused and logged. CA_CHECK_NETWORK=1 opts a run out of both.
//
// The stub runs in a worker thread and this module blocks until it listens: sibling imports such as
// runner/common.mjs read MAAS_BASE_URL when they load, and a top-level await would not hold them back.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import './netguard.mjs';

const LIB = path.dirname(fileURLToPath(import.meta.url));
if (process.env.CA_CHECK_NETWORK !== '1' && !process.env.CA_CHECK_OFFLINE) {
  const shared = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(new URL('./maas-stub-worker.mjs', import.meta.url), { workerData: { shared } });
  worker.unref();
  Atomics.wait(shared, 0, 0, 10000);
  const port = Atomics.load(shared, 0);
  if (port <= 0) throw new Error('checks/lib/offline.mjs: the local MaaS stub did not start');
  process.env.MAAS_BASE_URL = `http://127.0.0.1:${port}/openai/v1`;
  process.env.CA_UPDATE_URL = `http://127.0.0.1:${port}/release/`;
  process.env.CA_CHECK_OFFLINE = '1';
  process.env.CA_NETGUARD_LOG ||= path.join(LIB, '..', 'out', 'netguard.log');
  const guard = pathToFileURL(path.join(LIB, 'netguard.mjs')).href;
  if (!String(process.env.NODE_OPTIONS || '').includes(guard)) process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} --import "${guard}"`.trim();
}
