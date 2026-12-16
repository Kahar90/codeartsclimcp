// checks/lib/netguard.mjs: refuse and log every outbound connection to a non-loopback host from a check
// or any node process it starts (checks/lib/offline.mjs loads it through NODE_OPTIONS). tools/run-checks.mjs
// fails the run when checks/out/netguard.log has entries. CA_CHECK_NETWORK=1 turns it off.
import dc from 'node:diagnostics_channel';
import fs from 'node:fs';

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+|\[::1\])$/i;
function refuse(socket, host) {
  const log = process.env.CA_NETGUARD_LOG;
  const line = `${new Date().toISOString()} pid ${process.pid} ${host} ${process.argv.slice(1).join(' ').slice(0, 200)}\n`;
  if (log) { try { fs.appendFileSync(log, line); } catch {} }
  process.stderr.write(`netguard: refused a connection to ${host} (checks run offline; CA_CHECK_NETWORK=1 opts in)\n`);
  socket.destroy(new Error(`netguard: checks may not reach ${host}`));
}
if (process.env.CA_CHECK_NETWORK !== '1') {
  dc.subscribe('net.client.socket', ({ socket }) => {
    socket.once('lookup', (err, address, family, host) => { if (host && !LOOPBACK.test(host)) refuse(socket, host); });
    socket.once('connect', () => { const a = socket.remoteAddress; if (a && !LOOPBACK.test(a)) refuse(socket, a); });
  });
}
