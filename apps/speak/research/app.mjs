import { ResearchSession } from './session.mjs';

const session = new ResearchSession();
const $ = (id) => document.getElementById(id);
const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
const phaseLabels = { off: 'OFF', ready: 'ON', previewing: 'ON', 'awaiting-confirmation': 'ON', confirmed: 'ON' };

function announce(text) { setText('message', text); }
function render() {
  const state = session.snapshot();
  const active = state.phase !== 'off';
  setText('power-label', phaseLabels[state.phase]);
  $('power-dot').classList.toggle('on', active);
  setText('power-button', active ? 'Turn OFF' : 'Turn ON preview');
  $('power-button').setAttribute('aria-pressed', String(active));
  $('power-button').disabled = !active && (!state.consent || state.source !== 'replay');
  $('consent').checked = state.consent;
  $('replay-source').checked = state.source === 'replay';
  $('bluetooth-source').checked = state.source === 'bluetooth';
  setText('source-note', state.source === 'replay'
    ? 'No hardware is connected. The sample is a fixture for testing these controls.'
    : 'Bluetooth discovery runs in the native iPhone / iPad app. Live capture needs a compatible sensor, decoder, and verified authorization.');
  setText('measurement-value', state.source === 'replay' ? 'Synthetic fixture' : 'Not acquired');
  setText('decoder-value', state.source === 'replay' ? 'Bundled replay' : 'Not configured');
  setText('candidate-tag', state.candidate ? 'SYNTHETIC' : state.phase === 'previewing' ? 'LOADING SAMPLE' : 'WAITING');
  setText('candidate-text', state.candidate?.text || (state.phase === 'previewing' ? 'Loading a bundled sample…' : 'Start a sample session to inspect a candidate.'));
  $('candidate-text').classList.toggle('ready', Boolean(state.candidate));
  setText('confirmed-text', state.confirmedText || 'Nothing confirmed.');
  $('replay-button').disabled = !active || state.phase === 'previewing';
  $('confirm-button').disabled = state.phase !== 'awaiting-confirmation';
  $('signal-art').classList.toggle('active', state.phase === 'previewing');
  setText('volume-value', `${Math.round(state.volume * 100)}%`);
  if (active) {
    const remaining = Math.max(0, Math.ceil((state.expiresAt - Date.now()) / 1000));
    setText('session-clock', `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')} remaining`);
  } else {
    setText('session-clock', state.reason === 'expired' ? 'Session expired' : 'No active session');
  }
}

function action(work) {
  try { work(); } catch (error) { announce(error.message); }
  render();
}

function replay() {
  const token = session.queueReplay();
  announce('Loading a synthetic sample. No device is recording.');
  setTimeout(() => {
    if (session.acceptReplay(token)) announce('Inspect the synthetic wording, then confirm or clear it.');
    render();
  }, 650);
}

$('consent').addEventListener('change', () => action(() => {
  session.setConsent($('consent').checked);
  announce($('consent').checked ? 'Local preview consent selected. You can turn the session on.' : 'Consent revoked. Pending output has been removed.');
}));
for (const radio of document.querySelectorAll('input[name="source"]')) radio.addEventListener('change', () => action(() => {
  session.setSource(radio.value);
  announce(radio.value === 'replay' ? 'Replay selected. Choose consent for a new session.' : session.requestLiveCapture().reason);
}));
$('power-button').addEventListener('click', () => action(() => {
  if (session.snapshot().phase === 'off') { session.start(); replay(); }
  else { session.stop(); announce('OFF. Pending results and confirmation have been cleared.'); }
}));
$('stop-button').addEventListener('click', () => action(() => { session.stop(); announce('Stopped. Late results cannot re-enable this session.'); }));
$('replay-button').addEventListener('click', () => action(replay));
$('confirm-button').addEventListener('click', () => action(() => {
  const candidate = session.snapshot().candidate;
  if (session.confirmCandidate(candidate?.id)) announce('Sample confirmed for this session. Audio remains unavailable without verified review authorization.');
}));
$('speak-button').addEventListener('click', () => action(() => announce(session.requestSpeech().reason)));
$('volume').addEventListener('input', () => action(() => session.setVolume(Number($('volume').value) / 100)));
$('clear-button').addEventListener('click', () => action(() => { session.clear(); announce('Local session data cleared.'); }));
$('export-button').addEventListener('click', () => action(() => {
  const blob = new Blob([JSON.stringify(session.exportMetadata(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = 'speak-preview-metadata.json';
  document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce('Metadata exported without candidate wording. This record does not authorize live use.');
}));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { session.stop('background'); session.setConsent(false); render(); }
});
window.addEventListener('pagehide', () => { session.stop('background'); session.setConsent(false); });
setInterval(render, 500);
render();
