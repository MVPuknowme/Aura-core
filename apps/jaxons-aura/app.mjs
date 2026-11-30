import { CUE_OPTIONS, MAX_INPUT_LENGTH, interpretText, exportMetadata } from './interpretation.mjs';

const byId = id => document.getElementById(id);
const wording = byId('wording');
const profile = byId('profile');
const form = byId('wording-form');
const resultPanel = byId('result');
const announcement = byId('announcement');
let currentResult = null;
let revision = 0;
let downloadUrl = null;

for (const cue of CUE_OPTIONS) {
  const label = document.createElement('label');
  label.className = 'cue-option';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.name = 'cue';
  input.value = cue.id;
  const text = document.createElement('span');
  text.textContent = cue.label;
  label.append(input, text);
  byId('cue-options').append(label);
}

function announce(message) {
  announcement.textContent = message;
}

function selectedCues() {
  return [...form.querySelectorAll('input[name="cue"]:checked')].map(input => input.value);
}

function revokeDownload() {
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = null;
}

function updateCount() {
  const count = [...wording.value].length;
  const overLimit = count > MAX_INPUT_LENGTH;
  byId('character-count').textContent = `${count.toLocaleString('en-US')} / ${MAX_INPUT_LENGTH.toLocaleString('en-US')}`;
  byId('character-count').classList.toggle('over-limit', overLimit);
  wording.setAttribute('aria-invalid', String(overLimit));
  return count;
}

function clearError() {
  byId('input-error').textContent = '';
  byId('input-error').hidden = true;
  wording.removeAttribute('aria-errormessage');
}

function hideResult(message = 'Your exact words and a few possible readings will appear here when you’re ready.') {
  revision += 1;
  currentResult = null;
  revokeDownload();
  byId('empty-state').hidden = false;
  byId('result-content').hidden = true;
  byId('empty-description').textContent = message;
  byId('original').textContent = '';
  byId('literal').textContent = '';
  byId('possibilities').replaceChildren();
  byId('clarification').textContent = '';
  byId('uncertainty').textContent = '';
  byId('basis').textContent = '';
  byId('limits').replaceChildren();
  byId('cue-result').replaceChildren();
  byId('reported-cues').hidden = true;
  byId('result-badge').textContent = 'Yours to explore';
  byId('guide-status').textContent = 'Guide off · ready when you are';
  byId('copy-button').textContent = 'Copy question ⧉';
  byId('guide-result').querySelector('details').open = false;
  resultPanel.setAttribute('aria-labelledby', 'result-heading');
}

function invalidateResult() {
  const hadResult = currentResult !== null;
  hideResult(hadResult ? 'Something changed. Explore the wording again whenever you’re ready.' : undefined);
  clearError();
  updateCount();
  if (hadResult) announce('The previous explanation was cleared because your input or preferences changed.');
}

function showError(status) {
  hideResult();
  const message = status === 'too-long'
    ? `Please use up to ${MAX_INPUT_LENGTH.toLocaleString('en-US')} characters. Your original wording has not been shortened.`
    : 'Add the words you would like to explore, or choose an example.';
  byId('input-error').textContent = message;
  byId('input-error').hidden = false;
  wording.setAttribute('aria-invalid', 'true');
  wording.setAttribute('aria-errormessage', 'input-error');
  wording.focus();
}

function appendTextItem(container, text) {
  const item = document.createElement('li');
  item.textContent = text;
  container.append(item);
}

function showResult(result, direct = false) {
  hideResult();
  clearError();
  currentResult = result;
  byId('empty-state').hidden = true;
  byId('result-content').hidden = false;
  byId('guide-result').hidden = direct;
  byId('direct-note').hidden = !direct;
  byId('active-result-heading').textContent = direct ? 'Your words, as they are' : 'A few ways to read this';
  byId('original').textContent = result.original;
  byId('result-badge').textContent = direct ? 'Original only' : 'Possibilities, not conclusions';
  byId('guide-status').textContent = direct ? 'Guide off · original only' : 'Guide shown · local only';
  resultPanel.setAttribute('aria-labelledby', 'active-result-heading');

  if (!direct) {
    byId('literal').textContent = result.literal;
    byId('uncertainty').textContent = result.uncertainty;
    byId('clarification').textContent = result.clarification;
    byId('basis').textContent = result.basis;
    for (const possibility of result.possibilities) {
      const item = document.createElement('li');
      const heading = document.createElement('h4');
      heading.textContent = possibility.label;
      const detail = document.createElement('p');
      detail.textContent = possibility.explanation;
      item.append(heading, detail);
      byId('possibilities').append(item);
    }
    for (const cue of result.cues) {
      const item = document.createElement('li');
      const label = document.createElement('strong');
      label.textContent = `${cue.label} — reported by you. `;
      item.append(label, document.createTextNode(cue.note));
      byId('cue-result').append(item);
    }
    byId('reported-cues').hidden = result.cues.length === 0;
    for (const limit of result.limits) appendTextItem(byId('limits'), limit);
  }
  resultPanel.focus({ preventScroll: true });
  if (matchMedia('(max-width: 860px)').matches) resultPanel.scrollIntoView({ block: 'start', behavior: 'auto' });
  announce(direct ? 'Your original wording is shown without an explanation.' : `${result.possibilities.length} possible readings are ready. Your original wording is unchanged. The intended tone remains unknown.`);
}

function explore() {
  const result = interpretText({ text: wording.value, profile: profile.value, cues: selectedCues() });
  if (result.status !== 'ready') return showError(result.status);
  showResult(result);
}

form.addEventListener('submit', event => {
  event.preventDefault();
  explore();
});

wording.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    explore();
  }
});

wording.addEventListener('input', invalidateResult);
profile.addEventListener('change', invalidateResult);
byId('cue-options').addEventListener('change', invalidateResult);

for (const button of document.querySelectorAll('[data-example]')) {
  button.addEventListener('click', () => {
    wording.value = button.dataset.example;
    invalidateResult();
    wording.focus();
    announce('Example added. Choose Explore wording when you are ready.');
  });
}

byId('direct-button').addEventListener('click', () => {
  const count = updateCount();
  if (count > MAX_INPUT_LENGTH) return showError('too-long');
  if (!wording.value.trim()) return showError('empty');
  showResult({ status: 'direct', original: wording.value, characterCount: count, profile: profile.value }, true);
});

function clearEverything({ focus = true, announceChange = true } = {}) {
  form.reset();
  wording.value = '';
  hideResult();
  clearError();
  updateCount();
  if (focus) wording.focus();
  if (announceChange) announce('Wording, context, and explanations cleared. The guide is off.');
  else announcement.textContent = '';
}

byId('clear-button').addEventListener('click', () => clearEverything());

byId('copy-button').addEventListener('click', async () => {
  if (!currentResult || currentResult.status !== 'ready') return;
  const copyRevision = revision;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(currentResult.clarification);
    if (copyRevision !== revision || !currentResult) return;
    byId('copy-button').textContent = 'Question copied';
    announce('The clarification question was copied.');
  } catch {
    if (copyRevision !== revision || !currentResult) return;
    byId('copy-button').textContent = 'Select question to copy';
    announce('Clipboard access is unavailable. You can select and copy the question directly.');
  }
});

byId('export-button').addEventListener('click', () => {
  if (!currentResult) return;
  revokeDownload();
  const record = exportMetadata(currentResult);
  const blob = new Blob([`${JSON.stringify(record, null, 2)}\n`], { type: 'application/json' });
  downloadUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = 'jaxons-aura-metadata.json';
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  announce('Metadata export requested. Wording, suggestions, and contextual cues are excluded.');
});

// Avoid retaining private input in an app-controlled page restored from history.
window.addEventListener('pagehide', () => clearEverything({ focus: false, announceChange: false }));
clearEverything({ focus: false, announceChange: false });
