import { setTimeout as pause } from 'node:timers/promises';
import { loadMonitorPolicy } from '../lib/network-integrity.mjs';
import { collectWindows } from './collector.mjs';
import { sealReport, persistReport } from './proof.mjs';
import { sendAdvisory } from './reporting.mjs';

const counts = ['tcpListeners','udpEndpoints','bluetoothDevices','wifiDirectAdapters','dnsServers','firewallDrops'];
const baselineFields = {
  channel: 'CHANNEL_CHANGED', tcpListeners: 'TCP_LISTENER_COUNT_CHANGED',
  udpEndpoints: 'UDP_ENDPOINT_COUNT_CHANGED', dnsServers: 'DNS_COUNT_CHANGED',
  bluetoothDevices: 'BLUETOOTH_INVENTORY_CHANGED', wifiDirectAdapters: 'WIFI_DIRECT_COUNT_CHANGED'
};
const int = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max ? x : null;
const flag = x => typeof x === 'boolean' ? x : null;

export function evaluate(raw, previous, config, at) {
  // Explicit projection. Untrusted collector fields never reach disk or the gateway.
  const s = { at, signalPct: int(raw.signalPct, 0, 100), channel: int(raw.channel, 1, 233),
    ssidMatch: config.expectedSsid ? flag(raw.ssidMatch) : null,
    channelMatch: config.expectedChannel ? flag(raw.channelMatch) : null,
    firewallEnabled: flag(raw.firewallEnabled) };
  for (const k of counts) s[k] = int(raw[k], 0, Number.MAX_SAFE_INTEGER);
  const alerts = [];
  if (s.signalPct !== null && s.signalPct < config.thresholdPct) alerts.push('WIFI_BELOW_THRESHOLD');
  if (s.channelMatch === false) alerts.push('UNEXPECTED_CHANNEL');
  if (s.ssidMatch === false) alerts.push('UNEXPECTED_NETWORK');
  if (s.firewallEnabled === false) alerts.push('FIREWALL_PROFILE_OFF');
  if (s.dnsServers === 0) alerts.push('NO_DNS_CONFIGURED');
  const degraded = alerts.length > 0;
  if (s.firewallDrops > 0) alerts.push('FIREWALL_DROPS_OBSERVED');
  for (const [k, code] of Object.entries(baselineFields)) {
    if (previous?.[k] != null && s[k] != null && s[k] !== previous[k]) alerts.push(code);
  }
  const missing = [s.signalPct, s.channel, s.firewallEnabled, ...counts.map(k => s[k])].includes(null)
    || (config.expectedChannel && s.channelMatch === null) || (config.expectedSsid && s.ssidMatch === null);
  if (missing) alerts.push('PARTIAL_VISIBILITY');
  // A blocked packet or a change in device count alone is not a connection failure.
  return { ...s, status: degraded ? 'DEGRADED' : missing ? 'UNKNOWN' : 'OK', alerts };
}

export function demoSample(index) {
  const pct = [91,87,83,75,64,51,60,72,80,89,90,92][index % 12];
  return { signalPct:pct, channel:6, ssidMatch:true, channelMatch:true, tcpListeners:1,
    udpEndpoints:2, bluetoothDevices:2, wifiDirectAdapters:1, dnsServers:2,
    firewallEnabled:true, firewallDrops:pct < 60 ? 3 : 0 };
}

export async function monitor(config, { signal, onReport, probe = collectWindows,
  wait = pause, now = Date.now, send = sendAdvisory } = {}) {
  const { mode, intervalSeconds, thresholdPct, durationSeconds, root } = config;
  const start = now();
  let previousTime = start, next = start, samples = [], count = 0, pair;
  let permit = config.permit;
  const end = durationSeconds ? start + durationSeconds * 1000 : Infinity;
  while (!signal?.aborted && now() < end) {
    const tick = now();
    if (tick < previousTime) throw Error('clock_regressed');
    const policyDigest = loadMonitorPolicy();
    const raw = mode === 'demo' ? demoSample(count) :
      await probe({ ...config.collector, expectedSsid:config.expectedSsid,
        expectedChannel:config.expectedChannel, sinceMs:previousTime, untilMs:tick, signal });
    if (signal?.aborted) break;
    previousTime = tick;
    const sample = evaluate(raw, samples.at(-1), config, new Date(tick).toISOString());
    samples = [...samples.slice(-359), sample];
    pair = sealReport({ version:1, mode, generatedAt:new Date(now()).toISOString(),
      intervalSeconds, thresholdPct, samples }, policyDigest);
    await persistReport(root, pair);
    let sharing = 'LOCAL_ONLY';
    if (permit && !signal?.aborted) {
      try { sharing = (await send(pair, permit, { signal })).decision; }
      catch { sharing = 'REPORTING_HELD'; permit = null; }
    }
    await onReport?.(pair, sharing);
    if (++count === config.maxSamples) break;
    next += intervalSeconds * 1000;
    // Never queue up probes when a slow device misses its next deadline.
    if (next < now()) next = now() + intervalSeconds * 1000;
    const delay = Math.min(next, end) - now();
    if (delay > 0 && !signal?.aborted) {
      try { await wait(delay, undefined, { signal }); }
      catch (error) { if (!signal?.aborted) throw error; }
    }
  }
  return pair;
}
