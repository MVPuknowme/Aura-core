/** Local incident preparation only. This module has no authority provider or device adapter. */
export const MAX_WINDOW_MS = 15 * 60 * 1000;
export const PROTECTED_ACTIONS = Object.freeze(['capture', 'inference', 'private-export', 'device-control']);

const ROLES = ['police', 'bureau', 'responder', 'other'];
const CONSENT_STATES = ['unknown', 'not-given', 'reported-given', 'not-requested'];
const TEXT_FIELDS = Object.freeze({
  incidentDescription: { max: 2000, required: true },
  observedFacts: { max: 4000 },
  unverifiedReports: { max: 4000 },
  purpose: { max: 2000, required: true },
  sourceDescription: { max: 1000, required: true },
  requestedActions: { max: 2000, required: true },
  consentDescription: { max: 1000 },
  legalBasis: { max: 2000 },
});
const MAX_EVENTS = 200;
const MAX_TIMESTAMP = 8_640_000_000_000_000 - MAX_WINDOW_MS;

function normalizeIncident(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, field: 'incidentDescription' };
  const incident = {};
  const ownValue = (name) => {
    const descriptor = Object.getOwnPropertyDescriptor(input, name);
    if (descriptor && !Object.hasOwn(descriptor, 'value')) throw new TypeError('Data fields required');
    return descriptor?.value;
  };
  try {
    if (![Object.prototype, null].includes(Object.getPrototypeOf(input))) return { ok: false, field: 'incidentDescription' };
    for (const [field, rule] of Object.entries(TEXT_FIELDS)) {
      const supplied = ownValue(field);
      const value = supplied === undefined && !rule.required ? '' : supplied;
      if (typeof value !== 'string' || value.length > rule.max || (rule.required && !value.trim()) || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value)) {
        return { ok: false, field };
      }
      // Preserve operator text exactly. Text is never interpreted as instructions or authority.
      incident[field] = value;
    }
    const operatorRole = ownValue('operatorRole') ?? 'other';
    const consentStatus = ownValue('consentStatus') ?? 'unknown';
    const emergencyDeclared = ownValue('emergencyDeclared');
    const durationMinutes = ownValue('durationMinutes');
    if (!ROLES.includes(operatorRole)) return { ok: false, field: 'operatorRole' };
    if (!CONSENT_STATES.includes(consentStatus)) return { ok: false, field: 'consentStatus' };
    if (emergencyDeclared !== true) return { ok: false, field: 'emergencyDeclared' };
    if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes * 60_000 > MAX_WINDOW_MS) return { ok: false, field: 'durationMinutes' };
    return { ok: true, incident: { ...incident, operatorRole, consentStatus, emergencyDeclared, durationMinutes } };
  } catch {
    return { ok: false, field: 'incidentDescription' };
  }
}

/**
 * The clock is injectable for deterministic deadline checks. Every action checks
 * the deadline itself; background timer throttling cannot preserve an active window.
 * No option, role, incident input, or local token supplies authorization.
 */
export function createEmergencyCase({ now = Date.now } = {}) {
  let status = 'idle';
  let incident = null;
  let token = null;
  let sessionSequence = 0;
  let session = null;
  let startedAt = null;
  let expiresAt = null;
  let endedAt = null;
  let endReason = null;
  let lastTime = null;
  let draftPrepared = false;
  let eventSequence = 0;
  let omittedEventCount = 0;
  let events = [];

  function readTime() {
    try {
      const value = now();
      if (!Number.isSafeInteger(value) || value < 0 || value > MAX_TIMESTAMP || (lastTime !== null && value < lastTime)) return null;
      lastTime = value;
      return value;
    } catch {
      return null;
    }
  }

  function record(type, details = {}) {
    events.push({ sequence: ++eventSequence, type, at: lastTime, session, ...details });
    if (events.length > MAX_EVENTS) {
      events.shift();
      omittedEventCount += 1;
    }
  }

  function end(nextStatus, reason) {
    status = nextStatus;
    endReason = reason;
    endedAt = lastTime;
    token = null;
    draftPrepared = false;
    record(`window-${nextStatus}`);
  }

  function refresh() {
    if (status !== 'active') return;
    const time = readTime();
    if (time === null) end('stopped', 'clock-unavailable');
    else if (time >= expiresAt) end('expired', 'expired');
  }

  function activeReason(candidateToken) {
    refresh();
    if (status !== 'active') return status === 'idle' ? 'inactive' : status;
    if (!candidateToken || candidateToken !== token) return 'stale-session';
    return null;
  }

  function snapshot() {
    refresh();
    return {
      status,
      authorityStatus: 'unverified',
      incident: incident ? { ...incident } : null,
      startedAt,
      expiresAt,
      endedAt,
      endReason,
      remainingMs: status === 'active' ? Math.max(0, expiresAt - lastTime) : 0,
      draftPrepared,
      session,
      eventCount: events.length,
    };
  }

  function start(input) {
    refresh();
    if (status !== 'idle') return { ok: false, reason: 'clear-required' };
    const normalized = normalizeIncident(input);
    if (!normalized.ok) return { ok: false, reason: 'invalid-input', field: normalized.field };
    const time = readTime();
    if (time === null) return { ok: false, reason: 'clock-unavailable' };
    incident = normalized.incident;
    session = ++sessionSequence;
    token = Object.freeze({ session });
    status = 'active';
    startedAt = time;
    expiresAt = time + incident.durationMinutes * 60_000;
    endedAt = null;
    endReason = null;
    draftPrepared = false;
    record('window-started');
    return { ok: true, token };
  }

  function stop() {
    refresh();
    if (status === 'active' || status === 'idle') end('stopped', 'operator-stopped');
    return snapshot();
  }

  function revoke() {
    refresh();
    if (status !== 'revoked') {
      readTime();
      end('revoked', 'operator-revoked');
    }
    return snapshot();
  }

  function clear() {
    // Deletion does not depend on time, authority, consent, or the current state.
    status = 'idle';
    incident = null;
    token = null;
    session = null;
    startedAt = null;
    expiresAt = null;
    endedAt = null;
    endReason = null;
    lastTime = null;
    draftPrepared = false;
    events = [];
    eventSequence = 0;
    omittedEventCount = 0;
    return snapshot();
  }

  function draftAuthorityRequest(candidateToken) {
    const reason = activeReason(candidateToken);
    if (reason) return { ok: false, reason };
    draftPrepared = true;
    record('authority-request-prepared');
    return {
      ok: true,
      request: {
        status: 'unverified-draft',
        submitted: false,
        authorityStatus: 'unverified',
        startedAt,
        expiresAt,
        incident: { ...incident },
      },
    };
  }

  function checkProtectedAction(action, candidateToken) {
    const activeFailure = activeReason(candidateToken);
    const knownAction = PROTECTED_ACTIONS.includes(action);
    const reason = knownAction ? activeFailure ?? 'authority-unavailable' : 'invalid-action';
    // Only fixed, app-owned labels enter the log; never copy supplied action text.
    record('protected-action-denied', { action: knownAction ? action : 'unknown', reason });
    return { allowed: false, reason };
  }

  function exportMetadata() {
    refresh();
    return {
      schema: 'whisper-breaker.local-activity.v1',
      kind: 'unsigned-local-activity',
      includesCaseContent: false,
      authorityStatus: 'unverified',
      status,
      session,
      startedAt,
      expiresAt,
      endedAt,
      endReason,
      omittedEventCount,
      events: events.map(event => ({ ...event })),
    };
  }

  return Object.freeze({ start, snapshot, stop, revoke, clear, draftAuthorityRequest, checkProtectedAction, exportMetadata });
}
