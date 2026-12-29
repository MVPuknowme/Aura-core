import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHmac, randomUUID } from 'node:crypto';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import handler from '../api/runtime.mjs';
import { endpoint, loadMonitorPolicy, validateMonitorPolicy, monitorKey, validateSignal } from '../lib/network-integrity.mjs';
import { sealReport, verifyReport } from './proof.mjs';
import { monitor, evaluate, demoSample } from './monitor.mjs';
import { grant, sendAdvisory } from './reporting.mjs';
import { serveDashboard } from './dashboard-server.mjs';

const digest = loadMonitorPolicy();
const cfg = { mode:'windows', intervalSeconds:10, thresholdPct:70 };
const start = Date.now() - 2000;
const iso = n => new Date(n).toISOString();
const secret = randomBytes(32).toString('hex');
const envFor = origin => ({ SKYGRID_MONITOR_SECRET:secret, SKYGRID_MONITOR_ORIGIN:origin });
function example(mode = 'windows', pct = 62, time = start) {
  const sample = evaluate({...demoSample(0),signalPct:pct}, null, cfg, iso(time));
  return sealReport({ version:1, ...cfg, mode, generatedAt:sample.at, samples:[sample] }, digest);
}
async function temp(t) {
  const root = await mkdtemp(join(tmpdir(),'skygrid-test-'));
  t.after(() => rm(root,{ recursive:true, force:true }));
  return root;
}
function stop(t, server) {
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('a weak signal at the fifth sample is detected and clears on recovery', async t => {
  const root = await temp(t);
  let ms = start, sends = 0;
  const result = await monitor({ ...cfg, root, mode:'demo', maxSamples:8 }, {
    now:()=>ms, wait:async delay=>{ms+=delay;}, send:async()=>sends++,
    probe:async()=>assert.fail('Demo called a device probe')
  });
  const samples = result.report.samples;
  assert.deepEqual(samples.map(x=>x.status),['OK','OK','OK','OK','DEGRADED','DEGRADED','DEGRADED','OK']);
  assert.ok(samples[4].alerts.includes('WIFI_BELOW_THRESHOLD'));
  assert.ok(samples[5].alerts.includes('FIREWALL_DROPS_OBSERVED'));
  assert.equal(sends,0);
  assert.ok(verifyReport(result.report,result.receipt,digest));
});

test('redaction, optional expectations, changing inventory, and advisory severity', () => {
  const raw = { ...demoSample(0), ssid:'private', bssid:'private', secret:'private' };
  const first = evaluate(raw,null,cfg,iso(start));
  assert.equal(first.ssidMatch,null);
  assert.doesNotMatch(JSON.stringify(first),/private/);
  const second = evaluate({...raw, channel:11, ssidMatch:false, channelMatch:false, bluetoothDevices:4,
    firewallEnabled:false,tcpListeners:3,udpEndpoints:3,dnsServers:0},first,
    {...cfg,expectedChannel:6,expectedSsid:'home'},iso(start));
  assert.equal(second.status,'DEGRADED');
  for (const warning of ['UNEXPECTED_CHANNEL','UNEXPECTED_NETWORK','NO_DNS_CONFIGURED','FIREWALL_PROFILE_OFF',
    'TCP_LISTENER_COUNT_CHANGED','UDP_ENDPOINT_COUNT_CHANGED','BLUETOOTH_INVENTORY_CHANGED','CHANNEL_CHANGED']) {
    assert.ok(second.alerts.includes(warning));
  }
  assert.equal(evaluate({...raw,firewallDrops:8}, first,cfg,iso(start)).status,'OK');
  assert.equal(evaluate({}, first,cfg,iso(start)).status,'UNKNOWN');
  assert.equal(evaluate({...raw,signalPct:101},first,cfg,iso(start)).status,'UNKNOWN');
});

test('cancelled acquisition cannot publish a late reading', async t => {
  const controller = new AbortController();
  const result = await monitor({...cfg, root:await temp(t), maxSamples:1}, {
    signal:controller.signal, probe:async()=>{controller.abort(); return demoSample(1);},
    onReport:()=>assert.fail('late reading')
  });
  assert.equal(result,undefined);
});

test('failures stop sharing without stopping local warnings or retrying', async t => {
  const intervals = [], states = [];
  let n = 0, ms = start, attempts = 0;
  await monitor({...cfg, root:await temp(t), maxSamples:3, permit:{}}, {
    now:()=>ms, wait:async d=>{ms+=d;},
    probe:async o=>{ intervals.push([o.sinceMs,o.untilMs]); return demoSample(n++ + 3); },
    send:async()=>{attempts++;throw Error('unreachable');},
    onReport:(pair,result)=>states.push(result)
  });
  assert.equal(attempts,1);
  assert.deepEqual(states,['REPORTING_HELD','LOCAL_ONLY','LOCAL_ONLY']);
  assert.deepEqual(intervals,[[start,start],[start,start+10000],[start+10000,start+20000]]);
});

test('PNPK rejects more permissive, missing and conflicting policy', async () => {
  const policy = JSON.parse(await readFile(new URL('../bridge/skygrid-emergency-onramp.pnpk',import.meta.url)));
  for (const change of [p=>delete p.network_integrity_monitor,p=>p.network_integrity_monitor.content_capture=true,
    p=>p.runtime_policy.device_activation=true,p=>p.aura_core_ai_switch.allowed_actions.push('production_failover'),
    p=>p.access_transparency.interception_execution_allowed=true,p=>p.sentinel='permissive']) {
    const bad=structuredClone(policy);change(bad);
    assert.throws(()=>validateMonitorPolicy(bad));
  }
});

test('origins, key separation, expiry, consent and policy checked before network use', async () => {
  const origin='https://example.invalid', env=envFor(origin);
  for(const bad of ['http://example.invalid','https://a@example.invalid','https://example.invalid/p',
    'https://example.invalid?u=x','https://example.invalid#','http://127.0.0.1.evil.invalid']) {
    assert.throws(()=>grant(bad,5,envFor(bad)));
  }
  assert.throws(()=>grant('https://other.invalid',5,env));
  assert.throws(()=>grant(origin,16,env));
  assert.throws(()=>grant(origin,0,env));
  assert.equal(monitorKey({...env,SKYGRID_INGEST_SECRET:secret}),'');
  let calls=0;
  const opts={env,request:async()=>calls++};
  const permit=grant(origin,5,env,start-1000);
  const corrupt=example();corrupt.receipt.signed=true;
  await assert.rejects(sendAdvisory(corrupt,permit,opts),/proof_rejected/);
  await assert.rejects(sendAdvisory(example('demo'),permit,opts));
  await assert.rejects(sendAdvisory(example(),grant(origin,1,env,start-75000),opts));
  await assert.rejects(sendAdvisory(example('windows',60,start-61000),permit,opts));
  await assert.rejects(sendAdvisory(example(),grant(origin,5,env,Date.now()+60000),opts));
  await assert.rejects(sendAdvisory(example(),permit,{...opts,signal:AbortSignal.abort()}));
  assert.equal(calls,0);
});

test('gateway exercises real loopback HMAC, redaction, acknowledgement, rejection and replay', async t => {
  const server = createServer(handler).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin=stop(t,server), env=envFor(origin);
  const prev = { ...process.env };
  t.after(()=>{for(const k of ['SKYGRID_MONITOR_ENABLED','SKYGRID_MONITOR_SECRET','SKYGRID_INGEST_SECRET']){
    if (prev[k]===undefined) delete process.env[k]; else process.env[k]=prev[k];
  }});
  process.env.SKYGRID_MONITOR_SECRET=secret;
  process.env.SKYGRID_INGEST_SECRET=randomBytes(32).toString('hex');
  delete process.env.SKYGRID_MONITOR_ENABLED;
  const permit=grant(origin,5,env,start-10), pair=example();
  await assert.rejects(sendAdvisory(pair,permit,{env}),/advisory_rejected/);
  process.env.SKYGRID_MONITOR_ENABLED='1';
  let captured;
  const ack=await sendAdvisory(pair,permit,{env,request:async(url,options)=>{
    assert.equal(url,origin+endpoint); assert.equal(options.redirect,'error');
    captured=options;return fetch(url,options);
  }});
  assert.equal(ack.decision,'REVIEW_CONNECTIVITY'); assert.equal(ack.stored,false);
  assert.equal(ack.execution,false); assert.equal(ack.receiptId,pair.receipt.receipt_id);
  assert.doesNotMatch(captured.body,/signalPct|channel|tcpListeners|ssid|bluetooth|addresses|secret/i);
  assert.equal((await fetch(origin+endpoint,captured)).status,409);
  assert.equal((await sendAdvisory(example('demo'),permit,{env})).decision,'TRAINING_ONLY');
  assert.equal((await sendAdvisory(example('windows',99),permit,{env})).decision,'OBSERVE');
  assert.equal((await sendAdvisory(example('windows',null),permit,{env})).decision,'HOLD');
  const valid=JSON.parse(captured.body);
  assert.ok(validateSignal(valid,digest));
  for(const [delta,code] of [[{ssid:'private'},422],[{production_failover_requested:true},422],
    [{at:iso(start-65000)},422],[{at:iso(Date.now()+5000)},422],[{consentUntil:iso(start)},422],
    [{consentUntil:iso(start+1000000)},422],[{source:'other'},422],[{policyDigest:'0'.repeat(64)},422],
    [{mode:'production'},422],[{status:'other'},422],[{type:'custom'},422],[{},401]]) {
    const body=JSON.stringify({...valid,...delta}), nonce=randomUUID(), stamp=String(Date.now());
    const signature=createHmac('sha256',code===401?process.env.SKYGRID_INGEST_SECRET:secret)
      .update(stamp+'.'+nonce+'.'+body).digest('hex');
    const res=await fetch(origin+endpoint,{method:'POST',headers:{'content-type':'application/json',
      'x-skygrid-nonce':nonce,'x-skygrid-timestamp':stamp,'x-skygrid-signature':signature},body});
    assert.equal(res.status,code);assert.doesNotMatch(await res.text(),/private/);
  }
});

test('a success response without the correct acknowledgement is held',async()=>{
  const origin='https://example.invalid',env=envFor(origin);
  const request=async()=>new Response('{}',{status:202,headers:{'x-skygrid-security':'fail-closed-v1'}});
  await assert.rejects(sendAdvisory(example(),grant(origin,5,env,start),{env,request}),/unverified_ack/);
});

test('dashboard binds only loopback and serves no secrets or directory',async t=>{
  let latest;
  const server=await serveDashboard(()=>latest);
  const origin=stop(t,server);
  assert.equal(server.address().address,'127.0.0.1');
  assert.equal((await fetch(origin+'/report.json')).status,503);
  latest=example().report;
  assert.match(await (await fetch(origin)).text(),/Network Integrity Monitor/);
  assert.deepEqual(await (await fetch(origin+'/report.json')).json(),latest);
  assert.equal((await fetch(origin+'/report.json',{headers:{origin:'https://other.invalid'}})).status,403);
  assert.equal((await fetch(origin+'/.env')).status,404);
  assert.equal((await fetch(origin,{method:'POST'})).status,405);
});

test('packaged CLI records and verifies a bounded synthetic session', async t=>{
  const root=await temp(t);
  const cli=fileURLToPath(new URL('cli.mjs',import.meta.url));
  const run=(...args)=>execFileSync(process.execPath,[cli,...args],{encoding:'utf8',stdio:'pipe',timeout:12000});
  assert.match(run('--demo','--samples','1','--output',root),/LOCAL_ONLY/);
  assert.match(run('--verify',root),/Verified local PNPK/);
  assert.throws(()=>run('--demo','--windows'));
  assert.throws(()=>run('--demo','--interval','0'));
  assert.throws(()=>run('--demo','--share','http://127.0.0.1:9000'));
  if(process.platform!=='win32')assert.throws(()=>run('--windows','--samples','1'));
});

test('Windows distribution allowlist yields a self-contained, non-mutating client', async t => {
  const { mkdir, copyFile } = await import('node:fs/promises');
  const root=await temp(t);
  const pack=await readFile(new URL('package-windows.ps1',import.meta.url),'utf8');
  const paths=[...pack.matchAll(/^  '([a-zA-Z0-9-]+\/[a-zA-Z0-9.-]+)'/gm)].map(x=>x[1]);
  assert.equal(paths.length,13);
  for(const path of paths) {
    assert.doesNotMatch(path,/\.env|secret|private|\.test\.|\.git|\.\./);
    await mkdir(join(root,path.split('/')[0]),{recursive:true});
    await copyFile(new URL('../'+path,import.meta.url),join(root,path));
    if(path.endsWith('.ps1')) {
      assert.doesNotMatch(await readFile(join(root,path),'utf8'),/advfirewall|Set-Net|Enable-Net|Disable-Net|New-Net|Start-Process|Invoke-Expression|ExecutionPolicy/i);
    }
  }
  const cli=join(root,'network-integrity','cli.mjs');
  const out=join(root,'session');
  const run=(...args)=>execFileSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',timeout:12000});
  assert.match(run('--demo','--samples','1','--output',out),/LOCAL_ONLY/);
  assert.match(run('--verify',out),/Verified local PNPK/);
});
