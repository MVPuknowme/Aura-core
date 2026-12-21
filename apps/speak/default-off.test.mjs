import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
const calibrationUi = await readFile(new URL('./calibration-ui.mjs', import.meta.url), 'utf8');
const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');

test('Speak gate defaults off only when there is no saved user choice', () => {
  assert.match(app, /const gateStorageKey = 'aura\.speak\.gate';/);
  assert.match(app, /let privacyGateOpen = false;/);
  assert.match(app, /readSavedGatePreference\(\)/);
  assert.match(app, /setPrivacyGateOpen\(readSavedGatePreference\(\), \{ persist: false \}\);/);
  assert.match(app, /setItem\(gateStorageKey, enabled \? 'on' : 'off'\)/);
});

test('calibration follows the app master state but does not auto-start recognition', () => {
  assert.match(calibrationUi, /dataset\.speakEnabled === 'true'/);
  assert.doesNotMatch(calibrationUi, /read\.start\(\);\s*$/m);
});

test('first-render UI advertises gate switch and power off before saved state is restored', () => {
  assert.match(html, /id="privacy-gate-status"[^>]*>Locked<\/span>/);
  assert.match(html, /id="privacy-gate-toggle"[^>]*aria-checked="false"/);
  assert.match(html, /id="privacy-gate-state">OFF<\/strong>/);
  assert.match(html, /id="master-status"[^>]*>Off<\/span>/);
  assert.match(html, /id="master-toggle"[^>]*aria-checked="false"/);
  assert.match(html, /id="master-state">OFF<\/strong>/);
});
