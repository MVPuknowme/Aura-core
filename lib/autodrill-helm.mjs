import { createHash, createPublicKey, verify } from 'node:crypto';
import { canonicalPayload, SKYGRID_SOFTWARE_OWNER_ID } from './autodrill-lease-use.mjs';
import { planRegionalLeaseFabric } from './autodrill-regional-lease-fabric.mjs';
import { createWatchOnlyWallet } from './skygrid-watch-only-wallet.mjs';

const limits = { cpu_threads: 4096, memory_mb: 16777216, storage_gb: 10000000, gpu_count: 256 };
export const digest = value => 'sha256:' + createHash('sha256').update(canonicalPayload(value)).digest('hex');
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(value);
const fresh = (p, now) => Number.isSafeInteger(now) && Number.isSafeInteger(p.at) &&
  Number.isSafeInteger(p.until) && p.at <= now && now < p.until && p.until - p.at <= 300000;

function publicKey(pem) {
  if (typeof pem !== 'string' || !pem.startsWith('-----BEGIN PUBLIC KEY-----')) throw Error();
  return createPublicKey(pem);
}

function check(envelope, key, schema, now) {
  const p = envelope.payload;
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519' ||
      p.schema !== schema || !fresh(p, now) || typeof envelope.signature !== 'string' ||
      !verify(null, Buffer.from(canonicalPayload(p)), key, Buffer.from(envelope.signature, 'base64'))) {
    throw new Error('unverified');
  }
  return p;
}

function resources(row, demand) {
  return Object.entries(limits).every(([k, max]) =>
    Number.isSafeInteger(row[k]) && row[k] >= (demand ? demand[k] : k === 'gpu_count' ? 0 : 1)
    && row[k] <= max);
}

function suitable(c, job) {
  return id(c.offer_id) && id(c.provider) && c.region === job.region &&
    c.resource_class === 'compute' && resources(c, job.demand) &&
    Number.isSafeInteger(c.time_tier_hours) && c.time_tier_hours >= job.hours &&
    Number.isFinite(c.health_score) && Number.isFinite(c.latency_ms) &&
    c.commercial_model === 'shared_capacity_revenue_share' && c.upfront_capacity_cost_usd === 0 &&
    c.skygrid_fee_bps === 350 && c.capacity_owner_share_bps === 9650 &&
    c.pnpk_preflight_decision === 'ROUTE_APPROVED' &&
    typeof c.pnpk_receipt_hash === 'string' && /^sha256:[a-f0-9]{64}$/.test(c.pnpk_receipt_hash) &&
    ['active', 'approved_pending_activation'].includes(c.owner_agreement_status);
}

// Only a local operator supplies dependencies. Request data never selects keys, URLs or transport.
export async function planHelm(envelope, trusted = {}) {
  const { clock = Date.now, readService, fetchImpl, wallet } = trusted;
  let stage = 1;
  const finish = (reason, fields = {}) => {
    const report = {
      schema: 'skygrid.helm.plan.v1', mode: 'controlled_pilot', stage, reason,
      status: reason === 'candidate_found' ? 'REVIEW_ONLY' : 'HOLD',
      execution_allowed: false, wallet_signing: false, payment_execution: false,
      provisioning: false, production_failover: false, broadcast: false, ...fields
    };
    return { ...report, checksum: digest(report) };
  };
  try {
    const owner = publicKey(trusted.ownerPublicKey);
    const job = check(structuredClone(envelope), owner, 'skygrid.helm.operator.v1', clock());
    if (job.operator !== SKYGRID_SOFTWARE_OWNER_ID || job.intent !== 'read_and_plan' ||
        !id(job.id) || !id(job.region) || !resources(job.demand) ||
        !Number.isSafeInteger(job.hours) || job.hours < 1 || job.hours > 8760 ||
        !['scroll','base'].includes(job.network) || job.network !== wallet.network ||
        job.wallet_hash !== digest(wallet.address.toLowerCase()) ||
        job.service_hash !== digest(new URL(trusted.serviceUrl).href) ||
        job.rpc_hash !== digest(new URL(wallet.rpcUrl).href)) return finish('operator_scope_mismatch');
    const binding = digest(job);
    const target = new URL(trusted.serviceUrl);
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) {
      return finish('service_target_invalid');
    }
    const config = { ...wallet };
    createWatchOnlyWallet(config); // Reject invalid public configuration before service I/O.
    stage = 2;
    const service = publicKey(trusted.servicePublicKey);
    if (owner.equals(service)) return finish('independent_service_required');
    const inventory = check(structuredClone(await readService(binding, trusted.serviceUrl)), service,
      'skygrid.helm.inventory.v1', clock());
    if (!fresh(job, clock()) || inventory.job_hash !== binding || inventory.healthy !== true ||
        inventory.network !== job.network || !Array.isArray(inventory.offers) ||
        inventory.offers.length > 64) return finish('service_unavailable');
    const ids = inventory.offers.map(c => c.offer_id);
    if (new Set(ids).size !== ids.length) return finish('ambiguous_offer');
    if (typeof fetchImpl !== 'function') return finish('transport_required');
    const reader = createWatchOnlyWallet({ ...config, fetchImpl: async (url, options) => {
      if (!fresh(job, clock()) || !fresh(inventory, clock())) throw new Error('expired');
      if (JSON.parse(options.body).method === 'eth_getBalance') stage = 3;
      return fetchImpl(url, options);
    } });
    const observation = await reader.getSnapshot();
    if (!fresh(job, clock()) || !fresh(inventory, clock())) return finish('expired');
    stage = 4;
    const candidates = inventory.offers.filter(c => suitable(c, job))
      .map(c => ({ ...c, activation_grant_present: false }));
    const plan = planRegionalLeaseFabric({ candidates, generatedAt: new Date(clock()).toISOString(),
      policy: { max_regional_agents: 1 } });
    const pad = plan.selected[0];
    if (!pad) return finish('no_eligible_build_pad');
    return finish('candidate_found', {
      job_hash: binding, inventory_hash: digest(inventory), plan_hash: plan.plan_hash,
      network: job.network, chain_id: observation.network.chainId, block: observation.block.number,
      wallet_observed: true, ownership_verified: false, offer_id: pad.offer_id,
      region: pad.region, pnpk_receipt_hash: pad.pnpk_receipt_hash
    });
  } catch {
    return finish(['', 'operator_unverified', 'service_or_chain_unverified',
      'wallet_read_failed', 'invalid_inventory'][stage]);
  }
}
