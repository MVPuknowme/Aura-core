import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';
import { runEmergencyMockScenario, fixture } from '../scripts/run-autodrill-emergency-mock.mjs';
import { planEmergencyMockFailover, validateEmergencyMockPolicy, PRIORITY } from '../lib/autodrill-emergency-mock-failover.mjs';

import { planRegionalLeaseFabric } from '../lib/autodrill-regional-lease-fabric.mjs';

const policy=JSON.parse(await readFile(new URL('../bridge/skygrid-emergency-onramp.pnpk',import.meta.url)));
const key='test-mock-handoff-key-'.repeat(3), now=Date.now(), runId='mock-test';
function signed(overrides={}) {
  const payload={schema:'skygrid.edge-mock-handoff.v1',mode:'mock_only',run_id:runId,
    issued_at:new Date(now-1000).toISOString(),expires_at:new Date(now+60000).toISOString(),
    workload:'emergency_telemetry',status:'candidate_verified',priority:PRIORITY,
    selected_route:1,selected_transport:'cellular',edge_report_hash:'sha256:'+'a'.repeat(64),...overrides};
  const bytes=Buffer.from(JSON.stringify(payload));
  return {payload_b64:bytes.toString('base64'),hmac_sha256:createHmac('sha256',key).update(bytes).digest('hex')};
}
function cloud(provider,overrides={}) {
  const region=provider==='aws'?'mock-us-east-1':'mock-eastus';
  return {schema:'skygrid.mock-cloud-observation.v1',mode:'mock_only',provider,region,
    run_id:runId,observed_at:new Date(now-1000).toISOString(),status:'healthy',
    offer:{mode:'mock_only',provider,region,offer_id:'mock-capacity-'+provider,
      owner_agreement:'synthetic_owner_accepted',available:true,commercial_model:'shared_capacity_revenue_share',
      upfront_capacity_cost_usd:0,skygrid_fee_bps:350,capacity_owner_share_bps:9650,
      time_tier_hours:24,latency_ms:40,health_score:99,cpu_threads:4},...overrides};
}
const base={runtimePolicy:policy,runId,now,edgeReceipt:signed(),clouds:{aws:cloud('aws'),azure:cloud('azure')}};
const run=overrides=>planEmergencyMockFailover({...base,...overrides},{handoffKey:key});

test('mock handoff receipt binds transport provider lease and no billing',()=>{
  const r=run({});
  assert.equal(r.status,'MOCK_ROUTE_READY');assert.equal(r.selected.transport,'cellular');
  assert.equal(r.selected.provider,'aws');assert.equal(r.pnpk_mock_receipt.offer_id,r.selected.mock_offer_id);
  assert.equal(r.pnpk_mock_receipt.decision,'MOCK_ROUTE_APPROVED');assert.equal(r.pnpk_mock_receipt.production_authority,false);
  assert.equal(r.pnpk_mock_receipt.terms.skygrid_fee_bps,350);assert.equal(r.pnpk_mock_receipt.terms.capacity_owner_share_bps,9650);
  assert.equal(r.costs.billable,false);assert.equal(r.costs.realized_revenue_cents,'0');
  assert.ok(Object.values(r.execution).every(v=>v===false));
});
test('tampered, expired and cross-run edge evidence holds',()=>{
  for(const edgeReceipt of [{...signed(),hmac_sha256:'0'.repeat(64)},signed({expires_at:new Date(now-1).toISOString()}),signed({run_id:'mock-other'})])assert.equal(run({edgeReceipt}).status,'HOLD');
});
test('mock provider identity and consent cannot be substituted',()=>{
  assert.equal(run({clouds:{aws:cloud('aws',{provider:'azure'}),azure:cloud('azure')}}).status,'HOLD');
  const a=cloud('aws'),z=cloud('azure');
  a.offer.owner_agreement=z.offer.owner_agreement='offered';
  assert.equal(run({clouds:{aws:a,azure:z}}).status,'HOLD');
});
test('policy cannot permit production from mock evidence',()=>{
  const altered=structuredClone(policy);altered.provisioning_router.emergency_mock_failover.mock_receipt_production_use_allowed=true;
  assert.throws(()=>validateEmergencyMockPolicy(altered));
  assert.equal(run({runtimePolicy:altered}).status,'HOLD');
});
test('unknown cloud state is not a confirmed primary failure',()=>{
  assert.equal(run({clouds:{aws:cloud('aws',{status:'unknown'}),azure:cloud('azure')}}).status,'HOLD');
});
test('cross-repo end-to-end scenarios use actual pinned cellular-first evaluator and HTTP mocks',async()=>{
  for(const [scenario,transport,provider] of [
    ['normal','cellular','aws'],['cellular_down','wifi_mesh','aws'],['aws_down','cellular','azure'],
    ['combined','wifi_mesh','azure'],['no_capacity','cellular','azure'],['all_down',null,null],
    ['unknown_primary',null,null],['stale_edge',null,null],['unapproved_lease',null,null]]) {
    const {report}=await runEmergencyMockScenario(scenario);
    assert.equal(report.selected?.transport??null,transport,scenario);
    assert.equal(report.selected?.provider??null,provider,scenario);
    assert.equal(report.status,transport?'MOCK_ROUTE_READY':'HOLD',scenario);
    assert.equal(report.costs.billable,false,scenario);
  }
});

test('each remote Postman saved example matches the executable mock contract',async()=>{
  const collection=JSON.parse(await readFile(new URL('../postman/skygrid-emergency-lease-failover.mock.postman_collection.json',import.meta.url)));
  for(const item of collection.item)for(const response of item.response){
    const [provider,...name]=response.name.split('-');
    assert.deepEqual(JSON.parse(response.body),fixture(provider,name.join('-')));
    assert.equal(item.request.method,'GET');
  }
  assert.equal(collection.item.reduce((n,item)=>n+item.response.length,0),18);
});
test('mock decision cannot pass the existing production-style planner gate as-is',()=>{
  const mockReceipt=run({}).pnpk_mock_receipt;
  const plan=planRegionalLeaseFabric({candidates:[{region:'mock-us-east-1',provider:'aws',offer_id:'mock-capacity-aws',
    resource_class:'compute',latency_ms:40,health_score:99,pnpk_preflight_decision:mockReceipt.decision,
    pnpk_receipt_hash:mockReceipt.receipt_hash,owner_agreement_status:'owner_accepted_pending_operator'}]});
  assert.equal(plan.selected.length,0);
  assert.ok(plan.rejected[0].failures.includes('pnpk_not_approved'));
});
