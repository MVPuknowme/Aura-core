import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { planHelm, digest } from '../lib/autodrill-helm.mjs';
import { canonicalPayload, SKYGRID_SOFTWARE_OWNER_ID } from '../lib/autodrill-lease-use.mjs';
import handler from '../api/skygrid/helm.js';

const owner = generateKeyPairSync('ed25519');
const service = generateKeyPairSync('ed25519');
const key = pair => pair.publicKey.export({ type:'spki', format:'pem' });
const signed = (payload, pair) => ({payload, signature:
  sign(null, Buffer.from(canonicalPayload(payload)),pair.privateKey).toString('base64')});
const at = Date.parse('2026-12-25T00:00:00Z');
const offer = {
  offer_id:'pad-1', region:'us-east-1', provider:'fixture', resource_class:'compute',
  time_tier_hours:4, cpu_threads:4, memory_mb:8192, storage_gb:50, gpu_count:1,
  health_score:99, latency_ms:21, upfront_capacity_cost_usd:0, skygrid_fee_bps:350,
  capacity_owner_share_bps:9650, commercial_model:'shared_capacity_revenue_share',
  pnpk_preflight_decision:'ROUTE_APPROVED', pnpk_receipt_hash:'sha256:'+'a'.repeat(64),
  owner_agreement_status:'approved_pending_activation', activation_grant_present:true
};
function fixture({ network='scroll', job={}, inventory={}, chain, failure, expire }={}) {
  const calls=[];
  let time = at;
  const wallet={ address:'0x'+'1'.repeat(40), network, rpcUrl:'https://rpc.invalid/' };
  const serviceUrl='https://inventory.invalid/';
  const request=signed({ schema:'skygrid.helm.operator.v1', id:'synthetic-1', at, until:at+60000,
    operator:SKYGRID_SOFTWARE_OWNER_ID, intent:'read_and_plan', network, region:'us-east-1',
    wallet_hash:digest(wallet.address), rpc_hash:digest(wallet.rpcUrl), service_hash:digest(serviceUrl),
    demand:{cpu_threads:4,memory_mb:8192,storage_gb:50,gpu_count:1},hours:4,...job },owner);
  const deps={ownerPublicKey:key(owner),servicePublicKey:key(service),serviceUrl,wallet,clock:()=>time,
    readService:async (binding,url)=>{
      calls.push('inventory');
      assert.equal(url,serviceUrl);
      return signed({schema:'skygrid.helm.inventory.v1', at, until:at+30000, job_hash:binding,
        healthy:true, network, offers:[offer], ...inventory},service);
    },
    fetchImpl: async (url, options)=>{
      assert.equal(url,wallet.rpcUrl);
      const {id,method,params}=JSON.parse(options.body);
      calls.push(method);
      if (method===failure) throw Error('provider-secret');
      if (method===expire) time+=30000;
      if (method==='eth_getBalance') assert.deepEqual(params,[wallet.address,'0x4d']);
      const result={eth_chainId:chain??(network==='scroll'?'0x82750':'0x2105'),
        eth_blockNumber:'0x4d',eth_getBalance:'0x0'}[method];
      return Response.json({id,jsonrpc:'2.0',result});
    }};
  return {request,deps,calls,run:()=>planHelm(request,deps)};
}
for(const network of ['scroll','base']) test(network+' four-stage plan, zero ETH and no activation', async()=>{
  const f=fixture({network}); const {checksum,...r}=await f.run();
  assert.equal(checksum,digest(r));
  assert.deepEqual(f.calls,['inventory','eth_chainId','eth_blockNumber','eth_getBalance']);
  assert.equal(r.offer_id,'pad-1'); assert.equal(r.status,'REVIEW_ONLY'); assert.equal(r.block,'77');
  for(const flag of ['execution_allowed','provisioning','wallet_signing','broadcast','production_failover','payment_execution','ownership_verified']) assert.equal(r[flag],false);
  assert.doesNotMatch(JSON.stringify(r),/0x1111|\.invalid|nativeBalance|activation_grant/);
});
test('invalid approval, target replacement or changed workload stops before I/O', async()=>{
  for(const mutate of [f=>f.request.signature='', f=>f.request.payload.hours++,
    f=>f.deps.wallet.address='0x'+'3'.repeat(40), f=>f.deps.wallet.rpcUrl='https://other.invalid',
    f=>f.deps.serviceUrl='https://other.invalid',f=>f.deps.clock=()=>at+60000]) {
    const f=fixture();mutate(f);assert.equal((await f.run()).status,'HOLD');assert.deepEqual(f.calls,[]);
  }
});
test('missing distinct service authority, stale, unhealthy or unrelated inventory stops before RPC',async()=>{
  for(const inventory of [{healthy:false},{until:at},{at:at+1},{job_hash:'other'},{network:'base'},{offers:[offer,offer]}]){
    const f=fixture({inventory});assert.equal((await f.run()).stage,2);assert.deepEqual(f.calls,['inventory']);
  }
  const f=fixture();f.deps.servicePublicKey=key(owner);assert.equal((await f.run()).status,'HOLD');assert.deepEqual(f.calls,[]);
});
test('wrong chain and expiry withhold wallet address',async()=>{
  for(const opts of [{chain:'0x1'},{expire:'eth_blockNumber'}]){
    const f=fixture(opts);assert.equal((await f.run()).status,'HOLD');assert(!f.calls.includes('eth_getBalance'));
  }
});
test('wallet errors fail closed without provider text',async()=>{
  const r=await fixture({failure:'eth_getBalance'}).run();assert.equal(r.stage,3);assert.equal(r.status,'HOLD');
  assert(!JSON.stringify(r).includes('provider-secret'));
});
test('capacity, region, cost, receipt and agreement checks precede ranking',async()=>{
  for(const bad of [{storage_gb:49},{cpu_threads:3},{memory_mb:8191},{gpu_count:0},{time_tier_hours:3},
    {upfront_capacity_cost_usd:1},{region:'other'},{health_score:94},{latency_ms:251},{skygrid_fee_bps:351},
    {pnpk_preflight_decision:'HOLD'},{pnpk_receipt_hash:'sha256:bad'},{owner_agreement_status:'pending'}]){
    const r=await fixture({inventory:{offers:[{...offer,...bad}]}}).run();
    assert.equal(r.reason,'no_eligible_build_pad');
  }
  const r=await fixture({inventory:{offers:[{...offer,health_score:100,storage_gb:1,offer_id:'small'},offer]}}).run();
  assert.equal(r.offer_id,'pad-1');
});
test('Helm status is advisory only and local pad cannot grant execution',()=>{
  const pad=JSON.parse(readFileSync(new URL('../build-pads/local/build-pad-01.local.json',import.meta.url)));
  for(const flag of ['wallet_signing_allowed','transaction_broadcast_allowed','hidden_remote_access','production_failover_allowed','private_data_movement_allowed','local_shell']) assert.equal(pad.capabilities[flag],false);
  const res={setHeader(){},status(s){this.code=s;return this},json(x){return x}};
  assert.equal(handler({method:'GET'},res).build_pad.activation_allowed,false);
  handler({method:'GET',query:{command:'start'}},res);assert.equal(res.code,400);
  handler({method:'POST'},res);assert.equal(res.code,405);
});
test('local router exposes only status and rejects duplicate command values', async()=>{
  const {default:router}=await import('../scripts/skygrid-local-runtime-router.mjs');
  const res={setHeader(){},status(s){this.code=s;return this},json(x){return x}};
  const req={method:'GET',url:'/api/skygrid/helm',headers:{}};
  const r=await router(req,res);
  assert.equal(res.code,200);assert.equal(r.build_pad.stages.length,4);
  await router({...req,query:{command:['status','start']}},res);
  assert.equal(res.code,400);
});
test('a changed signed response cannot authorize the RPC read',async()=>{
  const f=fixture();const read=f.deps.readService;
  f.deps.readService=async(...args)=>{
    const packet=await read(...args);packet.payload.until++;return packet;
  };
  assert.equal((await f.run()).status,'HOLD');
  assert.deepEqual(f.calls,['inventory']);
});
