// Exercise the inline UI code, without a browser, external runtime or network.
// The mock only checks the DOM model. It does not verify rendering or touch.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { sealReport } from './proof.mjs';

const html = readFileSync(new URL('dashboard.html', import.meta.url), 'utf8');
// Load the one trusted module from our checked-in fixture. This deliberately
// rejects format changes instead of treating HTML as a sanitization boundary.
const lines = html.split(/\r?\n/);
const first = lines.indexOf('<script>');
const last = lines.indexOf('</script>');
assert.ok(first > 0 && last > first && lines.lastIndexOf('<script>') === first);
const src = lines.slice(first + 1, last).join('\n');

class Element {
  constructor(width) {
    this.children = [];
    this.dataset = {};
    this.classList = { toggle() {} };
    this.clientWidth = width;
    this.clientHeight = 166;
  }
  getBoundingClientRect() { return { left:0, width:this.clientWidth }; }
  get valueAsNumber() { return Number(this.value); }
  setAttribute(k,v) { this[k] = v; }
  replaceChildren() { this.children = []; }
  append(...els) { this.children.push(...els); }
  scrollIntoView() {}
}

function start(width = 300, location = { protocol: 'file:' }) {
  const ui = Object.fromEntries([...html.matchAll(/id="(.*?)"/g)].map(x => [x[1], new Element(width)]));
  const document = {
    getElementById: id => ui[id],
    createElement: () => new Element(width),
    createElementNS: () => new Element(width)
  };
  const calls = [];
  const mock = { response: undefined };
  async function fetch(url, options) {
    calls.push([url, options]);
    return { ok: true, headers: { get: () => null }, text: async () => JSON.stringify(mock.response) };
  }
  const c = vm.createContext({
    window: { addEventListener() {} }, location, document, fetch,
    setInterval() {}, setTimeout, clearTimeout, AbortController
  });
  vm.runInContext(src, c);
  const { receiptId, ...draft } = JSON.parse(vm.runInContext('JSON.stringify(demo())', c));
  draft.mode = 'windows';
  // Old synthetic timestamps model a stale report even on a machine with a different clock.
  draft.samples.forEach(s => { s.at = s.at.replace(/^2026/, '2000'); });
  draft.generatedAt = draft.generatedAt.replace(/^2026/, '2000');
  const { report } = sealReport(draft, 'a'.repeat(64));
  async function open(data) {
    ui.file.files = [{ size: 8192, text: async () => JSON.stringify(data) }];
    await ui.file.onchange();
  }
  return { ui, calls, open, report, mock, poll: c.poll };
}

for (const width of [300,610]) {
  test('dashboard demo, history, and latest at mock chart width ' + width, () => {
    const { ui, calls } = start(width);
    assert.equal(ui.signal.textContent, '87%');
    assert.equal(ui.events.children.length, 4);
    assert.equal(ui.chart.children.filter(n => n.d).length, 1);
    ui.events.children[0].onclick();
    assert.equal(ui.signal.textContent, '69%');
    assert.match(ui.advice.textContent, /access point/);
    ui.chart.onclick({clientX:34});
    assert.equal(ui.signal.textContent,'84%');
    ui.latest.onclick();
    assert.equal(ui.signal.textContent, '87%');
    assert.equal(calls.length, 0);
  });
}

test('dashboard accepts a PNPK proof, flags age, rejects extra data or markup and shows nulls', async () => {
  const { ui, calls, open, report } = start();
  await open(report);
  assert.equal(ui.digest.textContent, report.receiptId);
  assert.match(ui.status.textContent, /Stale/);
  await open({ ...report, raw: 'no' });
  assert.equal(ui.error.hidden, false);
  await open({ ...report, samples: [{ ...report.samples[0], alerts: ['<img src=x>'] }] });
  assert.equal(ui.error.hidden, false);
  await open({ ...report, samples: [{ ...report.samples[0], signalPct: null,
    status: 'UNKNOWN', bluetoothDevices: null }] });
  assert.equal(ui.error.hidden, true);
  assert.equal(ui.signal.textContent, '—');
  assert.equal(ui.events.children.length, 1);
  assert.equal(calls.length, 0);
});

test('dashboard uses loopback only, handles errors and pauses updates on import', async () => {
  const local = { protocol: 'http:', hostname: '127.0.0.1', port: '51990' };
  const remote = start(300, { ...local, hostname: 'example.org' });
  await remote.poll();
  assert.equal(remote.calls.length, 0);
  const { ui, calls, open, report, poll, mock } = start(300, local);
  mock.response = report;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/report.json');
  assert.equal(calls[0][1].credentials, 'omit');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(ui.digest.textContent, report.receiptId);
  assert.match(ui.status.textContent, /Stale/);
  mock.response = {};
  await poll();
  assert.equal(ui.error.hidden, false);
  assert.match(ui.status.textContent, /unavailable/);
  mock.response = report;
  await poll();
  assert.equal(ui.error.hidden, true);
  assert.match(ui.status.textContent, /Stale/);
  await open(report);
  await poll();
  assert.equal(calls.length, 3);
});
