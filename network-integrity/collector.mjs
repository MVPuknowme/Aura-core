import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultPorts = [135,139,445,1700,1883,2179,5040,8080,8083,8883,49664,49665,49666,49667,49668];
const number = (x, lo = 0, hi = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(x) && x >= lo && x <= hi ? x : null;
const flag = x => typeof x === 'boolean' ? x : null;
const script = fileURLToPath(new URL('collect-windows.ps1', import.meta.url));

function powershell(system, config, signal) {
  return new Promise((resolve, reject) => {
    // Supply the expectation as data on stdin. Neither the command line nor its
    // environment contains the network name or any Aura-Core credentials.
    const env = { Path: [system, win32.join(system, 'Wbem')].join(';') };
    for (const k of ['SystemRoot', 'windir', 'ProgramFiles', 'ProgramData', 'TEMP', 'TMP', 'LOCALAPPDATA', 'USERPROFILE']) {
      if (process.env[k]) env[k] = process.env[k];
    }
    const exe = win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    env.PSModulePath = win32.join(win32.dirname(exe), 'Modules');
    const child = execFile(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script],
      { windowsHide: true, maxBuffer: 16384, timeout: 15000, signal, env, cwd: system },
      (error, out) => {
        if (error) return reject(error);
        try { resolve(JSON.parse(out)); } catch { resolve({}); }
      });
    child.stdin.on('error', reject);
    child.stdin.end(Buffer.from(JSON.stringify(config)).toString('base64') + '\n');
  });
}

// Windows logs have second precision. Never count a local time twice across
// DST transitions. An unrecognized layout, unreadable file or truncated
// interval produces unknown, which is distinct from zero observed DROP rows.
export function countDrops({ header, rows, truncated }, since, until) {
  if (number(since) === null || number(until) === null || until <= since || until > 8640000000000000) return null;
  if (!/^#Fields:\s+date\s+time\s+action\s+/im.test(header)) return null;
  const format = /^#Time Format:\s*(Local|UTC)\s*$/im.exec(header)?.[1].toUpperCase();
  if (!format) return null;
  const local = format === 'LOCAL';
  if (local && new Date(since - 86400000).getTimezoneOffset() !== new Date(until + 86400000).getTimezoneOffset()) return null;
  let count = 0, covered = !truncated, last = -1;
  for (const row of rows.split(/\r?\n/)) {
    if (!row.trim() || row.startsWith('#')) continue;
    const match = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([A-Z_-]+)\s+/i.exec(row);
    if (!match) return null;
    const iso = match[1] + 'T' + match[2];
    const t = Date.parse(iso + (local ? '' : 'Z'));
    if (!Number.isFinite(t) || t < last) return null;
    const wall = new Date(t - (local ? new Date(t).getTimezoneOffset() * 60000 : 0));
    if (wall.toISOString().slice(0, 19) !== iso) return null;
    last = t;
    if (t <= since) covered = true;
    else if (t <= until && match[3].toUpperCase() === 'DROP') count++;
  }
  return covered ? count : null;
}

async function logTail(system) {
  const file = await open(win32.join(system, 'LogFiles', 'Firewall', 'pfirewall.log'), 'r');
  try {
    const { size } = await file.stat();
    async function read(offset, length) {
      const data = Buffer.alloc(length);
      const { bytesRead } = await file.read(data, 0, length, offset);
      if (bytesRead !== length) throw new Error('Log changed');
      return data.toString('utf8');
    }
    const offset = Math.max(0, size - 524288);
    const chunk = await read(offset, size - offset);
    const header = offset ? await read(0, 4096) : chunk.slice(0, 4096);
    return { header, rows: offset ? chunk.slice(chunk.indexOf('\n') + 1) : chunk, truncated: offset > 0 };
  } finally { await file.close(); }
}

// Inject only at construction time for offline tests. Unavailable sources remain null.
export function createCollector({ platform = process.platform, root = process.env.SystemRoot,
  probe = powershell, readLog = logTail } = {}) {
  return async ({ expectedSsid, expectedChannel, watchPorts = defaultPorts, sinceMs, untilMs, signal } = {}) => {
    const unknown = { signalPct:null, channel:null, ssidMatch:null, channelMatch:null, tcpListeners:null,
      udpEndpoints:null, bluetoothDevices:null, wifiDirectAdapters:null, dnsServers:null,
      firewallEnabled:null, firewallDrops:null };
    if (platform !== 'win32' || !/^[a-z]:\\/i.test(root) || signal?.aborted) return unknown;
    if (!Array.isArray(watchPorts) || !watchPorts.length || watchPorts.length > 1024 ||
        watchPorts.some(p => number(p, 1, 65535) === null)) return unknown;
    const system = win32.join(root, 'System32');
    const checkSsid = typeof expectedSsid === 'string' && /^[ -~]{1,32}$/.test(expectedSsid);
    let raw;
    try { raw = await probe(system, { expectedSsid: checkSsid ? expectedSsid : null, watchPorts }, signal); }
    catch { return unknown; }
    if (signal?.aborted || !raw || typeof raw !== 'object') return unknown;
    let firewallDrops = null;
    if (raw.firewallEnabled === true && raw.readDefaultLog === true && number(sinceMs) !== null &&
        number(untilMs) !== null && untilMs > sinceMs) {
      try { firewallDrops = countDrops(await readLog(system), sinceMs, untilMs); } catch { /* inaccessible */ }
    }
    if (signal?.aborted) return unknown;
    const channel = number(raw.channel, 1, 233);
    return {
      signalPct: number(raw.signalPct, 0, 100), channel,
      ssidMatch: checkSsid ? flag(raw.ssidMatch) : null,
      channelMatch: channel !== null && number(expectedChannel, 1, 233) !== null ? channel === expectedChannel : null,
      tcpListeners: number(raw.tcpListeners), udpEndpoints: number(raw.udpEndpoints),
      bluetoothDevices: number(raw.bluetoothDevices), wifiDirectAdapters: number(raw.wifiDirectAdapters),
      dnsServers: number(raw.dnsServers), firewallEnabled: flag(raw.firewallEnabled), firewallDrops
    };
  };
}
export const collectWindows = createCollector();
