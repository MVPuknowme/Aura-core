import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { localRouteChecks } from '../scripts/wifi-routes.mjs';
import { makeReceipt, verifyReceipt } from '../scripts/mesh-receipt.mjs';
import { meshAccess, wifiHandler } from '../scripts/skygrid-wifi.mjs';
import { checkPath, linkOptions, linkPath, meshNode, readKey } from '../scripts/skygrid-mesh.mjs';

const [a, b, c] = ['192.168.40.10', '192.168.40.11', '192.168.40.12'];
const adapter = address => ({ wifi: [{ address, netmask: '255.255.255.0', internal: false, family: 'IPv4' }] });

test('PowerShell .ps and .ps1 launchers agree and forward the mesh command', () => {
  const ps = readFileSync('scripts/start-skygrid-wifi.ps', 'utf8');
  assert.equal(ps, readFileSync('scripts/start-skygrid-wifi.ps1', 'utf8'));
  assert.match(ps, /'--mesh-link', \$peer/);
  assert.match(ps, /'--mesh-key-file', \$keyPath/);
  assert.match(ps, /& \$nodePath @nodeArgs/);
});

test('generate an exclusive group key, never overwrite or print it', t => {
  const dir = mkdtempSync(join(tmpdir(), 'sg-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'a new folder', 'test.key');
  const gen = () => spawnSync(process.execPath, ['scripts/skygrid-wifi.mjs', '--new-mesh-key', path], { encoding: 'utf8' });
  const first = gen();
  assert.equal(first.status, 0, first.stderr);
  const key = readKey(path);
  assert.equal(key.length, 32);
  assert.ok(!first.stdout.includes(key.toString('hex')));
  assert.equal(gen().status, 1);
  assert.deepEqual(readKey(path), key);
  writeFileSync(path, 'short');
  assert.throws(() => readKey(path));
});

test('require a bounded explicit list of different unicast neighbors on this adapter', () => {
  const key = ['--mesh-key-file', 'group.key'];
  assert.deepEqual(linkOptions([]).peers, []);
  assert.deepEqual(linkOptions([...key, '--mesh-link', b, '--mesh-link', c]).peers, [b, c]);
  for (const args of [key, ['--mesh-link', b], [...key, '--mesh-link', b, '--mesh-link', b],
    [...key, '--mesh-link', 'example.org'], [...key, '--mesh-link', 'http://10.0.0.1'],
    [...key, ...Array.from({length: 9}, (_, i) => ['--mesh-link', '10.0.0.' + (i+1)]).flat()]]) {
    assert.throws(() => linkOptions(args));
  }
  for (const peer of [a, '192.168.40.0', '192.168.40.255', '192.168.41.1', '8.8.8.8', '127.0.0.1']) {
    assert.throws(() => meshAccess(a, [peer], adapter(a)));
  }
  assert.throws(() => meshAccess('127.0.0.1', [a], {}));
  assert.throws(() => meshAccess(a, [b], { ...adapter(a), other: adapter(b).wifi }));
});

// The HTTP connections are real loopback sockets. Only the LAN address/port
// mapping is simulated. No Wi-Fi adapter or external destinations are used.
async function group(t, specs) {
  let clock = Date.now();
  const ports = new Map(), nodes = new Map(), sent = [], endpoints = [];
  const secret = randomBytes(32);
  const logs = [], unhealthy = new Set(), reports = new Map(), responses = [];
  t.after(() => {
    for (const node of nodes.values()) node.stop();
    for (const endpoint of endpoints) { endpoint.close(); endpoint.closeAllConnections(); }
  });
  for (const [address, peers, key = secret] of specs) {
    const request = (options, receive) => {
      const dest = options.host;
      assert.equal(options.localAddress, address);
      assert.equal(options.port, 3000);
      assert.ok([linkPath, checkPath].includes(options.path));
      sent.push({ address, dest, path: options.path, headers: options.headers });
      return get({ ...options, host: '127.0.0.1', localAddress: '127.0.0.1', port: ports.get(dest),
        headers: { ...options.headers, host: dest + ':3000', 'test-src': address } }, response => {
        responses.push({ from: dest, to: address, code: response.statusCode, signal: response.headers['x-skygrid-availability'] });
        receive(response);
      });
    };
    reports.set(address, []);
    const node = meshNode({ address, peers, key, request, now: () => clock,
      log: msg => logs.push(msg), onReport: proof => reports.get(address).push(proof),
      selfCheck: () => !unhealthy.has(address) && localRouteChecks() });
    nodes.set(address, node);
    const serve = wifiHandler(address, meshAccess(address, peers, adapter(address)), node);
    const endpoint = createServer((req, res) => serve({
      method: req.method, url: req.url, headers: req.headers, socket: { remoteAddress: req.headers['test-src'] }
    }, res));
    endpoints.push(endpoint);
    await new Promise((ready, reject) => endpoint.once('error', reject).listen(0, '127.0.0.1', ready));
    ports.set(address, endpoint.address().port);
  }
  return { nodes, ports, logs, sent, unhealthy, reports, responses, advance: ms => { clock += ms; } };
}

test('three peers form reciprocal links, reject replays and expire stale state', async t => {
  const { nodes, ports, sent, advance, logs } = await group(t, [[a, [b, c]], [b, [a, c]], [c, [a, b]]]);
  await nodes.get(a).tick();
  assert.equal(nodes.get(a).status(b), 'WAITING');
  await Promise.all([nodes.get(b).tick(), nodes.get(c).tick()]);
  for (const [local, node] of nodes) for (const peer of nodes.keys()) {
    if (local !== peer) assert.equal(node.status(peer), 'LINKED');
  }
  assert.equal(sent.length, 6);
  const { address, dest, headers } = sent[0];
  const replay = await new Promise((resolve, reject) => get({
    host: '127.0.0.1', port: ports.get(dest), path: linkPath,
    headers: { ...headers, host: dest + ':3000', 'test-src': address }
  }, res => { res.resume(); resolve(res.statusCode); }).once('error', reject));
  assert.equal(replay, 403);
  advance(31000);
  assert.equal(nodes.get(a).status(b), 'OFFLINE');
  await Promise.all([...nodes.values()].map(node => node.tick()));
  assert.equal(nodes.get(a).status(b), 'LINKED');
  nodes.get(b).stop();
  await nodes.get(a).tick();
  assert.equal(nodes.get(a).status(b), 'OFFLINE');
  assert.equal(nodes.get(b).status(a), 'STOPPED');
  assert.equal(nodes.get(a).status(c), 'LINKED');
  assert.ok(logs.filter(line => !line.startsWith('SKYGRID route ')).every(line => /^SKYGRID mesh [0-9.]+ (WAITING|LINKED|OFFLINE|STOPPED)$/.test(line)));
});

test('wrong key and missing reciprocal approval never produce LINKED', async t => {
  const { nodes, logs } = await group(t, [[a, [b, c]], [b, [a], randomBytes(32)], [c, [b]]]);
  await Promise.all([...nodes.values()].map(node => node.tick()));
  assert.equal(nodes.get(a).status(b), 'WAITING');
  assert.equal(nodes.get(a).status(c), 'WAITING');
  assert.equal(nodes.get(b).status(a), 'WAITING');
  assert.ok(!logs.some(line => line.endsWith('LINKED')));
});

test('default Wi-Fi mode leaves mesh disabled', async () => {
  const handler = wifiHandler(a, meshAccess(a, [b], adapter(a)));
  const res = { writeHead(code) { this.statusCode = code; }, end() {} };
  await handler({ socket: { remoteAddress: b }, headers: { host: a + ':3000' }, method: 'GET', url: linkPath }, res);
  assert.equal(res.statusCode, 404);
});

async function step(group) {
  group.advance(1000);
  await Promise.all([...group.nodes.values()].map(node => node.tick()));
  return group.reports.get(a).at(-1);
}

test('only mutually approved peers receive availability after three successful checks', async t => {
  const g = await group(t, [[a, [b]], [b, [a]], [c, [a], randomBytes(32)]]);
  for (let i = 0; i < 3; i++) {
    assert.equal((await step(g)).selected_peer, null);
    assert.ok(!g.responses.some(r => r.signal === 'ready'));
  }
  const proof = await step(g);
  assert.equal(proof.event, 'SELECT');
  assert.equal(proof.selected_peer, 'peer-1');
  assert.ok(g.responses.some(r => r.from === a && r.to === b && r.signal === 'ready'));
  const denied = g.responses.filter(r => r.to === c);
  assert.equal(denied.length, 4);
  assert.ok(denied.every(r => r.code === 403 && r.signal === undefined));
  assert.ok(!g.sent.some(r => r.dest === c));
  const { headers } = g.sent[0];
  const result = await new Promise((resolve, reject) => get({
    host: '127.0.0.1', port: g.ports.get(b), path: checkPath,
    headers: { ...headers, host: b + ':3000', 'test-src': a }
  }, res => { res.resume(); resolve(res); }).once('error', reject));
  assert.equal(result.statusCode, 403);
  assert.equal(result.headers['x-skygrid-availability'], undefined);
});

test('the next authenticated continuity check moves to the approved backup, then holds on total loss', async t => {
  const g = await group(t, [[a, [b, c]], [b, [a]], [c, [a]]]);
  for (let i = 0; i < 5; i++) await step(g);
  const history = g.reports.get(a);
  assert.equal(history.at(-1).check_peer, 'peer-1');
  assert.equal(history.at(-1).check_passed, true);
  g.nodes.get(b).stop();
  const remap = await step(g);
  assert.equal(remap.event, 'REMAP');
  assert.equal(remap.check_passed, false);
  assert.equal(remap.previous_peer, 'peer-1');
  assert.equal(remap.selected_peer, 'peer-2');
  const backup = await step(g);
  assert.equal(backup.check_peer, 'peer-2');
  assert.equal(backup.check_passed, true);
  assert.deepEqual(g.sent.filter(r => r.address === a && r.path === checkPath).map(r => r.dest), [b, b, c]);
  g.nodes.get(c).stop();
  const lost = await step(g);
  assert.equal(lost.event, 'LINK_LOST');
  assert.equal(lost.selected_peer, null);
  assert.equal(lost.check_passed, false);
  const hold = await step(g);
  assert.equal(hold.event, 'HOLD');
  assert.equal(hold.check_peer, null);
  assert.equal(hold.check_passed, null);
  const receipt = makeReceipt({ ...hold, history, environment: 'loopback fixture with synthetic addresses and clock' });
  assert.ok(verifyReceipt(receipt));
  assert.doesNotMatch(JSON.stringify(receipt), /192\.168|x-skygrid-|mesh\.key/);
  // Explicit operator drill only. Standard CI creates no persistent output.
  if (process.argv.length === 4 && process.argv[2] === '--save-drill') {
    writeFileSync(process.argv[3], JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  }
  t.diagnostic('Observations ' + history.map(item => item.event).join(' '));
});

test('one failed route suspends eligibility immediately and 95 percent delivery uses at most 32 samples', async t => {
  const g = await group(t, [[a, [b]], [b, [a]]]);
  for (let i = 0; i < 32; i++) await step(g);
  g.unhealthy.add(b);
  const failed = await step(g);
  assert.equal(failed.event, 'LINK_LOST');
  assert.equal(failed.peers[0].successes, 31);
  assert.equal(failed.peers[0].eligible, false);
  assert.equal(g.responses.findLast(r => r.from === b).signal, 'wait');
  g.unhealthy.delete(b);
  assert.equal((await step(g)).event, 'SELECT');
  g.unhealthy.add(b);
  await step(g);
  g.unhealthy.delete(b);
  const recovering = await step(g);
  assert.equal(recovering.peers[0].samples, 32);
  assert.equal(recovering.peers[0].successes, 30);
  assert.equal(recovering.peers[0].eligible, false);
  assert.equal(recovering.selected_peer, null);
  g.advance(31_000);
  const reset = await step(g);
  assert.equal(reset.peers[0].samples, 1);
  assert.equal(reset.selected_peer, null);
});

test('a changed availability signal or missing response proof cannot select a peer', async () => {
  for (const signal of ['ready', 'wait', 'unexpected']) {
    const request = (_, receive) => {
      receive({ statusCode: 204, headers: { 'x-skygrid-routes': 'pass', 'x-skygrid-availability': signal },
        destroy() {}, resume() {} });
      return { once() {} };
    };
    const node = meshNode({ address: a, peers: [b], key: randomBytes(32), request, log() {} });
    const result = await node.tick();
    assert.equal(result.peers[0].successes, 0);
    assert.equal(result.selected_peer, null);
    node.stop();
  }
});

test('a late start can qualify without treating earlier misses as successful', async t => {
  const g = await group(t, [[a, [b]], [b, [a]]]);
  g.unhealthy.add(b);
  for (let i = 0; i < 4; i++) await step(g);
  g.unhealthy.delete(b);
  for (let i = 0; i < 4; i++) await step(g);
  const last = g.reports.get(a).at(-1);
  assert.equal(last.selected_peer, 'peer-1');
  assert.equal(last.peers[0].attempts, 8);
  assert.equal(last.peers[0].startup_misses, 4);
  assert.equal(last.peers[0].samples, 4);
  assert.equal(last.peers[0].successes, 4);
});

if (process.platform === 'win32') {
  test('PowerShell forwards only private Wi-Fi peers with mock adapters and a local argument capture', t => {
    const dir = mkdtempSync(join(tmpdir(), 'sg mock '));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = 'start-skygrid-wifi.ps1';
    writeFileSync(join(dir, file), readFileSync('scripts/' + file));
    writeFileSync(join(dir, 'skygrid-wifi.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)));');
    const fixture = join(dir, 'test key');
    writeFileSync(fixture, 'argument fixture only');
    const run = category => spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      function Get-NetAdapter { [pscustomobject]@{ InterfaceType=71; Status='Up'; InterfaceIndex=4; Name='Wi-Fi' } }
      function Get-NetConnectionProfile { [pscustomobject]@{ InterfaceIndex=4; NetworkCategory='${category}' } }
      function Get-NetIPAddress { [pscustomobject]@{ InterfaceIndex=4; IPAddress='${a}'; SkipAsSource=$false } }
      & './${file}' -MeshLink '${b}','${c}' -MeshKeyFile './test key'
      exit $LASTEXITCODE
    `], { cwd: dir, encoding: 'utf8', timeout: 15000 });
    const result = run('Private');
    assert.equal(result.status, 0, result.stderr);
    // The Windows runner can expose its temp directory via an 8.3 alias.
    // Compare the resolved file while preserving exact flag and peer checks.
    const args = JSON.parse(result.stdout.trim());
    args[2] = realpathSync.native(args[2]);
    assert.deepEqual(args, [a, '--mesh-key-file', realpathSync.native(fixture),
      '--mesh-link', b, '--mesh-link', c]);
    const denied = run('Public');
    assert.notEqual(denied.status, 0);
    assert.equal(denied.stdout.trim(), '');
  });
}
