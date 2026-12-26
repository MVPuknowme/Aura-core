'use strict';

const byId = (id) => document.getElementById(id);
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = (cents) => usd.format(cents / 100);
const validAmount = (n) => Number.isSafeInteger(n) && n >= 0;
const reasons = new Map([
  ['rights_not_verified', 'Usage rights could not be verified.'],
  ['unsafe_data', 'This report fails the data safety checks.'],
  ['stale_evidence', 'The supporting evidence is out of date.'],
  ['no_matching_bid', 'No buyer offered a matching bid.'],
  ['below_reserve', 'The bids fall below the minimum price.'],
  ['already_matched', 'This sample has already settled in this server session.'],
  ['best_eligible_bid', 'The highest eligible bid is shown. This preview leaves the sample available.'],
  ['simulated_match', 'The local match is complete. Save the receipt before changing reports.'],
]);
let assets = new Map();
let receipt = null;
let controller;
let processing = false;
let approvedPreview = null;
const settled = new Set();

function eth(wei) {
  if (wei === null) return '—';
  const padded = wei.padStart(19, '0');
  const fractional = padded.slice(-18).replace(/0+$/, '');
  return padded.slice(0, -18) + (fractional ? '.' + fractional : '') + ' ETH';
}

async function json(path, options = {}) {
  const response = await fetch(path, {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
    ...options,
  });
  if (!response.ok) throw new Error();
  return response.json();
}

function clearResult(message, error = false) {
  approvedPreview = receipt = null;
  byId('error').hidden = !error;
  byId('error').textContent = error ? message : '';
  byId('download').disabled = byId('simulate').disabled = true;
  byId('status').textContent = error ? 'Unavailable' : 'Checking';
  byId('quote-title').textContent = 'Match preview';
  byId('reason').textContent = error ? 'No current result.' : message;
  delete byId('decision').dataset.state;
  for (const id of ['bid', 'buyer', 'credits', 'owner', 'fee', 'eth', 'realized', 'hash'])
    byId(id).textContent = '—';
  byId('compared').textContent = '';
  byId('bids').replaceChildren();
  byId('bid-table').hidden = true;
  byId('empty').hidden = false;
  byId('empty').textContent = error ? 'Results unavailable.' : 'Checking eligibility…';
}

function showMarket(market) {
  if (
    market.mode !== 'simulation' ||
    !validAmount(market.ethUsdCents) ||
    market.ethUsdCents === 0 ||
    !Array.isArray(market.assets) ||
    !market.assets.length ||
    !market.assets.every((a) => /^mock-[a-z0-9-]{1,48}$/.test(a.id) && validAmount(a.reserveCents))
  ) {
    throw new Error();
  }
  assets = new Map(market.assets.map((a) => [a.id, a]));
  byId('count').textContent = assets.size + (assets.size === 1 ? ' sample' : ' samples');
  byId('asset').replaceChildren(...market.assets.map((a) => new Option(a.label, a.id)));
  if (assets.has('mock-weather')) byId('asset').value = 'mock-weather';
  byId('rate').textContent = 'Sample exchange rate · 1 ETH = ' + money(market.ethUsdCents);
  byId('selection').disabled = false;
}

function listBids(result) {
  byId('compared').textContent = result.compared + ' compared';
  const bids = [...result.eligibleBids].sort((a, b) => b.priceCents - a.priceCents);
  byId('empty').hidden = bids.length > 0;
  byId('empty').textContent = 'No eligible bids for this report and condition.';
  byId('bid-table').hidden = !bids.length;
  for (const bid of bids) {
    const tr = document.createElement('tr');
    if (bid.buyer === result.buyer) tr.className = 'chosen';
    tr.insertCell().textContent = bid.buyer;
    tr.insertCell().textContent = money(bid.priceCents);
    byId('bids').append(tr);
  }
}

function render(result, input) {
  const hold = result.status === 'HOLD';
  const simulated = result.status === 'SIMULATED';
  const expected = input.mode === 'simulate' ? 'SIMULATED' : 'QUOTED';
  const amounts = [
    result.credits,
    result.compared,
    result.grossCents,
    result.ownerCents,
    result.skygridCents,
  ];
  if (
    (!hold && result.status !== expected) ||
    result.realizedCents !== 0 ||
    !amounts.every(validAmount) ||
    result.ownerCents + result.skygridCents !== result.grossCents ||
    !Array.isArray(result.eligibleBids) ||
    !result.eligibleBids.every((b) => validAmount(b.priceCents)) ||
    result.receipt?.signed !== false ||
    !/^[0-9a-f]{64}$/.test(result.receipt.sha256) ||
    (hold
      ? result.estimatedWei !== null
      : typeof result.estimatedWei !== 'string' || !/^\d+$/.test(result.estimatedWei))
  ) {
    throw new Error();
  }
  if (simulated || result.reason === 'already_matched') settled.add(input.asset);
  byId('decision').dataset.state = result.status;
  byId('status').textContent = result.status;
  byId('quote-title').textContent = simulated
    ? 'Simulated settlement'
    : hold
      ? 'Match on hold'
      : 'Match preview';
  byId('reason').textContent = reasons.get(result.reason) ?? result.reason;
  byId('credits').textContent = String(result.credits);
  byId('eth').textContent = eth(result.estimatedWei);
  byId('buyer').textContent = result.buyer ?? 'None';
  byId('bid').textContent = money(result.grossCents);
  byId('owner').textContent = money(result.ownerCents);
  byId('fee').textContent = money(result.skygridCents);
  byId('realized').textContent = money(result.realizedCents);
  listBids(result);
  receipt = result.receipt;
  byId('hash').textContent = receipt.sha256;
  byId('download').disabled = false;
  if (
    result.status === 'QUOTED' &&
    assets.get(input.asset).rights === true &&
    input.scenario === 'normal' &&
    !settled.has(input.asset) &&
    result.eligibleBids.some((b) => b.buyer === result.buyer && b.priceCents === result.grossCents)
  ) {
    approvedPreview = input;
    byId('simulate').disabled = false;
  }
}

async function translate(mode) {
  if (processing) return;
  const sample = assets.get(byId('asset').value);
  const scenario = document.querySelector('input[name=scenario]:checked').value;
  if (!sample) return;
  const input = { asset: sample.id, scenario, mode };
  const simulate = mode === 'simulate';
  if (simulate && (approvedPreview?.asset !== input.asset || approvedPreview.scenario !== scenario))
    return;
  processing = simulate;
  byId('selection').disabled = simulate;
  controller?.abort();
  const request = new AbortController();
  controller = request;
  clearResult(simulate ? 'Simulating a single match…' : 'Comparing sample bids…');
  byId('reserve').textContent = money(sample.reserveCents);
  byId('quality').textContent = String(sample.quality);
  byId('rights').textContent = sample.rights ? 'Granted' : 'Missing';
  byId('rights').dataset.rights = String(sample.rights);
  byId('unit').textContent = sample.category + ' · ' + sample.unit;
  try {
    const result = await json('/api/v1/translate', {
      method: 'POST',
      body: JSON.stringify(input),
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
    });
    if (!request.signal.aborted) render(result, input);
  } catch {
    if (!request.signal.aborted)
      clearResult(
        simulate
          ? 'The simulation result is uncertain. Refresh the preview to check this sample before retrying.'
          : 'No usable quote returned. Refresh the preview to retry.',
        true,
      );
  } finally {
    if (simulate) {
      processing = false;
      byId('selection').disabled = false;
    }
  }
}

byId('selection').addEventListener('change', () => translate('preview'));
byId('refresh').addEventListener('click', () => translate('preview'));
byId('simulate').addEventListener('click', () => translate('simulate'));
byId('download').addEventListener('click', () => {
  if (!receipt) return;
  const blob = new Blob([JSON.stringify(receipt, null, 2) + '\n'], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'SKYGRID-market-' + receipt.sha256.slice(0, 12) + '.pnpk';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
});

json('/api/v1/markets')
  .then((market) => {
    showMarket(market);
    translate('preview');
  })
  .catch(() =>
    clearResult('Cannot load the simulated market. Check the local server and reload this page.', true),
  );
