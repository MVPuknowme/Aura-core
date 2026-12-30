import { createEmergencyCase } from './emergency-case.mjs';

const workspace = createEmergencyCase();
const $ = (id) => document.getElementById(id);
const form = $('incident-form');
const fields = $('intake-fields');
const statusMessage = $('status-message');
let activeToken = null;
let previousState = 'idle';
let previousActivityKey = '';

const LABELS = {
  idle: 'Not started', active: 'Active', stopped: 'Stopped', revoked: 'Revoked', expired: 'Expired',
};
const EVENT_LABELS = {
  'window-started': 'Review window started',
  'window-stopped': 'Review window stopped',
  'window-revoked': 'Local request revoked',
  'window-expired': 'Review window expired',
  'authority-request-prepared': 'Unverified draft prepared',
  'protected-action-denied': 'Protected action unavailable',
};
const FIELD_IDS = {
  incidentDescription: 'incident-description', observedFacts: 'observed-facts', unverifiedReports: 'unverified-reports',
  purpose: 'purpose', sourceDescription: 'source-description', requestedActions: 'requested-actions',
  operatorRole: 'operator-role', consentStatus: 'consent-status', consentDescription: 'consent-description',
  legalBasis: 'legal-basis', emergencyDeclared: 'emergency-declared', durationMinutes: 'duration-minutes',
};
const ROLE_LABELS = { police: 'Police', bureau: 'Bureau / agency', responder: 'Emergency responder', other: 'Other / not specified' };
const CONSENT_LABELS = { unknown: 'Unknown', 'not-given': 'Consent not given', 'not-requested': 'Consent not requested', 'reported-given': 'Consent reported as given' };

function announce(message, tone = 'normal') {
  statusMessage.textContent = message;
  statusMessage.dataset.tone = tone;
}

function timeLabel(timestamp) {
  if (timestamp === null) return 'Time unavailable';
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function renderActivity(metadata) {
  const key = `${metadata.session}:${metadata.status}:${metadata.events.at(-1)?.sequence ?? 0}`;
  if (key === previousActivityKey) return;
  previousActivityKey = key;
  const list = $('activity-list');
  list.replaceChildren();
  $('activity-count').textContent = String(metadata.events.length);
  $('export-metadata').disabled = metadata.events.length === 0;
  if (!metadata.events.length) {
    const empty = document.createElement('li');
    empty.className = 'empty-activity';
    empty.textContent = 'No activity recorded.';
    list.append(empty);
    return;
  }
  for (const event of metadata.events.slice(-5)) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = EVENT_LABELS[event.type] ?? 'Local activity';
    const time = document.createElement('time');
    time.textContent = timeLabel(event.at);
    if (event.at !== null) time.dateTime = new Date(event.at).toISOString();
    item.append(label, time);
    list.append(item);
  }
}

function render() {
  const state = workspace.snapshot();
  const active = state.status === 'active';
  fields.disabled = state.status !== 'idle';
  $('draft-authority-request').disabled = !active;
  $('draft-authority-request').firstChild.textContent = state.draftPrepared ? 'Review prepared request ' : 'Prepare request review ';
  $('case-status').textContent = LABELS[state.status];
  $('case-status').dataset.state = state.status;
  const seconds = Math.ceil(state.remainingMs / 1000);
  $('remaining-time').textContent = `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
  const durationMs = state.expiresAt === null ? 0 : state.expiresAt - state.startedAt;
  $('timer-progress').value = durationMs ? state.remainingMs / durationMs * 100 : 0;
  const descriptions = {
    idle: 'Complete the intake to begin a bounded local review.',
    active: `Ends at ${timeLabel(state.expiresAt)}. This window enables local review only.`,
    stopped: state.endReason === 'clock-unavailable' ? 'Time could not be confirmed. The review window has stopped.' : 'The review window is closed. Clear the workspace to begin again.',
    revoked: 'The local request is revoked. Clear the workspace to begin again.',
    expired: 'The review window has expired. Clear the workspace to begin again.',
  };
  $('window-description').textContent = descriptions[state.status];
  if (!active) {
    activeToken = null;
    $('draft-review').hidden = true;
    $('review-fields').replaceChildren();
  }
  if (previousState === 'active' && !active) {
    const message = state.status === 'expired' ? 'The review window expired. The request is closed; protected actions remain unavailable.' : state.endReason === 'clock-unavailable' ? 'The clock could not be confirmed, so review stopped. Clear the workspace before starting again.' : descriptions[state.status];
    announce(message, state.endReason === 'clock-unavailable' ? 'error' : 'normal');
  }
  previousState = state.status;
  renderActivity(workspace.exportMetadata());
  return state;
}

function readIntake() {
  const data = new FormData(form);
  return {
    ...Object.fromEntries(Object.keys(FIELD_IDS).filter(key => !['emergencyDeclared', 'durationMinutes'].includes(key)).map(key => [key, data.get(key)])),
    emergencyDeclared: $('emergency-declared').checked,
    durationMinutes: Number(data.get('durationMinutes')),
  };
}

function clearWorkspace({ announceResult = true, focus = true } = {}) {
  workspace.clear();
  activeToken = null;
  form.reset();
  for (const id of Object.values(FIELD_IDS)) $(id).removeAttribute('aria-invalid');
  $('review-fields').replaceChildren();
  previousActivityKey = '';
  render();
  if (announceResult) announce('Workspace cleared. All entries, the draft, and local activity have been deleted from this page.');
  if (focus) $('incident-description').focus();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  for (const id of Object.values(FIELD_IDS)) $(id).removeAttribute('aria-invalid');
  const result = workspace.start(readIntake());
  if (!result.ok) {
    const messages = {
      'invalid-input': result.field === 'emergencyDeclared' ? 'Declare the reported emergency before starting this emergency-only review. This declaration does not grant access.' : 'Review the highlighted field. Required text must be present and within the stated length limits; the window must be between 1 and 15 whole minutes.',
      'clear-required': 'This window cannot restart or be extended. Clear the workspace to prepare a new incident.',
      'clock-unavailable': 'The current time could not be confirmed. A review window cannot start.',
    };
    announce(messages[result.reason] ?? 'The review window could not start.', 'error');
    if (result.field && FIELD_IDS[result.field]) {
      $(FIELD_IDS[result.field]).setAttribute('aria-invalid', 'true');
      $(FIELD_IDS[result.field]).focus();
    }
    render();
    return;
  }
  activeToken = result.token;
  render();
  announce('Local review window started. Intake is fixed for this window. You can prepare an unverified request for review.');
  $('draft-authority-request').focus();
});

$('stop-window').addEventListener('click', () => {
  workspace.stop();
  render();
  announce('Review window stopped. Any pending local request is closed. Clear the workspace to begin again.');
});

$('revoke-window').addEventListener('click', () => {
  workspace.revoke();
  render();
  announce('Local request revoked. No protected action has been authorized. Clear the workspace to begin again.');
});

$('clear-workspace').addEventListener('click', () => clearWorkspace());

$('draft-authority-request').addEventListener('click', () => {
  const result = workspace.draftAuthorityRequest(activeToken);
  if (!result.ok) {
    render();
    announce('This review window is no longer active. Clear the workspace before preparing another request.', 'error');
    return;
  }
  const item = result.request.incident;
  const reviewFields = [
    ['Incident description', item.incidentDescription],
    ['Observed facts · operator supplied', item.observedFacts || 'None entered.'],
    ['Unverified reports', item.unverifiedReports || 'None entered.'],
    ['Specific purpose', item.purpose],
    ['Proposed information source', item.sourceDescription],
    ['Requested actions and limits', item.requestedActions],
    ['Reported operator role', ROLE_LABELS[item.operatorRole]],
    ['Reported consent status', CONSENT_LABELS[item.consentStatus]],
    ['Consent context', item.consentDescription || 'None entered.'],
    ['Claimed authority or legal basis · unverified', item.legalBasis || 'No basis supplied.'],
    ['Emergency assessment · operator supplied', item.emergencyDeclared ? 'Emergency reported by the operator.' : 'No emergency assessment selected.'],
    ['Review window', `${item.durationMinutes} minute${item.durationMinutes === 1 ? '' : 's'}; ends at ${timeLabel(result.request.expiresAt)}.`],
  ];
  const list = $('review-fields');
  list.replaceChildren();
  for (const [name, value] of reviewFields) {
    const term = document.createElement('dt');
    term.textContent = name;
    const description = document.createElement('dd');
    description.textContent = value;
    list.append(term, description);
  }
  $('draft-review').hidden = false;
  render();
  $('review-heading').focus({ preventScroll: true });
  $('draft-review').scrollIntoView({ block: 'start', behavior: 'auto' });
  announce('Unverified draft prepared below. It remains on this page and has not been submitted or approved.');
});

$('export-metadata').addEventListener('click', () => {
  const metadata = workspace.exportMetadata();
  const blob = new Blob([JSON.stringify(metadata, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'whisper-breaker-activity-metadata.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  render();
  announce('Activity metadata downloaded without incident text. This unsigned record does not establish authorization.');
});

$('theme-toggle').addEventListener('click', () => {
  const current = document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = current === 'dark' ? 'light' : 'dark';
});

// No persistence or restoration. A page lifecycle transition deletes local entries.
window.addEventListener('pagehide', () => clearWorkspace({ announceResult: false, focus: false }));
window.addEventListener('pageshow', () => clearWorkspace({ announceResult: false, focus: false }));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && workspace.snapshot().status === 'active') workspace.stop();
  render();
});
setInterval(render, 500);
form.reset();
render();
