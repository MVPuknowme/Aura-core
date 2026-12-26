import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createResearchServer } from '../scripts/speak-research-server.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'speak-preview-'));
  const files = {
    'apps/speak-suite/index.html': '<h1>Communication workspaces</h1>',
    'apps/speak/research/index.html': '<h1>Speak preview</h1>',
    'apps/speak/research/session.mjs': 'export const source = "synthetic";',
    'apps/speak/research/session.test.mjs': 'private test fixture',
    'apps/jaxons-aura/index.html': '<h1>Jaxon workspace</h1>',
    'apps/whisper-breaker/index.html': '<h1>Emergency workspace</h1>',
    '.env': 'DO_NOT_SERVE_PRIVATE_DATA'
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  }
  await symlink(join(root, '.env'), join(root, 'apps/speak/research/leak.mjs'));
  const server = createResearchServer({ root });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(root, { recursive: true, force: true }); });
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test('serves separate workspaces and never grants activation in its health result', async (t) => {
  const { url } = await fixture(t);
  for (const [path, text] of [['/', 'Communication workspaces'], ['/speak/', 'Speak preview'], ['/jaxons-aura/', 'Jaxon workspace'], ['/whisper-breaker/', 'Emergency workspace']]) {
    const result = await fetch(url + path);
    assert.equal(result.status, 200);
    assert.match(await result.text(), new RegExp(text));
  }
  const health = await (await fetch(url + '/health')).json();
  assert.equal(health.liveAuthorization, 'not-configured');
});

test('blocks traversal, private files, test fixtures, symlinks and malformed encoding', async (t) => {
  const { server, url } = await fixture(t);
  for (const path of ['/.env', '/speak/session.test.mjs', '/speak/leak.mjs', '/unknown/']) {
    const response = await fetch(url + path);
    assert.equal(response.status, 404, path);
    assert.equal((await response.text()).includes('DO_NOT_SERVE'), false);
  }
  for (const path of ['/speak/../.env', '/speak/%2e%2e/.env', '/speak/%5c..%5c.env', '/speak/%00', '/speak/%GG']) {
    const status = await new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port: server.address().port, path }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    assert.equal(status, 400, path);
  }
});

test('uses restrictive browser permissions, correct module MIME, HEAD and method handling', async (t) => {
  const { url } = await fixture(t);
  const module = await fetch(url + '/speak/session.mjs');
  assert.match(module.headers.get('content-type'), /javascript/);
  assert.match(module.headers.get('content-security-policy'), /connect-src 'none'/);
  assert.match(module.headers.get('permissions-policy'), /microphone=\(\)/);
  assert.equal(module.headers.get('cache-control'), 'no-store');
  const head = await fetch(url + '/speak/', { method: 'HEAD' });
  assert.equal(head.status, 200); assert.equal(await head.text(), '');
  assert.equal((await fetch(url + '/speak/', { method: 'POST' })).status, 405);
});
