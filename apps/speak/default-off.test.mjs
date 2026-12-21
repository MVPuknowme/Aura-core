import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
const calibrationUi = await readFile(new URL('./calibration-ui.mjs', import.meta.url), 'utf8');
const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');

test('Speak privacy gate and master power start open', () => {
  assert.match(app, /let privacyGateOpen = true;/);
  assert.match(app, /let masterEnabled = true;/);
  assert.match(app, /setPrivacyGateOpen\(true\);/);
  assert.match(app, /setMasterEnabled\(true\);/);
});

test('calibration follows the app master state but does not auto-start recognition', () => {
  assert.match(calibrationUi, /dataset\.speakEnabled === 'true'/);
  assert.doesNotMatch(calibrationUi, /read\.start\(\);\s*$/m);
});

test('initial UI advertises open gate and enabled power', () => {
  assert.match(html, /id="privacy-gate-status"[^>]*>Session gate open<\/span>/);
  assert.match(html, /id="privacy-gate-toggle"[^>]*aria-checked="true"/);
  assert.match(html, /id="privacy-gate-state">OPEN<\/strong>/);
  assert.match(html, /id="master-status"[^>]*>On<\/span>/);
  assert.match(html, /id="master-toggle"[^>]*aria-checked="true"/);
  assert.match(html, /id="master-state">ON<\/strong>/);
});
