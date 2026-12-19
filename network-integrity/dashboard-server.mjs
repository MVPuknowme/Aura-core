import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';

export async function serveDashboard(latest, port = 0) {
  const html = await readFile(new URL('dashboard.html', import.meta.url));
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const host = '127.0.0.1:' + server.address().port;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)
        || ['cross-site','same-site'].includes(req.headers['sec-fetch-site'])) {
      res.writeHead(403); return res.end();
    }
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8' }); return res.end(html);
    }
    if (req.url === '/report.json') {
      const value = latest();
      if (!value) { res.writeHead(503); return res.end(); }
      const data = JSON.stringify(value);
      res.writeHead(200, { 'Content-Type':'application/json', 'Content-Length':Buffer.byteLength(data) });
      return res.end(data);
    }
    res.writeHead(404); res.end();
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
