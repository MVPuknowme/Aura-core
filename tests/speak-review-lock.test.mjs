import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

function harness({ forged = false, throws = false, savedGate = null } = {}) {
  const elements = new Map();
  const handlers = new Map();
  const events = [];
  const calls = { speak: 0, start: 0, abort: 0, stop: 0, cancel: 0 };
  const recognitions = [];
  const storage = new Map();
  if (savedGate != null) storage.set('aura.speak.gate', savedGate ? 'on' : 'off');
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      textContent: '', value: id === 'speech-text' ? 'speak hello' : '1', disabled: false,
      classList: { toggle() {}, add() {}, remove() {} },
      setAttribute(key, value) { this[key] = value; },
      addEventListener(name, fn) { this[name] = fn; },
      replaceChildren() {}, appendChild() {}, focus() {},
    });
    return elements.get(id);
  }
  const document = { getElementById: element, createElement: () => element('option'),
    documentElement: { dataset: { speakEnabled: forged ? 'true' : 'false' } } };
  class Recognition {
    constructor() { recognitions.push(this); }
    start() { calls.start++; }
    abort() { calls.abort++; if (throws) throw new Error('already ending'); }
    stop() { calls.stop++; if (throws) throw new Error('already ending'); }
  }
  const window = {
    localStorage: {
      getItem(key) { return storage.has(key) ? storage.get(key) : null; },
      setItem(key, value) { storage.set(key, String(value)); }
    },
    SpeechRecognition: Recognition,
    SPEAK_APPROVALS: { medical: true, legal: true, consent: true },
    speechSynthesis: { getVoices: () => [],
      cancel() { calls.cancel++; if (throws) throw new Error('unavailable'); },
      speak() { calls.speak++; }, pause() {}, resume() {} },
    setTimeout() {},
    addEventListener(name, fn) { handlers.set(name, fn); },
    dispatchEvent(event) { events.push(event); handlers.get(event.type)?.(event); },
  };
  const context = { window, document, navigator: { language: 'en-US', clipboard: { writeText: async () => {} } },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    SpeechSynthesisUtterance: class {},
    pickCalibrationTarget: () => 'test phrase', gradeCalibration: () => { throw new Error('must not grade'); } };
  function app() { runInNewContext(readFileSync(new URL('../apps/speak/app.js', import.meta.url), 'utf8'), context); }
  function calibration() {
    const source = readFileSync(new URL('../apps/speak/calibration-ui.mjs', import.meta.url), 'utf8');
    runInNewContext(source.replace(/^import .*;\n/, ''), context);
  }
  return { app, calibration, element, document, window, calls, events, recognitions, storage };
}

test('Speak gate switch defaults off and turns Speak on without auto-starting microphone capture', () => {
  const h = harness(); h.app(); h.calibration();

  assert.equal(h.document.documentElement.dataset.speakGateOpen, 'false');
  assert.equal(h.document.documentElement.dataset.speakEnabled, 'false');
  assert.equal(h.element('privacy-gate-state').textContent, 'OFF');
  assert.equal(h.element('master-state').textContent, 'OFF');
  assert.equal(h.calls.start, 0);

  h.element('privacy-gate-toggle').click();

  assert.equal(h.document.documentElement.dataset.speakGateOpen, 'true');
  assert.equal(h.document.documentElement.dataset.speakEnabled, 'true');
  assert.equal(h.element('privacy-gate-state').textContent, 'ON');
  assert.equal(h.element('master-state').textContent, 'ON');
  assert.equal(h.calls.start, 0);
});


test('saved ON gate restores Speak ready across reopen without auto-starting microphone capture', () => {
  const first = harness();
  first.app();
  first.element('privacy-gate-toggle').click();
  assert.equal(first.storage.get('aura.speak.gate'), 'on');

  const reopened = harness({ savedGate: true });
  reopened.app();
  reopened.calibration();

  assert.equal(reopened.document.documentElement.dataset.speakGateOpen, 'true');
  assert.equal(reopened.document.documentElement.dataset.speakEnabled, 'true');
  assert.equal(reopened.element('privacy-gate-state').textContent, 'ON');
  assert.equal(reopened.element('master-state').textContent, 'ON');
  assert.equal(reopened.calls.start, 0);
});

test('turning gate OFF persists the changed circumstance across reopen', () => {
  const h = harness({ savedGate: true });
  h.app();
  assert.equal(h.document.documentElement.dataset.speakGateOpen, 'true');

  h.element('privacy-gate-toggle').click();
  assert.equal(h.storage.get('aura.speak.gate'), 'off');

  const reopened = harness({ savedGate: false });
  reopened.app();
  assert.equal(reopened.document.documentElement.dataset.speakGateOpen, 'false');
  assert.equal(reopened.document.documentElement.dataset.speakEnabled, 'false');
  assert.equal(reopened.element('privacy-gate-state').textContent, 'OFF');
  assert.equal(reopened.element('master-state').textContent, 'OFF');
  assert.equal(reopened.calls.start, 0);
});

test('calibration starts only after explicit ATTEMPT READ action', () => {
  const h = harness({ forged: true }); h.calibration();
  assert.equal(h.calls.start, 0);
  h.window.dispatchEvent({ type: 'speak:master', detail: { enabled: true } });
  h.element('calibration-button').click();
  assert.equal(h.calls.start, 1);
});

test('closing privacy gate disables active controls and preserves transcript against forced Clear', () => {
  const h = harness(); h.app();
  h.element('privacy-gate-toggle').click();
  h.element('transcript').textContent = 'Existing transcript';
  h.element('privacy-gate-toggle').click();

  assert.equal(h.document.documentElement.dataset.speakGateOpen, 'false');
  assert.equal(h.document.documentElement.dataset.speakEnabled, 'false');
  assert.equal(h.element('clear-button').disabled, true);

  h.element('clear-button').disabled = false;
  const result = h.element('clear-button').click();
  assert.equal(h.element('transcript').textContent, 'Existing transcript');
  assert.equal(result, false);
  assert.equal(h.element('stt-status').textContent, 'Gate closed');
});

test('stop controls remain available and do not need approval', () => {
  const h = harness(); h.app();
  assert.equal(h.element('stop-button').disabled, false);
  assert.equal(h.element('stop-listen-button').disabled, false);
  const cancels = h.calls.cancel;
  h.element('stop-button').click();
  h.element('stop-listen-button').click();
  assert.ok(h.calls.cancel > cancels);
  assert.ok(h.calls.abort + h.calls.stop > 0);
});

test('termination errors cannot prevent OFF state and off-event delivery', () => {
  const h = harness({ throws: true });
  assert.doesNotThrow(() => h.app());
  assert.doesNotThrow(() => h.element('master-toggle').click());
  assert.equal(h.document.documentElement.dataset.speakEnabled, 'false');
  assert.equal(h.events.at(-1).detail.enabled, false);
  assert.doesNotThrow(() => h.element('stop-listen-button').click());
});


test('closing the privacy gate forces an immediate stop path', () => {
  const h = harness(); h.app();
  h.element('privacy-gate-toggle').click();
  const cancelsBefore = h.calls.cancel;
  const stopsBefore = h.calls.abort + h.calls.stop;
  h.element('privacy-gate-toggle').click();

  assert.equal(h.document.documentElement.dataset.speakGateOpen, 'false');
  assert.equal(h.document.documentElement.dataset.speakEnabled, 'false');
  assert.ok(h.calls.cancel > cancelsBefore);
  assert.ok(h.calls.abort + h.calls.stop > stopsBefore);
  assert.equal(h.element('master-toggle').disabled, true);
  assert.equal(h.element('stop-button').disabled, false);
  assert.equal(h.element('stop-listen-button').disabled, false);
});
