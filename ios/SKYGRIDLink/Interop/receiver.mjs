// Test-only bridge for Swift XCTest. Listen only on a temporary loopback port.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import runtime from '../../../api/runtime.mjs';

const { headers, body, path, secret } = JSON.parse(readFileSync(0, 'utf8'));
assert.equal(path, '/api/agent/signals');
process.env.SKYGRID_BLE_ENABLED = '1';
process.env.SKYGRID_BLE_SECRET = secret;
const server = createServer(runtime);
server.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const result = await fetch('http://127.0.0.1:' + server.address().port + path, {
    headers, body, method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000)
  });
  assert.equal(result.status, 202);
  assert.equal(result.headers.get('x-skygrid-security'), 'fail-closed-v1');
  process.stdout.write(await result.text());
} finally {
  server.close();
  server.closeAllConnections();
}
