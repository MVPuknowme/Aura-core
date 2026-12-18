import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { planEmergencyMockFailover } from '../lib/autodrill-emergency-mock-failover.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const scenarios = new Set(['normal','cellular_down','aws_down','combined','all_down','no_capacity','unknown_primary','stale_edge','unapproved_lease']);
const regions={aws:'mock-us-east-1',azure:'mock-eastus'};
export function fixture(provider,scenario) {
  const status=scenario==='all_down'?'down':provider==='aws'&&scenario==='unknown_primary'?'unknown':
    provider==='aws'&&['aws_down','combined'].includes(scenario)?'down':'healthy';
  const available=!(provider==='aws'&&scenario==='no_capacity');
  const accepted=!(scenario==='unapproved_lease');
  return {schema:'skygrid.mock-cloud-response.v1',mode:'mock_only',provider,region:regions[provider],status,
    offer:status==='healthy'?{mode:'mock_only',provider,region:regions[provider],offer_id:'mock-'+provider+'-capacity',
      owner_agreement:accepted?'synthetic_owner_accepted':'synthetic_owner_not_accepted',available,
      commercial_model:'shared_capacity_revenue_share',upfront_capacity_cost_usd:0,skygrid_fee_bps:350,
      capacity_owner_share_bps:9650,time_tier_hours:24,health_score:99,latency_ms:45,cpu_threads:4}:null};
}
async function loopback(provider,scenario) {
  const path='/api/emergency-failover/providers/'+provider;
  const server=createServer((req,res)=>{
    if(req.method!=='GET'||req.url!==path){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
    res.end(JSON.stringify(fixture(provider,scenario)));
  });
  await new Promise((done,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',done);});
  return {url:'http://127.0.0.1:'+server.address().port+path, close:()=>new Promise(done=>server.close(done))};
}

function postmanUrl(origin,provider) {
  const url=new URL(origin);
  // Private Postman mock origins only. No arbitrary hosts, userinfo, redirects, ports, query or production APIs.
  if(url.protocol!=='https:'||!/^([a-zA-Z0-9-]+)\.mock\.pstmn\.io$/.test(url.hostname)||
    url.port||url.username||url.password||url.pathname!=='/'||url.search||url.hash) throw new Error('remote_mock_origin_invalid');
  return url.origin+'/api/emergency-failover/providers/'+provider;
}

async function readCloud(provider,scenario,runId,remote) {
  let server;
  try {
    const expected=fixture(provider,scenario);
    const url=remote?postmanUrl(process.env['SKYGRID_'+provider.toUpperCase()+'_MOCK_ORIGIN'],provider):
      (server=await loopback(provider,scenario)).url;
    const headers={'accept':'application/json'};
    if(remote) {
      const apiKey=process.env.SKYGRID_POSTMAN_MOCK_API_KEY;
      if(!apiKey) throw new Error('private_mock_key_required');
      headers['x-api-key']=apiKey;
      headers['x-mock-response-name']=provider+'-'+scenario;
    }
    const response=await fetch(url,{method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new Error('mock_response_failed');
    const type=response.headers.get('content-type')||'';
    if(!type.includes('application/json'))throw new Error('mock_json_required');
    const body=await response.text();
    if(body.length>65536)throw new Error('mock_response_too_large');
    const data=JSON.parse(body);
    // The mock contract must match the requested synthetic scenario. An unrelated static example is not evidence.
    const { canonicalPayload } = await import('../lib/autodrill-lease-use.mjs');
    if(canonicalPayload(data)!==canonicalPayload(expected))throw new Error('mock_contract_mismatch');
    return {...data,schema:'skygrid.mock-cloud-observation.v1',run_id:runId,observed_at:new Date().toISOString()};
  } catch {
    return null;
  } finally {
    if(server)await server.close();
  }
}

export async function runEmergencyMockScenario(scenario,{edgeEvaluator=process.env.SKYGRID_EDGE_EVALUATOR,remote=false}={}) {
  if(!scenarios.has(scenario))throw new Error('unknown_mock_scenario');
  if(!edgeEvaluator)throw new Error('pinned_skygrid_evaluator_required');
  const runId='mock-'+randomUUID(), handoffKey=randomBytes(32).toString('hex');
  // Fixed reviewed script, passed only synthetic scenario and a disposable mock key. No raw shell.
  const result=spawnSync('python3',[resolve(root,'scripts/autodrill-emergency-mock-edge.py')],{
    input:JSON.stringify({run_id:runId,scenario}),encoding:'utf8',timeout:15000,
    env:{PATH:process.env.PATH,SKYGRID_EDGE_EVALUATOR:resolve(edgeEvaluator),SKYGRID_MOCK_HANDOFF_KEY:handoffKey}
  });
  if(result.status!==0)throw new Error('edge_mock_evaluator_failed');
  const edgeReceipt=JSON.parse(result.stdout);
  const [aws,azure]=await Promise.all(['aws','azure'].map(provider=>readCloud(provider,scenario,runId,remote)));
  const runtimePolicy=JSON.parse(await readFile(resolve(root,'bridge/skygrid-emergency-onramp.pnpk'),'utf8'));
  const report=planEmergencyMockFailover({runtimePolicy,runId,edgeReceipt,clouds:{aws,azure}},{handoffKey});
  return {scenario,source:remote?'configured_private_postman_mocks':'loopback_http_mock_servers',report};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const remote=process.argv.includes('--remote-postman');
  const args=process.argv.slice(2).filter(x=>x!=='--remote-postman');
  const requested=args.length?args:['normal','cellular_down','aws_down','combined','all_down','no_capacity','unknown_primary','stale_edge','unapproved_lease'];
  const results=[];
  for(const scenario of requested) results.push(await runEmergencyMockScenario(scenario,{remote}));
  const dest=resolve(process.env.SKYGRID_MOCK_REPORT_DIR||'artifacts/pnpk/proofs');
  await mkdir(dest,{recursive:true});
  await writeFile(resolve(dest,'emergency-lease-mock-report.json'),JSON.stringify({mode:'mock_only',results},null,2)+'\n');
  for(const {scenario,report} of results) console.log(scenario,report.status,report.selected?.transport??'-',report.selected?.provider??'-');
  const expected={normal:['cellular','aws'],cellular_down:['wifi_mesh','aws'],aws_down:['cellular','azure'],
    combined:['wifi_mesh','azure'],no_capacity:['cellular','azure']};
  if(results.some(({scenario,report})=>expected[scenario]?
    report.status!=='MOCK_ROUTE_READY'||report.selected?.transport!==expected[scenario][0]||report.selected?.provider!==expected[scenario][1]:
    report.status!=='HOLD'))process.exitCode=1;
}
