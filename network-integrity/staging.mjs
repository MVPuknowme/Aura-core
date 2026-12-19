// Isolated Codex/CI session. No production credentials, upstream requests or real devices.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';
import handler from '../api/runtime.mjs';
import { endpoint, loadMonitorPolicy, sha256 } from '../lib/network-integrity.mjs';
import { serveDashboard } from './dashboard-server.mjs';
import { monitor } from './monitor.mjs';
import { grant } from './reporting.mjs';
import { verifyReport } from './proof.mjs';

const { values:{ smoke } } = parseArgs({ options:{ smoke:{type:'boolean'} } });
const root = await mkdtemp(join(tmpdir(), 'skygrid-stage-'));
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());
process.once('SIGTERM', () => controller.abort());
process.env.SKYGRID_MONITOR_ENABLED = '1';
process.env.SKYGRID_MONITOR_SECRET = randomBytes(32).toString('hex');
delete process.env.SKYGRID_INGEST_SECRET;
const gateway = createServer((req,res) => {
  if (req.url !== endpoint || req.method !== 'POST' || req.headers.host !== '127.0.0.1:' + gateway.address().port) {
    res.writeHead(404); return res.end();
  }
  handler(req,res).catch(() => { res.writeHead(500); res.end(); });
});
gateway.listen(0,'127.0.0.1');
await once(gateway,'listening');
const origin = 'http://127.0.0.1:' + gateway.address().port;
process.env.SKYGRID_MONITOR_ORIGIN = origin;
let viewer, latest, accepted=0;
try {
  viewer = await serveDashboard(() => latest);
  const url = 'http://127.0.0.1:' + viewer.address().port;
  if (!smoke) console.log('Synthetic SKYGRID staging at ' + url + ' for up to 10 minutes. Ctrl+C stops it.');
  const page = await fetch(url);
  assert.equal(page.status,200);
  const pageText = await page.text();
  assert.match(pageText,/Network Integrity Monitor/);
  const denied = await fetch(origin+endpoint,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({ source:'skygrid-network-integrity', type:'network.integrity.v1' })});
  assert.equal(denied.status,401);
  const pair = await monitor({ root, mode:'demo', thresholdPct:70, intervalSeconds:smoke?1:3,
    durationSeconds:600, maxSamples:smoke?8:undefined, permit:grant(origin,11) }, {
    signal:controller.signal, onReport:async ({report}, decision)=>{
      assert.equal(decision,'TRAINING_ONLY');
      latest=report;
      const res=await fetch(url+'/report.json');
      assert.equal(res.status,200);
      assert.deepEqual(await res.json(),report);
      accepted++;
    }
  });
  if (!controller.signal.aborted) {
    const reportBytes=await readFile(join(root,'artifacts/pnpk/proofs/network-integrity.json'));
    const receipt=JSON.parse(await readFile(join(root,'artifacts/pnpk/packages/network-integrity.pnpk')));
    assert.ok(verifyReport(JSON.parse(reportBytes),receipt,loadMonitorPolicy()));
    assert.equal(receipt.proof_sha256,sha256(reportBytes));
    assert.deepEqual(pair.receipt,receipt);
    const states=pair.report.samples.map(s=>s.status);
    if(smoke)assert.deepEqual(states,['OK','OK','OK','OK','DEGRADED','DEGRADED','DEGRADED','OK']);
    console.log(JSON.stringify({ result:'PASS', mode:'synthetic_loopback', dashboardSha256:sha256(pageText),
      accepted, unauthenticatedStatus:denied.status, decision:'TRAINING_ONLY',states,
      receiptId:receipt.receipt_id, verified:true, execution:false, root }));
  }
} finally {
  gateway.close();gateway.closeAllConnections();
  viewer?.close();viewer?.closeAllConnections();
  delete process.env.SKYGRID_MONITOR_SECRET;
}
