/** Local control rehearsal only. No sensor, authorization service, or decoder. */
export const SESSION_WINDOW_MS = 5 * 60 * 1000;

const samples = Object.freeze([
  'Please give me a moment to respond.',
  'I would like a glass of water.',
  'Could you explain that another way?'
]);

export class ResearchSession {
  #now;
  #makeId;
  #lastTime = null;
  #epoch = 0;
  #sequence = 0;
  #pending = null;
  #events = [];
  #state = {
    source: 'replay', phase: 'off', consent: false, sessionId: null,
    startedAt: null, expiresAt: null, candidate: null, confirmedText: null,
    volume: 0.5, reason: 'not-started'
  };

  constructor({ now = () => Date.now(), makeId = () => crypto.randomUUID() } = {}) {
    if (typeof now !== 'function' || typeof makeId !== 'function') throw new TypeError('Clock and ID provider must be functions.');
    this.#now = now;
    this.#makeId = makeId;
  }

  #record(action) {
    const time = this.#now();
    this.#events.push({ action, at: Number.isFinite(time) ? time : null, epoch: this.#epoch });
    if (this.#events.length > 100) this.#events.shift();
  }

  #end(reason, revoke = false) {
    this.#epoch += 1;
    this.#pending = null;
    this.#state.phase = 'off';
    this.#state.candidate = null;
    this.#state.confirmedText = null;
    this.#state.reason = reason;
    if (revoke) this.#state.consent = false;
    this.#record(reason);
  }

  #checkTime() {
    if (this.#state.phase === 'off') return;
    const now = this.#now();
    if (!Number.isFinite(now) || now < this.#lastTime) {
      this.#end('clock-changed', true);
    } else if (now >= this.#state.expiresAt) {
      this.#end('expired', true);
    } else {
      this.#lastTime = now;
    }
  }

  snapshot() {
    this.#checkTime();
    return structuredClone(this.#state);
  }

  setConsent(value) {
    if (typeof value !== 'boolean') throw new TypeError('Consent must be boolean.');
    this.#checkTime();
    if (!value) this.#end('consent-revoked', true);
    else { this.#state.consent = true; this.#record('preview-consent'); }
  }

  setSource(source) {
    if (!['replay', 'bluetooth'].includes(source)) throw new RangeError('Unsupported source.');
    if (source === this.#state.source) return;
    this.#end('source-changed', true);
    this.#state.source = source;
    this.#state.sessionId = null;
    this.#state.startedAt = null;
    this.#state.expiresAt = null;
  }

  setVolume(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError('Volume must be finite.');
    this.#state.volume = Math.max(0, Math.min(1, value));
  }

  start() {
    this.#checkTime();
    if (!this.#state.consent) throw new Error('Choose local preview consent before starting.');
    if (this.#state.source !== 'replay') throw new Error('Bluetooth capture is unavailable here. Use the native app; live capture requires verified authorization and a compatible decoder.');
    if (this.#state.phase !== 'off') throw new Error('A preview session is already active.');
    const now = this.#now();
    if (!Number.isFinite(now)) throw new Error('A valid clock is required.');
    const id = this.#makeId();
    if (typeof id !== 'string' || !id.trim() || id.length > 120) throw new Error('A valid session ID is required.');
    this.#epoch += 1;
    this.#lastTime = now;
    this.#pending = null;
    Object.assign(this.#state, {
      sessionId: id, phase: 'ready', startedAt: now,
      expiresAt: now + SESSION_WINDOW_MS, candidate: null,
      confirmedText: null, reason: 'synthetic-preview'
    });
    this.#record('preview-started');
  }

  queueReplay() {
    this.#checkTime();
    if (!this.#state.consent || this.#state.phase === 'off' || this.#state.source !== 'replay') throw new Error('Start a consented preview session first.');
    this.#sequence += 1;
    this.#pending = Object.freeze({ epoch: this.#epoch, sequence: this.#sequence, sessionId: this.#state.sessionId });
    this.#state.phase = 'previewing';
    this.#state.candidate = null;
    this.#state.confirmedText = null;
    return this.#pending;
  }

  acceptReplay(token) {
    this.#checkTime();
    if (!token || token !== this.#pending || token.epoch !== this.#epoch || !this.#state.consent || this.#state.phase !== 'previewing' || this.#state.source !== 'replay') return false;
    this.#state.candidate = {
      id: `${this.#state.sessionId}:${this.#epoch}:${this.#sequence}`,
      text: samples[(this.#sequence - 1) % samples.length],
      origin: 'synthetic-fixture', model: 'bundled-replay-v1'
    };
    this.#pending = null;
    this.#state.phase = 'awaiting-confirmation';
    this.#record('synthetic-candidate-ready');
    return true;
  }

  confirmCandidate(candidateId) {
    this.#checkTime();
    if (!this.#state.consent || this.#state.phase !== 'awaiting-confirmation' || this.#state.candidate?.id !== candidateId) return false;
    this.#state.confirmedText = this.#state.candidate.text;
    this.#state.phase = 'confirmed';
    this.#record('sample-confirmed');
    return true;
  }

  requestLiveCapture() {
    return { allowed: false, reason: 'No trusted live authorization service or compatible sensor decoder is configured.' };
  }

  requestSpeech() {
    this.#checkTime();
    return { allowed: false, reason: 'Audio output requires verified review authorization. This control preview does not issue it.' };
  }

  stop(reason = 'stopped') { this.#end(['stopped', 'background'].includes(reason) ? reason : 'stopped'); }

  clear() {
    this.#end('cleared', true);
    this.#state.sessionId = null;
    this.#state.startedAt = null;
    this.#state.expiresAt = null;
    this.#sequence = 0;
    this.#events = [];
  }

  exportMetadata() {
    this.#checkTime();
    return {
      schema: 'aura.speak.control-preview.v1',
      evidenceKind: 'synthetic-control-preview', authorization: 'not-issued',
      sessionId: this.#state.sessionId, source: this.#state.source,
      phase: this.#state.phase, startedAt: this.#state.startedAt,
      expiresAt: this.#state.expiresAt, reason: this.#state.reason,
      sampleConfirmed: this.#state.confirmedText !== null,
      includesContent: false, networkProcessing: 'none',
      events: structuredClone(this.#events)
    };
  }
}
