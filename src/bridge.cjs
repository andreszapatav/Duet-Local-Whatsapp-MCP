const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { secretEqual } = require('./policy.cjs');

async function startBridge(file, dispatch) {
  const token = crypto.randomBytes(32).toString('hex');
  const server = http.createServer(async (req, res) => {
    const respond = (code, value) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
    // No browser access, CORS, arbitrary host names, URL tokens, or public binding.
    if (req.headers.origin || !/^127\.0\.0\.1:\d+$/.test(req.headers.host || '') || !secretEqual(req.headers.authorization, `Bearer ${token}`)) return respond(403, { error: 'Forbidden' });
    if (req.method !== 'POST' || req.url !== '/tool' || !req.headers['content-type']?.startsWith('application/json')) return respond(404, { error: 'Not found' });
    let body = '', tooLarge = false;
    req.on('data', chunk => { body += chunk; if (body.length > 1048576) { tooLarge = true; req.destroy(); } });
    req.on('end', async () => {
      if (tooLarge) return;
      let gone = false; res.on('close', () => { if (!res.writableEnded) gone = true; });
      try { const data = JSON.parse(body); respond(200, { result: await dispatch(data.tool, data.args || {}, () => gone) }); }
      catch (err) { respond(400, { error: String(err.message).slice(0, 1000), ...(err.details ? { details: err.details } : {}) }); }
    });
  });
  server.requestTimeout = 120000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  fs.writeFileSync(file, JSON.stringify({ port: server.address().port, token, pid: process.pid }), { mode: 0o600 });
  return { close: async () => { fs.rmSync(file, { force: true }); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}
module.exports = { startBridge };
