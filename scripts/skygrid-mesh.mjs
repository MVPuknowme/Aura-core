// Application-level presence only. No traffic forwarding or route changes.
import { localRouteChecks } from './wifi-routes.mjs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Agent, get } from 'node:http';
import { isIPv4 } from 'node:net';

export const linkPath = '/mesh/v1/link';
const period = 10000;
const skew = 30000;
const maxPeers = 8;

export function newKey(file) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, randomBytes(32), { mode: 0o600, flag: 'wx' });
}

export function readKey(file) {
  const info = statSync(file);
  if (!info.isFile() || info.size !== 32) throw new Error('Expected a dedicated 32-byte mesh key file.');
  const key = readFileSync(file);
  if (key.length !== 32) throw new Error('Invalid mesh key length.');
  return key;
}

export function linkOptions(args) {
  let keyFile;
  const peers = [];
  for (let n = 0; n < args.length; n += 2) {
    const flag = args[n], value = args[n + 1];
    if (!value || value.startsWith('--')) throw new Error('Missing mesh option value.');
    if (flag === '--mesh-key-file' && !keyFile) keyFile = value;
    else if (flag === '--mesh-link' && isIPv4(value)) peers.push(value);
    else throw new Error('Use --mesh-key-file with --mesh-link and one numeric IPv4 address per peer.');
  }
  if (args.length && (!keyFile || !peers.length || peers.length > maxPeers || new Set(peers).size !== peers.length)) {
    throw new Error('Select a key file and 1 to 8 distinct mesh peers.');
  }
  return { keyFile, peers };
}

// Every observation is a response to a fresh signed challenge. The latest
// failure disqualifies a peer even when the rolling delivery rate is high.
const windowMs = 15 * 60 * 1000;
const maxSamples = 32;
const minSamples = 3;
const fresh = (stamp, at) => stamp !== null && stamp <= at && at - stamp < period * 3;

function summary(record, at) {
  const recent = record.samples.filter(s => s.at <= at && at - s.at < windowMs);
  const ok = recent.filter(s => s.ok);
  const latency = ok.map(s => s.ms).sort((a, b) => a - b);
  const eligible = record.state === 'LINKED' && fresh(record.outbound, at) &&
    fresh(record.inbound, at) && record.inboundCount >= minSamples &&
    recent.at(-1)?.ok === true && ok.length >= minSamples && ok.length * 100 >= recent.length * 95;
  return {
    id: record.id, state: record.state, attempts: record.attempts, startup_misses: record.misses,
    samples: recent.length, successes: ok.length,
    median_ms: latency.length ? latency[Math.floor((latency.length - 1) / 2)] : null,
    eligible, peer_announced: eligible && record.ready
  };
}

// Both machines must approve each other and hold the same dedicated group key.
// The selected peer receives the continuity check. Other peers receive probes.
// An availability signal travels only in an authenticated unicast response.
export const checkPath = '/mesh/v1/check';
export function meshNode({ address, peers, key, request = get, now = Date.now,
  log = console.log, onReport = () => {}, selfCheck = localRouteChecks, onError = () => {} }) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
  const states = new Map(peers.map((peer, i) => [peer, {
    id: 'peer-' + (i + 1), inbound: null, inboundCount: 0, outbound: null,
    attempts: 0, misses: 0, seen: new Map(), state: 'WAITING', samples: [], ready: false
  }]));
  let timer, running = false, stopped = false, busy = false;
  let round = 0, selected = null;

  function mac(...fields) {
    return createHmac('sha256', key)
      .update(['skygrid-mesh-v1', ...fields].join('\n')).digest('hex');
  }
  function valid(actual, expected) {
    return typeof actual === 'string' && /^[0-9a-f]{64}$/.test(actual) &&
      timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
  }
  function update(peer) {
    const record = states.get(peer);
    const at = now();
    const linked = fresh(record.inbound, at) && fresh(record.outbound, at);
    const next = stopped ? 'STOPPED' : linked ? 'LINKED' : record.state === 'WAITING' ? 'WAITING' : 'OFFLINE';
    if (next !== record.state) {
      record.state = next;
      log('SKYGRID mesh ' + peer + ' ' + next);
    }
    return next;
  }

  function accept(req, res) {
    const peer = req.socket.remoteAddress;
    const record = states.get(peer);
    const challenge = req.headers['x-skygrid-challenge'];
    const deny = () => { res.writeHead(403, { 'cache-control': 'no-store' }); res.end(); };
    if (stopped || !record || req.method !== 'GET' || ![linkPath, checkPath].includes(req.url) ||
        typeof challenge !== 'string' || !/^\d{13}\.[0-9a-f]{32}$/.test(challenge) ||
        req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0) return deny();
    const stamp = Number(challenge.slice(0, 13));
    const time = now();
    if (Math.abs(time - stamp) > skew ||
        !valid(req.headers['x-skygrid-proof'], mac('request', peer, address, req.url, challenge))) return deny();
    for (const [prior, end] of record.seen) if (end < time) record.seen.delete(prior);
    if (record.seen.has(challenge) || record.seen.size >= 64) return deny();
    record.seen.set(challenge, stamp + skew);
    if (!fresh(record.inbound, time)) record.inboundCount = 0;
    record.inbound = time;
    record.inboundCount++;
    update(peer);
    const healthy = selfCheck() ? 'pass' : 'fail';
    const signal = healthy === 'pass' && summary(record, time).eligible ? 'ready' : 'wait';
    res.writeHead(204, {
      'cache-control': 'no-store', 'x-skygrid-availability': signal, 'x-skygrid-routes': healthy,
      'x-skygrid-ack': mac('ack', address, peer, req.url, challenge, healthy, signal)
    });
    res.end();
  }

  async function heartbeat(peer, record, path) {
    const started = now();
    if (record.samples.length && !fresh(record.samples.at(-1).at, started)) record.samples = [];
    const challenge = started + '.' + randomBytes(16).toString('hex');
    const options = {
      host: peer, port: 3000, localAddress: address, path, agent,
      signal: AbortSignal.timeout(3000), maxHeaderSize: 4096,
      headers: { 'x-skygrid-challenge': challenge, 'x-skygrid-proof': mac('request', address, peer, path, challenge) }
    };
    let result = null;
    try {
      result = await new Promise((resolve, reject) => {
        const call = request(options, response => {
          const signal = response.headers['x-skygrid-availability'];
          const healthy = response.headers['x-skygrid-routes'];
          const success = response.statusCode === 204 && ['ready', 'wait'].includes(signal) &&
            healthy === 'pass' && valid(response.headers['x-skygrid-ack'],
              mac('ack', peer, address, path, challenge, healthy, signal));
          if (success) response.resume();
          else response.destroy();
          resolve(success ? signal : null);
        });
        call.once('error', reject);
      });
    } catch { /* A timeout or connection error is a failed observation. */ }
    if (stopped) return;
    const at = now();
    const ok = result !== null && at >= started && at - started <= 3000;
    record.outbound = ok ? at : null;
    record.ready = ok && result === 'ready';
    record.attempts++;
    // Count startup misses separately so late-starting peers can qualify.
    if (!ok && !record.samples.length) record.misses++;
    else record.samples.push({ at, ok, ms: at - started });
    if (record.samples.length > maxSamples) record.samples.shift();
    update(peer);
    return ok;
  }

  function report(event, prior, checked, passed, localPass) {
    const proof = {
      event, tick: round, previous_peer: prior, selected_peer: selected,
      check_peer: checked, check_passed: passed, local_routes_passed: localPass,
      scope: 'application-continuity-only', mesh_path_verified: false, production_failover: false,
      peers: [...states.values()].map(record => summary(record, now()))
    };
    onReport(proof);
    return proof;
  }

  async function tick() {
    if (stopped || busy) return;
    busy = true;
    try {
      const prior = selected;
      const records = [...states.values()];
      for (const peer of peers) update(peer);
      const primary = records.findIndex(r => r.id === prior && summary(r, now()).peer_announced);
      const localPass = selfCheck();
      const checked = localPass && primary >= 0 ? prior : null;
      const results = await Promise.all([...states].map(([peer, record]) =>
        heartbeat(peer, record, checked === record.id ? checkPath : linkPath)));
      if (stopped) return;
      round++;
      for (const peer of peers) update(peer);
      const candidates = localPass ? records.filter(r => summary(r, now()).peer_announced) : [];
      selected = candidates.find(r => r.id === prior)?.id ?? candidates[0]?.id ?? null;
      const event = selected === prior ? (selected ? 'CHECK' : 'HOLD') :
        (!selected ? 'LINK_LOST' : prior ? 'REMAP' : 'SELECT');
      if (round === 1 || prior !== selected) log('SKYGRID route ' + event + ' ' + (selected ?? 'HOLD'));
      return report(event, prior, checked, checked ? results[primary] : null, localPass);
    } finally { busy = false; }
  }

  function start() {
    if (stopped || running) return;
    running = true;
    for (const peer of peers) log('SKYGRID mesh ' + peer + ' WAITING');
    const run = async () => {
      try {
        await tick();
        if (!stopped) timer = setTimeout(run, round < 6 ? 1000 : period);
      } catch (error) { onError(error); }
    };
    void run();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    agent.destroy();
    for (const peer of peers) update(peer);
    const prior = selected;
    selected = null;
    if (round > 0) report('STOP', prior, null, null, null);
  }
  return { start, stop, tick, accept, status: update };
}
