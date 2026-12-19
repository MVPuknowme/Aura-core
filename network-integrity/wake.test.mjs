import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { linuxMain, readLinux } from './wake-linux.mjs';
import { extractQuality, main, measure, options, readWindows } from '../wake.mjs';

const lines = (pct, extra = '') => [
  'There is 1 interface on the system:', '    Name : test-adapter',
  '    State : connected', '    SSID : private-name', '    Signal : '+pct+'%',extra
].join('\r\n');
const probe = pct => extractQuality(lines(pct));
const down = ' Name : unrelated\r\n State : disconnected\r\n';
const noReading = extractQuality(down);
const launch = new URL('../Wake-SKYGRID.sh',import.meta.url);

test('extract percent and reported RSSI without disclosing network identifiers', () => {
  const raw = down + lines(82,'  Rssi : -56 dBm');
  assert.deepEqual(extractQuality(raw),{signalPct:82,rssiDbm:-56,reason:null});
  assert.equal(probe(82).rssiDbm,null);
  assert.equal(extractQuality(lines(61,'Rssi : -500')).rssiDbm,null);
  assert.equal(extractQuality(lines(61,'Rssi : -62\nRssi : -54')).rssiDbm,null);
});
test('zero is legitimate and unknown is separate from zero', () => {
  assert.equal(probe(0).signalPct,0);
  assert.equal(probe(100).signalPct,100);
  assert.equal(noReading.signalPct,null);
  assert.equal(noReading.reason,'NOT_CONNECTED');
});
test('missing, malformed, localized or ambiguous data stay unknown', () => {
  for (const text of [null,'','Not available',down+'Signal : 88%',lines(101),lines(-1),
    lines('10.4'),lines(72,'Signal : 33%'),lines(55)+'\n'+lines(77),lines(76,'State : connected'),
    lines(51).replace('Signal','Señal'), 'x'.repeat(65537)]) {
    assert.equal(extractQuality(text).signalPct,null);
  }
});
test('extra tokens are inert and never printed or included in a sample',async () => {
  const log=[];
  const result=await main(['--now','--samples','1','--share','private-name','--force','--','--threshold','100'],
    {platform:'win32',read:async()=>probe(71),emit:s=>log.push(s)});
  assert.equal(result,0);
  assert.match(log[0],/tokens: 5/);
  assert.doesNotMatch(log.join(' '),/private-name|force|share|100%/);
});
test('invalid options or missing opt-in cannot start a sample',async () => {
  for (const argv of [[],['--force'],['--','--now'],['--now','--samples=61'],['--now','--interval','0'],
    ['--now','--threshold','50','--threshold=30'],['--now','--threshold','101'],
    ['--now','--samples','1.5'],['--now','--samples']]) {
    const rc=await main(argv,{platform:'win32',read:()=>assert.fail(),emit:()=>{}});
    assert.equal(rc,2);
  }
});
test('only the fixed current-interface command reaches the OS',async () => {
  let call;
  const value=await readWindows(undefined,{platform:'win32',root:'C:\\Windows',invoke:async (...args)=>{
    call=args; return {stdout:lines(91)};
  }});
  assert.equal(value.signalPct,91);
  assert.equal(call[0],'C:\\Windows\\System32\\netsh.exe');
  assert.deepEqual(call[1],['wlan','show','interfaces']);
  assert.equal(call[2].shell,false);
  assert.deepEqual(Object.keys(call[2].env).sort(),['Path','SystemRoot','windir']);
  assert.ok(call[2].timeout<=5000);
});
test('unavailable and denied interfaces never produce a synthetic reading',async () => {
  const blocked=await readWindows(undefined,{platform:'win32',root:'C:\\Windows',invoke:async()=>{throw Error('private-text')}});
  assert.equal(blocked.reason,'READ_UNAVAILABLE');
  assert.equal(blocked.signalPct,null);
  assert.doesNotMatch(JSON.stringify(blocked),/private-text/);
  for (const [platform,root] of [['linux','C:\\Windows'],['win32','\\\\share\\Windows']]) {
    assert.equal((await readWindows(undefined,{platform,root,invoke:()=>assert.fail()})).signalPct,null);
  }
});
test('wake gap excluded from mean, threshold inclusive, no trailing timer',async () => {
  const pool=[noReading,probe(70),probe(65),probe(91)];
  const waits=[];
  const report=await measure(options(['--now','--samples=4','--interval','3']),{
    read:async()=>pool.shift(),wait:async ms=>waits.push(ms),emit:()=>{}
  });
  assert.deepEqual(waits,[3000,3000,3000]);
  assert.deepEqual({...report,firstSeconds:0},{valid:3,unknown:1,below:1,min:65,mean:75.3,max:91,firstSeconds:0});
});
test('exit status distinguishes complete, weak, partial and unavailable runs',async () => {
  for (const [readings,rc] of [[[70,99],0],[[0,99],1],[[null,80],1],[[null,null],2]]) {
    const log=[];
    const got=await main(['--now','--samples','2'],{platform:'win32',emit:s=>log.push(s),
      read:async()=>{const n=readings.shift();return n===null ? noReading : probe(n);},wait:async()=>{}});
    assert.equal(got,rc);
    if(rc===2)assert.doesNotMatch(log.join(' '),/mean|OK/);
  }
});
test('cancelled reads cannot emit a late measurement',async () => {
  const controller=new AbortController();
  await assert.rejects(measure(options(['--now']),{signal:controller.signal,
    read:async()=>{controller.abort();return probe(81)},emit:()=>assert.fail()}),{name:'AbortError'});
});

const root = '/org/freedesktop/NetworkManager';
const device = root + '/Devices/1';
const ap = root + '/AccessPoint/3';
function fakeBus(overrides = {}) {
  const replies = {
    Devices: ['ao', [device]], DeviceType: ['u', 2], State: ['u', 100],
    ActiveAccessPoint: ['o', ap], Strength: ['y', 83], ...overrides
  };
  const calls = [];
  const invoke = async (file, args, opts) => {
    calls.push({file, args, opts});
    const [type, data] = replies[args.at(-1)];
    return {stdout: JSON.stringify({type, data: typeof data === 'function' ? data() : data})};
  };
  return {invoke, calls};
}

test('Linux reads only typed properties for the active connection, with no service activation', async () => {
  const {invoke, calls} = fakeBus();
  assert.deepEqual(await readLinux(undefined, invoke), {signalPct:83, rssiDbm:null, reason:null});
  assert.deepEqual(calls.map(c=>c.args.at(-1)), [
    'Devices','DeviceType','State','ActiveAccessPoint','Strength','ActiveAccessPoint'
  ]);
  for (const {file, args, opts} of calls) {
    assert.equal(file,'/usr/bin/busctl');
    assert.deepEqual(args.slice(0,6),['--system','--auto-start=no','--allow-interactive-authorization=no',
      '--json=short','get-property','org.freedesktop.NetworkManager']);
    assert.equal(opts.shell,false);
    assert.deepEqual(opts.env,{LC_ALL:'C'});
    assert.ok(opts.signal);
  }
  assert.deepEqual(calls[4].args.slice(-3),[ap,'org.freedesktop.NetworkManager.AccessPoint','Strength']);
  assert.equal((await readLinux(undefined,fakeBus({Strength:['y',0]}).invoke)).signalPct,0);
});

test('Linux rejects disconnected, ambiguous, stale and malformed readings',async () => {
  let link = 2;
  for (const [overrides, reason] of [
    [{DeviceType:['u',1]},'NO_WIFI_DEVICE'],
    [{State:['u',20]},'NOT_CONNECTED'],
    [{Devices:['ao',[device,root+'/Devices/2']]},'MULTIPLE_CONNECTIONS'],
    [{Devices:['ao',['--bad']]},'UNREADABLE'],
    [{ActiveAccessPoint:['o','/']},'NOT_CONNECTED'],
    [{ActiveAccessPoint:['o',()=>root+'/AccessPoint/'+link++]},'LINK_CHANGED'],
    [{Strength:['y',101]},'UNREADABLE_SIGNAL'],
    [{Strength:['y','82']},'UNREADABLE_SIGNAL'],
    [{Strength:['s','private']},'NETWORKMANAGER_UNAVAILABLE']
  ]) {
    const result=await readLinux(undefined,fakeBus(overrides).invoke);
    assert.deepEqual(result,{signalPct:null,rssiDbm:null,reason});
  }
  const denied=await readLinux(undefined,async()=>{ throw Error('private text'); });
  assert.deepEqual(denied,{signalPct:null,rssiDbm:null,reason:'NETWORKMANAGER_UNAVAILABLE'});
});

test('Linux exits early without a reader and never reports zero for missing data',async () => {
  const output=[];
  const status=await linuxMain(['--now'],{
    emit:s=>output.push(s), read:()=>readLinux(undefined,fakeBus({Devices:['ao',[]]}).invoke),
    wait:()=>assert.fail('Should stop before waiting')
  });
  assert.equal(status,2);
  assert.match(output.join(' '),/UNKNOWN  NO_WIFI_DEVICE/);
  assert.doesNotMatch(output.join(' '),/%|mean|OK/);
});

test('Linux timestamps the first probe after the read and before slow header output',async t => {
  let now=0;
  t.mock.method(performance, 'now', () => now);
  const output=[];
  const status=await linuxMain(['--now','--samples','1'],{
    read:async()=>{ now+=1200; return probe(75); },
    emit:s=>{
      if (s.startsWith('SKYGRID')) now+=700;
      output.push(s);
    }
  });
  assert.equal(status,0);
  assert.match(output[0],/^SKYGRID/);
  assert.match(output[1],/^\+1\.2s  1\/1/);
  assert.match(output.at(-1),/first reading \+1\.2s/);
});

test('Linux suppresses the pending reading if cancelled while printing the header',async () => {
  const controller=new AbortController();
  const output=[];
  await assert.rejects(linuxMain(['--now','--samples','1'],{
    signal:controller.signal, read:async()=>probe(75),
    emit:s=>{ output.push(s); controller.abort(); }
  }),{name:'AbortError'});
  assert.equal(output.length,1);
  assert.match(output[0],/^SKYGRID/);
});

test('Linux prints one header and keeps later reader failures in the summary',async () => {
  const readings=[probe(75),{signalPct:null,rssiDbm:null,reason:'NETWORKMANAGER_UNAVAILABLE'}];
  const output=[];
  const status=await linuxMain(['--now','--samples','2'],{
    read:async()=>readings.shift(), wait:async()=>{}, emit:s=>output.push(s)
  });
  assert.equal(status,1);
  assert.equal(output.filter(s=>s.startsWith('SKYGRID')).length,1);
  assert.match(output[2],/2\/2  UNKNOWN  NETWORKMANAGER_UNAVAILABLE/);
  assert.match(output.at(-1),/mean 75%.*unknown 1/);
});

test('32 Linux samples make exactly 32 reads and wait only between samples',async () => {
  let calls=0;
  const waits=[], output=[];
  const status=await linuxMain(['--now','--samples','32','--interval','1'],{
    read:async()=>probe(++calls===1?65:80), wait:ms=>waits.push(ms), emit:s=>output.push(s)
  });
  assert.equal(calls,32);
  assert.deepEqual(waits,Array(31).fill(1000));
  assert.equal(status,1);
  assert.match(output.at(-1),/min 65%  mean 79\.5%  max 80%.*below 70%  1\/32/);
});

test('Bash requires now, finds files from another directory and returns the reader status',
  {skip:process.platform!=='linux'}, t=>{
    const dir=mkdtempSync(join(tmpdir(),'wake fixture '));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const script=join(dir,'Wake-SKYGRID.sh');
    copyFileSync(fileURLToPath(launch),script);
    const run=(...args)=>spawnSync(script,args,{encoding:'utf8',timeout:5000,cwd:tmpdir()});
    assert.equal(run('--help').status,0);
    assert.equal(run().status,2);
    assert.equal(run('later').status,2);
    assert.match(run('now').stderr,/Missing wake reader/);
    writeFileSync(join(dir,'wake.mjs'),'');
    mkdirSync(join(dir,'network-integrity'));
    writeFileSync(join(dir,'network-integrity','wake-linux.mjs'),
      'console.log(JSON.stringify(process.argv.slice(2)));process.exitCode=1;');
    const result=run('now','--threshold','70','a b','$(exit 4)');
    assert.equal(result.status,1);
    assert.deepEqual(JSON.parse(result.stdout),['--now','--threshold','70','a b','$(exit 4)']);
  });
