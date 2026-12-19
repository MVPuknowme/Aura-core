// Local, one-shot Wi-Fi quality check. No receiver, device activation or telemetry.
import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const missing = reason => ({signalPct:null, rssiDbm:null, reason});
const usage = 'node .\\wake.mjs --now [--samples 10] [--interval 2] [--threshold 70]';

export function options(args) {
  const config = {samples:10, interval:2, threshold:70, ignored:0};
  const bounds = new Map([['samples',60],['interval',30],['threshold',100]]);
  const seen = new Set();
  for (let i=0; i<args.length; i++) {
    const arg = args[i];
    if (arg === '--') { config.ignored += args.length-i-1; break; }
    if (arg === '--now') { seen.add('now'); continue; }
    const match = /^--(samples|interval|threshold)(?:=(.*))?$/.exec(arg);
    if (!match) { config.ignored++; continue; }
    const key = match[1], value = match[2] ?? args[++i];
    if (seen.has(key) || !/^[1-9][0-9]{0,2}$/.test(value) || Number(value)>bounds.get(key))
      throw Error('invalid measurement option');
    config[key] = Number(value);
    seen.add(key);
  }
  if (!seen.has('now')) throw Error('select --now explicitly');
  return config;
}

// Inspect a single connected interface. Never return identifiers or the native text.
export function extractQuality(raw) {
  if (typeof raw !== 'string' || raw.length > 65536) return missing('UNREADABLE');
  const blocks = raw.replaceAll('\r','').split(/^[ \t]*Name[ \t]*:/gmi).slice(1);
  if (!blocks.length) return missing('NO_INTERFACE_OR_UNSUPPORTED_LANGUAGE');
  const connected = [];
  for (const block of blocks) {
    const states = [...block.matchAll(/^[ \t]*State[ \t]*:[ \t]*([^\n]*)$/gmi)];
    if (states.length !== 1) return missing('AMBIGUOUS_INTERFACE');
    if (states[0][1].trim().toLowerCase() === 'connected') connected.push(block);
  }
  if (!connected.length) return missing('NOT_CONNECTED');
  if (connected.length !== 1) return missing('MULTIPLE_CONNECTIONS');
  const fields = key => connected[0].split('\n')
    .filter(line => line.split(':',1)[0].trim().toLowerCase() === key && line.includes(':'))
    .map(line => line.slice(line.indexOf(':')+1).trim());
  const quality = fields('signal'), rssi = fields('rssi');
  const match = quality.length === 1 && /^(100|[1-9]?[0-9])[ \t]*%$/.exec(quality[0]);
  if (!match) return missing('UNREADABLE_SIGNAL');
  const dbm = rssi.length === 1 && /^(-[1-9][0-9]{0,2})(?:\s*dBm)?$/i.exec(rssi[0]);
  return {signalPct:Number(match[1]),rssiDbm:dbm && Number(dbm[1]) >= -127 ? Number(dbm[1]) : null,reason:null};
}

export async function readWindows(signal, {platform=process.platform, root=process.env.SystemRoot, invoke=runFile} = {}) {
  if (platform !== 'win32' || !/^[A-Za-z]:\\Windows$/i.test(root ?? '')) return missing('WINDOWS_UNAVAILABLE');
  const system = win32.join(root,'System32');
  try {
    const {stdout} = await invoke(win32.join(system,'netsh.exe'),['wlan','show','interfaces'],{
      cwd:system, env:{SystemRoot:root,windir:root,Path:system}, shell:false,
      windowsHide:true, timeout:5000, maxBuffer:65536, encoding:'utf8', signal
    });
    return extractQuality(stdout);
  } catch {
    signal?.throwIfAborted();
    return missing('READ_UNAVAILABLE');
  }
}

export async function measure(config,{read=readWindows,wait=sleep,emit=console.log,signal}={}) {
  const values = [];
  let first = null, below = 0;
  const start = performance.now();
  for (let i=0; i<config.samples; i++) {
    signal?.throwIfAborted();
    const sample = await read(signal);
    signal?.throwIfAborted();
    const elapsed = ((performance.now()-start)/1000).toFixed(1);
    const prefix = '+' + elapsed + 's  ' + (i+1) + '/' + config.samples;
    if (sample.signalPct === null) {
      emit(prefix + '  UNKNOWN  ' + sample.reason);
    } else {
      const pct = sample.signalPct, weak = pct < config.threshold;
      if (first === null) first = elapsed;
      values.push(pct);
      if (weak) below++;
      const rssi = sample.rssiDbm === null ? '' : '  ' + sample.rssiDbm + ' dBm';
      emit(prefix + '  ' + pct + '%' + rssi + (weak ? '  BELOW THRESHOLD' : '  OK'));
    }
    if (i+1 < config.samples) await wait(config.interval*1000,undefined,{signal});
  }
  const summary = {valid:values.length,unknown:config.samples-values.length,below,
    min:null,mean:null,max:null,firstSeconds:first===null ? null : Number(first)};
  if (!values.length) {
    emit('UNKNOWN  No usable reading. Check Wi-Fi connection, local permissions and interface language.');
    return summary;
  }
  summary.min = Math.min(...values);
  summary.mean = Number((values.reduce((a,b)=>a+b,0)/values.length).toFixed(1));
  summary.max = Math.max(...values);
  emit('Signal  min ' + summary.min + '%  mean ' + summary.mean + '%  max ' + summary.max +
    '%  |  below ' + config.threshold + '%  ' + below + '/' + values.length +
    '  |  unknown ' + summary.unknown + '  |  first reading +' + first + 's');
  return summary;
}

export async function main(args,{platform=process.platform,emit=console.log,read,wait,signal}={}) {
  let config;
  try { config = options(args); }
  catch { emit('No measurement. ' + usage); return 2; }
  if (config.ignored) emit('Ignored extra argument tokens: ' + config.ignored);
  if (platform !== 'win32') { emit('UNKNOWN  A Windows Wi-Fi interface is required.'); return 2; }
  emit('SKYGRID  |  Local Wi-Fi signal  |  ' + config.samples + ' samples  |  threshold ' + config.threshold + '%');
  const summary = await measure(config,{read,wait,emit,signal});
  return summary.valid === 0 ? 2 : summary.below || summary.unknown ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.once('SIGINT',cancel);
  process.once('SIGTERM',cancel);
  try { process.exitCode = await main(process.argv.slice(2),{signal:stop.signal}); }
  catch { process.exitCode = stop.signal.aborted ? 130 : 2; console.error('Signal check stopped.'); }
  finally { process.off('SIGINT',cancel); process.off('SIGTERM',cancel); }
}
