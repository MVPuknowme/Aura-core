import http from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const routes = {
  '/speak/': 'apps/speak/research',
  '/jaxons-aura/': 'apps/jaxons-aura',
  '/whisper-breaker/': 'apps/whisper-breaker'
};
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' };
const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'permissions-policy': 'microphone=(), camera=(), geolocation=(), bluetooth=()'
};

export function createResearchServer({ root = repositoryRoot } = {}) {
  return http.createServer(async (req, res) => {
    const send = (status, content = '', type = 'text/plain; charset=utf-8', extra = {}) => {
      res.writeHead(status, { ...headers, 'content-type': type, ...extra });
      res.end(req.method === 'HEAD' ? undefined : content);
    };
    if (!['GET', 'HEAD'].includes(req.method)) { send(405, 'Method not allowed', undefined, { allow: 'GET, HEAD' }); return; }
    let pathname;
    try {
      pathname = decodeURIComponent((req.url || '/').split(/[?#]/, 1)[0]);
      if (!pathname.startsWith('/') || /[\\\0]/.test(pathname) || pathname.split('/').some((part) => part === '.' || part === '..')) throw new Error('Invalid path');
    } catch { send(400, 'Invalid request path'); return; }
    if (pathname === '/health') {
      send(200, JSON.stringify({ ok: true, app: 'speak-research-workspaces', liveAuthorization: 'not-configured', processing: 'local-preview' }), 'application/json; charset=utf-8');
      return;
    }
    if (Object.keys(routes).includes(`${pathname}/`)) { send(308, '', undefined, { location: `${pathname}/` }); return; }
    let mount;
    let relative;
    if (pathname === '/') { mount = 'apps/speak-suite'; relative = 'index.html'; }
    else {
      const prefix = Object.keys(routes).find((candidate) => pathname.startsWith(candidate));
      if (!prefix) { send(404, 'Not found'); return; }
      mount = routes[prefix]; relative = pathname.slice(prefix.length) || 'index.html';
    }
    if (relative.split('/').some((part) => part.startsWith('.')) || relative.includes('.test.') || !mime[extname(relative)]) { send(404, 'Not found'); return; }
    try {
      const directory = await realpath(resolve(root, mount));
      const file = await realpath(resolve(directory, relative));
      if (!file.startsWith(directory + sep) || !(await stat(file)).isFile()) { send(404, 'Not found'); return; }
      send(200, await readFile(file), mime[extname(file)]);
    } catch { send(404, 'Not found'); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 8091);
  const host = process.env.HOST || '127.0.0.1';
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer from 0 to 65535.');
  const server = createResearchServer();
  server.listen(port, host, () => console.log(`Speak workspaces: http://${host}:${server.address().port}`));
  server.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
  process.on('SIGTERM', () => server.close());
  process.on('SIGINT', () => server.close());
}
