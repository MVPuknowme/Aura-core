import { digest, packet } from './evidence.mjs';

// Prices and balances in the built-in catalog are fixtures. No real wallet,
// live bid, commercial license or customer data is created by a match.
const assets = [
  ['weather', 'Regional weather summary', 'weather', 1000, true, 98],
  ['geo', 'Coarse mobility index', 'mobility', 1500, true, 97],
  ['network', 'Route health and latency', 'network', 700, true, 99],
  ['compute', 'Compute reliability report', 'compute', 1600, true, 98],
  ['unlicensed', 'Unverified source', 'other', 800, false, 99],
  ['unmatched', 'Unmatched energy report', 'energy', 750, true, 96],
].map(([key, label, category, reserveCents, rights, quality]) => ({
  id: 'mock-' + key,
  label,
  category,
  unit: 'aggregate report',
  reserveCents,
  rights,
  quality,
}));
const fx = 250000;
export function markets() {
  return { assets: structuredClone(assets), ethUsdCents: fx, mode: 'simulation' };
}
const integer = (n, min = 0, max = 100000000) => Number.isSafeInteger(n) && n >= min && n <= max;
const digestPattern = /^[0-9a-f]{64}$/;
const hashOK = (x) => typeof x === 'string' && digestPattern.test(x) && !/^0+$/.test(x);
const code = (x) => typeof x === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(x);
const shape = (obj, keys) =>
  obj &&
  typeof obj === 'object' &&
  !Array.isArray(obj) &&
  Object.keys(obj).sort().join('|') === keys.split(' ').sort().join('|');
const fresh = (time, at, limit) =>
  integer(time, 0, Number.MAX_SAFE_INTEGER) && time <= at && at - time <= limit;

// Match an indivisible, single-use license for one report. External metadata
// can be previewed locally, never settled by this adapter. Omit raw datasets.
export function match({ report, bids, ethUsdCents, quoteAt }, at = Date.now()) {
  if (
    !shape(
      report,
      'product category contentHash rightsHash aggregate consent commercial quality reserveCents observedAt expiresAt',
    ) ||
    !code(report.product) ||
    !code(report.category) ||
    !hashOK(report.contentHash) ||
    !integer(report.quality, 0, 100) ||
    !integer(report.reserveCents, 1) ||
    !(report.rightsHash === null || hashOK(report.rightsHash)) ||
    !Array.isArray(bids) ||
    bids.length > 64
  )
    throw new Error('invalid report envelope');
  for (const b of bids) {
    if (
      !shape(
        b,
        'buyer category contentHash rightsHash priceCents minQuality observedAt expiresAt funded',
      ) ||
      !code(b.buyer) ||
      !code(b.category) ||
      !integer(b.priceCents, 1) ||
      !integer(b.minQuality, 0, 100) ||
      !hashOK(b.contentHash) ||
      !hashOK(b.rightsHash) ||
      typeof b.funded !== 'boolean'
    )
      throw new Error('invalid bid envelope');
  }
  if (new Set(bids.map((b) => b.buyer)).size !== bids.length) throw new Error('duplicate buyer');
  const hold = (reason) => ({
    status: 'HOLD',
    reason,
    buyer: null,
    grossCents: 0,
    ownerCents: 0,
    skygridCents: 0,
    estimatedWei: null,
    credits: 0,
    compared: bids.length,
    realizedCents: 0,
    eligibleBids: [],
  });
  if (report.aggregate !== true || report.consent !== true) return hold('unsafe_data');
  if (report.commercial !== true || !hashOK(report.rightsHash)) return hold('rights_not_verified');
  if (
    !fresh(report.observedAt, at, 86400000) ||
    !integer(report.expiresAt, at + 1, Number.MAX_SAFE_INTEGER)
  )
    return hold('stale_evidence');
  const valid = bids.filter(
    (b) =>
      b.funded &&
      b.category === report.category &&
      b.contentHash === report.contentHash &&
      b.rightsHash === report.rightsHash &&
      b.minQuality <= report.quality &&
      fresh(b.observedAt, at, 60000) &&
      integer(b.expiresAt, at + 1, Number.MAX_SAFE_INTEGER),
  );
  if (!valid.length) return hold('no_matching_bid');
  const eligibleBids = valid
    .filter((b) => b.priceCents >= report.reserveCents)
    .sort((a, b) => b.priceCents - a.priceCents || a.buyer.localeCompare(b.buyer, 'en'))
    .map(({ buyer, priceCents }) => ({ buyer, priceCents }));
  if (!eligibleBids.length) return hold('below_reserve');
  const { buyer, priceCents: grossCents } = eligibleBids[0];
  const skygridCents = Math.floor((grossCents * 350) / 10000),
    ownerCents = grossCents - skygridCents;
  const estimatedWei =
    integer(ethUsdCents, 1, 1000000000) && fresh(quoteAt, at, 59999)
      ? ((BigInt(ownerCents) * 10n ** 18n) / BigInt(ethUsdCents)).toString()
      : null;
  return {
    status: 'QUOTED',
    reason: 'best_eligible_bid',
    buyer,
    grossCents,
    ownerCents,
    skygridCents,
    estimatedWei,
    credits: 0,
    compared: bids.length,
    realizedCents: 0,
    eligibleBids,
  };
}

export function marketInput(asset, scenario, at) {
  const p = assets.find((n) => n.id === asset);
  if (!p || !['normal', 'stale', 'no_bid', 'below_floor'].includes(scenario))
    throw new Error('invalid fixture');
  const contentHash = digest({ product: p.id, version: 1, dataset: 'synthetic-only' });
  const rightsHash = digest({ contentHash, grant: 'mock-single-report-review' });
  const report = {
    product: p.id,
    category: p.category,
    contentHash,
    rightsHash: p.rights ? rightsHash : null,
    aggregate: true,
    consent: true,
    commercial: p.rights,
    quality: p.quality,
    reserveCents: p.reserveCents,
    observedAt: at - 5000,
    expiresAt: scenario === 'stale' ? at - 1 : at + 300000,
  };
  const bids =
    asset === 'mock-unmatched' || scenario === 'no_bid'
      ? []
      : ['west', 'east'].map((suffix, i) => ({
          buyer: 'mock-buyer-' + suffix,
          category: p.category,
          contentHash,
          rightsHash,
          priceCents: p.reserveCents + (scenario === 'below_floor' ? -25 : [50, 200][i]),
          minQuality: 95,
          observedAt: at - 1000,
          expiresAt: at + 45000,
          funded: true,
        }));
  return { report, bids, ethUsdCents: fx, quoteAt: at };
}
export function marketSession() {
  const seen = new Set();
  return (input, at = Date.now()) => {
    if (!shape(input, 'asset mode scenario') || !['preview', 'simulate'].includes(input.mode))
      throw new Error('invalid translation');
    const envelope = marketInput(input.asset, input.scenario, at);
    let result = match(envelope, at);
    const identity = envelope.report.contentHash;
    if (seen.has(identity)) {
      result = { ...match({ ...envelope, bids: [] }, at), reason: 'already_matched' };
    } else if (input.mode === 'simulate' && result.status === 'QUOTED') {
      result = { ...result, status: 'SIMULATED', reason: 'simulated_match', credits: 1 };
    }
    const proof = {
      kind: 'analytics-translation',
      mode: 'mock_only',
      request: { ...input },
      inputHash: digest(envelope),
      reportHash: identity,
      rightsHash: envelope.report.rightsHash,
      ethUsdCents: fx,
      priceSource: 'synthetic fixture',
      unit: 'one aggregate report',
      walletCredit: 0,
      ethTransferredWei: '0',
      allowedToExecute: false,
      licenseVerifiedInProduction: false,
      realizedCents: 0,
      ...result,
    };
    const receipt = packet(proof, new Date(at).toISOString());
    if (result.credits === 1) seen.add(identity);
    return { ...result, receipt };
  };
}
