// Read only NetworkManager's active link. Never request a scan or activate a service.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { measure, options } from '../wake.mjs';

const run = promisify(execFile);
const service = 'org.freedesktop.NetworkManager';
const root = '/org/freedesktop/NetworkManager';
const missing = reason => ({ signalPct: null, rssiDbm: null, reason });

export async function readLinux(signal, invoke = run) {
  // Bound the entire sample, including hosts with many virtual interfaces.
  const timeout = AbortSignal.timeout(5000);
  const cancel = signal ? AbortSignal.any([signal, timeout]) : timeout;
  async function get(path, iface, property, type) {
    const { stdout } = await invoke('/usr/bin/busctl', [
      '--system', '--auto-start=no', '--allow-interactive-authorization=no',
      '--json=short', 'get-property', service, path, service + iface, property
    ], { shell: false, env: { LC_ALL: 'C' }, signal: cancel, maxBuffer: 65536 });
    const value = JSON.parse(stdout);
    if (value.type !== type || (type === 'u' && !Number.isInteger(value.data))) {
      throw Error('Invalid property');
    }
    return value.data;
  }

  try {
    const devices = await get(root, '', 'Devices', 'ao');
    if (!Array.isArray(devices) || devices.length > 64) return missing('UNREADABLE');
    let active;
    let wireless = false;
    for (const path of devices) {
      if (!/^\/org\/freedesktop\/NetworkManager\/Devices\/\d+$/.test(path)) return missing('UNREADABLE');
      if (await get(path, '.Device', 'DeviceType', 'u') !== 2) continue; // Wi-Fi
      wireless = true;
      if (await get(path, '.Device', 'State', 'u') !== 100) continue; // activated
      if (active) return missing('MULTIPLE_CONNECTIONS');
      active = path;
    }
    if (!active) return missing(wireless ? 'NOT_CONNECTED' : 'NO_WIFI_DEVICE');

    const current = () => get(active, '.Device.Wireless', 'ActiveAccessPoint', 'o');
    const ap = await current();
    if (!/^\/org\/freedesktop\/NetworkManager\/AccessPoint\/\d+$/.test(ap)) return missing('NOT_CONNECTED');
    const pct = await get(ap, '.AccessPoint', 'Strength', 'y');
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) return missing('UNREADABLE_SIGNAL');
    if (await current() !== ap) return missing('LINK_CHANGED');
    return { signalPct: pct, rssiDbm: null, reason: null };
  } catch {
    signal?.throwIfAborted();
    return missing('NETWORKMANAGER_UNAVAILABLE');
  }
}

class ReaderUnavailable extends Error {}

export async function linuxMain(args, { signal, read = readLinux, emit = console.log, wait } = {}) {
  let config;
  try { config = options(args); }
  catch { emit('No measurement. See ./Wake-SKYGRID.sh --help'); return 2; }
  if (config.ignored) emit('Ignored extra argument tokens: ' + config.ignored);
  let firstRow = true;
  async function sample(cancel) {
    const reading = await read(cancel);
    cancel?.throwIfAborted();
    if (firstRow && ['NETWORKMANAGER_UNAVAILABLE', 'NO_WIFI_DEVICE'].includes(reading.reason)) {
      throw new ReaderUnavailable(reading.reason);
    }
    return reading;
  }
  // measure() timestamps the probe before it emits a row. Keep terminal I/O out of that time.
  function report(line) {
    if (firstRow) {
      firstRow = false;
      emit('SKYGRID  |  Local Wi-Fi signal  |  ' + config.samples + ' samples  |  threshold ' + config.threshold + '%');
      signal?.throwIfAborted();
    }
    emit(line);
  }
  try {
    const summary = await measure(config, { signal, emit: report, wait, read: sample });
    return summary.valid === 0 ? 2 : summary.below || summary.unknown ? 1 : 0;
  } catch (error) {
    if (!(error instanceof ReaderUnavailable)) throw error;
    emit('UNKNOWN  ' + error.message + '  Run on the Linux host with Wi-Fi and NetworkManager.');
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try { process.exitCode = await linuxMain(process.argv.slice(2), { signal: stop.signal }); }
  catch { process.exitCode = stop.signal.aborted ? 130 : 2; console.error('Signal check stopped.'); }
  finally { process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
}
