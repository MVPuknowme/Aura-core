'use strict';

const byId = (id) => document.getElementById(id);
const form = byId('planner');
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const price = (cents) => usd.format(cents / 100);
const descriptions = new Map([
  ['primary_ready', 'The primary meets the requested capacity and health limits.'],
  ['primary_down', 'The primary is offline.'],
  ['primary_degraded', 'The primary is below the required health threshold.'],
  ['primary_unknown', 'The primary has no reliable health reading. Hold for fresh evidence.'],
  ['standby_down', 'The standby is offline.'],
  ['no_qualified_capacity', 'No eligible node can serve this request.'],
  ['insufficient_capacity', 'The node cannot supply the requested resources.'],
  ['shared_failure_domain', 'The region or failure domain overlaps the primary.'],
  ['consent_revoked', 'Owner consent is missing or revoked.'],
  ['owner_busy', 'The owner is using the node.'],
  ['owner_stop', 'The owner stopped sharing.'],
  ['window_too_short', 'The offer expires before the lease would end.'],
  ['stale_observation', 'The last observation is out of date.'],
  ['invalid_observation', 'The health reading is invalid.'],
  ['outside_health_limits', 'Health or latency is outside the allowed range.'],
]);
const explain = (code) => descriptions.get(code) ?? code;
const labels = new Map([
  ['cpu', 'CPU'],
  ['memory', 'Memory'],
  ['storage', 'Storage'],
  ['gpu', 'GPU'],
]);
let pool = new Map();
let receipt = null;
let request;
let timer;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function capacity(c) {
  return (
    [
      c.threads && c.threads + (c.threads === 1 ? ' thread' : ' threads'),
      c.ramMiB && c.ramMiB / 1024 + ' GiB RAM',
      c.storageGB && c.storageGB + ' GB storage',
      c.gpus && c.gpus + (c.gpus === 1 ? ' GPU' : ' GPUs'),
    ]
      .filter(Boolean)
      .join(' · ') || 'Base capacity'
  );
}

function option(group, value, active) {
  const label = element('label');
  const input = element('input');
  input.type = group === 'addons' ? 'checkbox' : 'radio';
  input.name = group;
  input.value = value;
  input.checked = active;
  label.append(input);
  return label;
}

function renderCatalog(catalog) {
  pool = new Map(catalog.nodes.map((n) => [n.id, n]));
  if (!pool.size || !catalog.tiers.length) throw new Error();
  const first = pool.has('mock-device-01') ? 'mock-device-01' : catalog.nodes[0].id;
  byId('count').textContent = pool.size + (pool.size === 1 ? ' fixture' : ' fixtures');
  byId('nodes').replaceChildren(
    ...catalog.nodes.map((n) => {
      const card = option('primary', n.id, first === n.id);
      card.className = 'item';
      const body = element('span', undefined, 'item-body');
      const head = element('span', undefined, 'node-head');
      head.append(element('strong', n.id), element('span', n.kind));
      body.append(
        head,
        element('small', n.region + ' · ' + n.domain),
        element('small', capacity(n.limits)),
      );
      if (!n.consent || !n.idle) {
        body.append(element('small', !n.consent ? 'Consent missing' : 'Busy', 'warning'));
      }
      card.append(body);
      return card;
    }),
  );
  const hours = catalog.tiers.includes(4) ? 4 : catalog.tiers[0];
  byId('tiers').replaceChildren(
    ...catalog.tiers.map((h) => {
      const choice = option('hours', h, hours === h);
      choice.append(element('span', h + ' hr'));
      return choice;
    }),
  );
  byId('addons').replaceChildren(
    ...catalog.addons.map((a) => {
      const card = option('addons', a.id, false);
      card.className = 'item';
      const body = element('span', undefined, 'item-body');
      const detail = a.id === 'gpu' ? a.label : '+' + capacity(a);
      body.append(element('strong', labels.get(a.id) ?? a.label), element('small', detail));
      card.append(body);
      return card;
    }),
  );
  byId('scenario').disabled = false;
}

function reset(reason, error = false) {
  receipt = null;
  byId('download').disabled = true;
  byId('excluded-panel').hidden = true;
  byId('excluded').replaceChildren();
  delete byId('decision').dataset.state;
  byId('status').textContent = error ? 'Unavailable' : 'Checking';
  byId('reason').textContent = error ? 'No current result.' : reason;
  byId('error').hidden = !error;
  byId('error').textContent = error ? reason : '';
  for (const id of ['selected', 'standby', 'requested', 'owner', 'fee', 'billed', 'hash'])
    byId(id).textContent = '—';
  for (const id of ['selected-meta', 'standby-meta']) byId(id).textContent = '';
}

function render(plan, gross) {
  const q = plan.quote;
  if (
    plan.allowedToExecute !== false ||
    !['PRIMARY', 'BACKUP', 'HOLD'].includes(plan.status) ||
    !/^[0-9a-f]{64}$/i.test(plan.receipt?.sha256) ||
    plan.receipt.signed !== false ||
    q.billedCents !== 0 ||
    ![q.grossCents, q.ownerCents, q.skygridCents].every((x) => Number.isSafeInteger(x) && x >= 0) ||
    q.grossCents !== gross ||
    q.ownerCents + q.skygridCents !== gross ||
    (plan.status === 'HOLD' ? plan.selected !== null : !pool.has(plan.selected)) ||
    (plan.standby !== null && !pool.has(plan.standby))
  )
    throw new Error();
  byId('decision').dataset.state = plan.status;
  byId('status').textContent = plan.status;
  for (const id of ['selected', 'standby']) {
    const item = pool.get(plan[id]);
    byId(id).textContent = item ? item.id : 'None';
    byId(id + '-meta').textContent = item ? item.region + ' · ' + item.domain : '';
  }
  byId('reason').textContent = explain(plan.reason);
  byId('requested').textContent = capacity(plan.requested);
  byId('excluded-panel').hidden = plan.excluded.length === 0;
  byId('excluded-count').textContent = 'Excluded nodes (' + plan.excluded.length + ')';
  byId('excluded').replaceChildren(
    ...plan.excluded.map((row) => element('li', row.id + ' — ' + explain(row.reason))),
  );
  byId('owner').textContent = price(q.ownerCents);
  byId('fee').textContent = price(q.skygridCents);
  byId('billed').textContent = price(q.billedCents);
  byId('hash').textContent = plan.receipt.sha256;
  receipt = plan.receipt;
  byId('download').disabled = false;
}

async function localJson(path, options = {}) {
  const response = await fetch(path, {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    ...options,
  });
  if (!response.ok) throw new Error();
  return response.json();
}

function check(delay = 0) {
  clearTimeout(timer);
  request?.abort();
  reset('Checking the sample pool…');
  const fields = new FormData(form);
  const value = fields.get('gross').trim();
  const cents = Math.round(Number(value) * 100);
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(value) || cents > 100000000) {
    reset('Enter a USD amount from 0 to 1,000,000 with up to two decimal places.', true);
    return;
  }
  const body = {
    primary: fields.get('primary'),
    hours: Number(fields.get('hours')),
    addons: fields.getAll('addons'),
    scenario: fields.get('scenario'),
    revenueCents: cents,
  };
  const controller = new AbortController();
  request = controller;
  timer = setTimeout(async () => {
    try {
      const data = await localJson('/api/v1/plan', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      });
      if (!controller.signal.aborted) render(data, cents);
    } catch {
      if (!controller.signal.aborted)
        reset('The local planner returned no usable simulation. Run the check again.', true);
    }
  }, delay);
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (pool.size) check();
});
form.addEventListener('input', (event) => {
  if (pool.size) check(event.target.id === 'gross' ? 300 : 0);
});
byId('download').addEventListener('click', () => {
  if (!receipt) return;
  const blob = new Blob([JSON.stringify(receipt, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = element('a');
  a.href = url;
  a.download = 'SKYGRID-plan-' + receipt.sha256.slice(0, 12) + '.pnpk';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
});

localJson('/api/v1/catalog', { signal: AbortSignal.timeout(8000) })
  .then((catalog) => {
    renderCatalog(catalog);
    check();
  })
  .catch(() => {
    byId('count').textContent = 'Unavailable';
    reset('Cannot load the local catalog. Check the pilot server and reload this page.', true);
  });
