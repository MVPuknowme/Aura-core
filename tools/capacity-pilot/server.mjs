import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { catalog, plan } from './lib/capacity.mjs';

import { markets, marketSession } from './lib/market.mjs';

const routes = new Map(
  [
    ['/markets.html', ['web/markets.html', 'text/html']],
    ['/markets.js', ['web/markets.js', 'text/javascript']],
    ['/markets.css', ['web/markets.css', 'text/css']],
    ['/', ['web/index.html', 'text/html']],
    ['/app.js', ['web/app.js', 'text/javascript']],
    ['/style.css', ['web/style.css', 'text/css']],
    ['/openapi.json', ['openapi.json', 'application/json']],
  ].map(([url, [path, type]]) => [url, [readFileSync(new URL(path, import.meta.url)), type]]),
);
const maxBytes = 4096;
export function createPilot() {
  const translate = marketSession();
  const server = createServer(
    { maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 },
    async (req, res) => {
      const headers = {
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
      };
      function send(code, data, type = 'application/json') {
        res.writeHead(code, { ...headers, 'content-type': type + '; charset=utf-8' });
        res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
      }
      const host = '127.0.0.1:' + server.address()?.port;
      if (
        req.socket.remoteAddress !== '127.0.0.1' ||
        req.headers.host !== host ||
        (req.headers.origin !== undefined && req.headers.origin !== 'http://' + host) ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])
      )
        return send(403, { error: 'Local use only' });
      if (req.method === 'GET' && routes.has(req.url)) return send(200, ...routes.get(req.url));
      if (req.method === 'GET' && req.url === '/api/v1/catalog') return send(200, catalog());
      if (req.method === 'GET' && req.url === '/api/v1/markets') return send(200, markets());
      if (!['/api/v1/plan', '/api/v1/translate'].includes(req.url))
        return send(404, { error: 'Unknown route' });
      if (req.method !== 'POST') return send(405, { error: 'POST required' });
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
        return send(415, { error: 'JSON required' });
      if (Number(req.headers['content-length'] ?? 0) > maxBytes)
        return send(413, { error: 'Input too large' });
      try {
        let bytes = 0;
        const chunks = [];
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > maxBytes) return send(413, { error: 'Input too large' });
          chunks.push(chunk);
        }
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        send(200, req.url === '/api/v1/translate' ? translate(input) : plan(input));
      } catch {
        if (!res.headersSent) send(400, { error: 'Invalid pilot request' });
      }
    },
  );
  server.setTimeout(8000, (socket) => socket.destroy());
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createPilot();
  server.on('error', () => {
    console.error('Cannot bind the local pilot to 127.0.0.1 on port 3010.');
    process.exitCode = 1;
  });
  server.listen(3010, '127.0.0.1', () =>
    console.log('Open http://127.0.0.1:3010/ on this computer. Stop with Ctrl+C.'),
  );
}
