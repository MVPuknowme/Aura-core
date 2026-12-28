import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readFile, mkdtemp, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { loadMonitorPolicy, sha256 } from '../lib/network-integrity.mjs';
import { verifyReport } from './proof.mjs';
import { grant } from './reporting.mjs';
import { monitor } from './monitor.mjs';
import { serveDashboard } from './dashboard-server.mjs';

const { values: flags } = parseArgs({ options: {
  demo:{type:'boolean'}, windows:{type:'boolean'}, open:{type:'boolean'}, serve:{type:'boolean'},
  output:{type:'string'}, samples:{type:'string'}, duration:{type:'string'}, interval:{type:'string'},
  threshold:{type:'string'}, channel:{type:'string'}, share:{type:'string'}, minutes:{type:'string'},
  verify:{type:'string'}, help:{type:'boolean'}
} });
function number(key, min, max, defaultValue) {
  if (flags[key] === undefined) return defaultValue;
  const value = Number(flags[key]);
  if (!Number.isInteger(value) || value < min || value > max) throw Error('Invalid --' + key);
  return value;
}

async function main() {
  if (flags.help || !Object.keys(flags).length) {
    console.log('Choose --demo or --windows. Add --serve for a private dashboard. Stop with Ctrl+C.\n' +
      'Optional --interval 10 --duration 180 --threshold 70 --channel 6 --output <private session folder>\n' +
      'Check a saved session with --verify <session folder>. See the README for opt-in reporting.');
    return;
  }
  if (Number(process.versions.node.split('.')[0]) !== 24) throw Error('Use Node.js 24.x.');
  if (flags.verify) {
    const base = join(flags.verify,'artifacts','pnpk');
    const proof = await readFile(join(base,'proofs','network-integrity.json'));
    const pkg = JSON.parse(await readFile(join(base,'packages','network-integrity.pnpk'),'utf8'));
    if (!verifyReport(JSON.parse(proof), pkg, loadMonitorPolicy()) || pkg.proof_sha256 !== sha256(proof)) {
      throw Error('Proof verification failed.');
    }
    console.log('Verified local PNPK report and policy digest. Unsigned. ' + pkg.receipt_id);
    return;
  }
  if (!!flags.demo === !!flags.windows) throw Error('Choose exactly one of --demo or --windows.');
  if (flags.windows && process.platform !== 'win32') throw Error('Windows is required. Use --demo for synthetic data.');
  if ((flags.share !== undefined) !== (flags.minutes !== undefined)) throw Error('Specify both --share and --minutes.');
  const expectedSsid = process.env.SKYGRID_EXPECTED_SSID || undefined;
  if (expectedSsid && !/^[ -~]{1,32}$/.test(expectedSsid)) throw Error('Expected SSID requires 1-32 printable ASCII characters.');
  const config = { mode:flags.demo?'demo':'windows', thresholdPct:number('threshold',1,100,70),
    intervalSeconds:number('interval',1,3600,10), maxSamples:number('samples',1,1000000),
    durationSeconds:number('duration',0,86400,0), expectedSsid, expectedChannel:number('channel',1,233),
    permit:flags.share === undefined ? null : grant(flags.share,number('minutes',1,15)) };
  loadMonitorPolicy();
  const parent = join(process.env.LOCALAPPDATA || homedir(), '.skygrid','network-integrity');
  if (flags.output) config.root = resolve(flags.output);
  else {
    await mkdir(parent, { recursive:true, mode:0o700 });
    config.root = await mkdtemp(join(parent,'session-'));
  }
  console.log('SKYGRID Network Integrity Monitor | ' + (flags.demo?'SYNTHETIC DEMO':'WINDOWS READ ONLY'));
  console.log('Session folder ' + config.root);
  if (config.permit) console.log('Status reporting enabled until ' + config.permit.consentUntil + ' to ' + config.permit.origin);
  else console.log('Local only. Status sharing is off.');
  console.log('Press Ctrl+C to stop.');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  let server, latest;
  try {
    if (flags.serve || flags.open) {
      server = await serveDashboard(() => latest);
      const url = 'http://127.0.0.1:' + server.address().port + '/';
      console.log('Dashboard ' + url);
      if (flags.open && process.platform === 'win32') {
        const env = {};
        for (const k of ['SystemRoot','windir','LOCALAPPDATA','USERPROFILE','TEMP','TMP']) {
          if (process.env[k]) env[k] = process.env[k];
        }
        execFile(join(process.env.SystemRoot, 'explorer.exe'), [url], {windowsHide:true, env},
          () => {}); // The printed URL remains available when desktop launch is disabled.
      }
    }
    await monitor(config, { signal:controller.signal, onReport:({ report }, sharing) => {
      latest = report;
      const s = report.samples.at(-1);
      console.log([s.at, s.status, ...s.alerts, sharing].join(' '));
    } });
  } finally {
    server?.close();
    server?.closeAllConnections();
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
  }
}
main().catch(error => {
  if (error.code) console.error('Monitor stopped safely (' + error.code + '). Check the session path and permissions.');
  else console.error(error.message === 'Invalid URL' ? 'Check the reporting origin.' : error.message);
  process.exitCode = 1;
});
