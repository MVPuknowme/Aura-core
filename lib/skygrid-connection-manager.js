const DEFAULT_LIMITS = {
  maxActive: Number(process.env.SKYGRID_MAX_ACTIVE_CONNECTIONS || 3),
  maxPhoneHeld: Number(process.env.SKYGRID_MAX_PHONE_HELD_CONNECTIONS || 2),
  scoreThreshold: Number(process.env.SKYGRID_CONNECTION_SCORE_THRESHOLD || 250),
  staleMs: Number(process.env.SKYGRID_CONNECTION_STALE_MS || 120000),
};

function normalizeNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function evaluateConnection(conn, limits, now) {
  const seen = conn.last_seen_ms;
  const timestamp = typeof seen === 'string' && seen.trim() ? Number(seen) : seen;
  const fresh = Number.isSafeInteger(timestamp) && timestamp >= 0 && timestamp <= now
    && Number.isFinite(limits.staleMs) && now - timestamp <= limits.staleMs;
  const latency = normalizeNumber(conn.avg_latency_ms ?? conn.latency_ms, 999);
  const jitter = normalizeNumber(conn.jitter_ms, 0);
  const packetLoss = normalizeNumber(conn.packet_loss_pct, conn.packet_loss || 0);
  const batteryPenalty = conn.device_role === 'phone' ? 25 : 0;
  const validatorPenalty = conn.is_validator === true && conn.device_role === 'phone' ? 75 : 0;
  const stalePenalty = fresh ? 0 : 100;
  const healthPenalty = conn.status === 'ok' ? 0 : 500;
  const score = latency + jitter * 2 + packetLoss * 10 + batteryPenalty + validatorPenalty + stalePenalty + healthPenalty;
  return { score, fresh };
}

function scoreConnection(conn, limits = DEFAULT_LIMITS) {
  return evaluateConnection(conn, { ...DEFAULT_LIMITS, ...limits }, Date.now()).score;
}

// Review only. No network changes are performed by this planner.
function buildConnectionPlan(connections, overrides = {}) {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  for (const key of ['maxActive', 'maxPhoneHeld']) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 0) limits[key] = 0;
  }
  const now = Date.now();
  const byId = new Map();
  for (const conn of connections || []) {
    const id = conn.id || conn.region || conn.node_id || conn.name;
    if (!id) continue;
    // A snapshot must give one unambiguous recommendation per ID.
    const status = byId.has(id) ? 'degraded' : conn.status;
    const row = { ...conn, id, status };
    byId.set(id, { ...row, ...evaluateConnection(row, limits, now) });
  }
  const sorted = [...byId.values()].sort((a, b) => a.score - b.score);

  const finalKeep = [];
  const finalDrop = [];
  let phones = 0;
  for (const conn of sorted) {
    const phone = conn.device_role === 'phone';
    // Freshness is required even when the score threshold exceeds the stale penalty.
    if (conn.status === 'ok' && conn.fresh && conn.score <= limits.scoreThreshold
        && finalKeep.length < limits.maxActive && (!phone || phones < limits.maxPhoneHeld)) {
      finalKeep.push(conn);
      if (phone) phones++;
    } else {
      finalDrop.push(conn);
    }
  }

  return {
    mode: 'adaptive-soft-handler',
    policy: {
      max_active_connections: limits.maxActive,
      max_phone_held_connections: limits.maxPhoneHeld,
      score_threshold: limits.scoreThreshold,
      stale_ms: limits.staleMs,
    },
    active: finalKeep.map((conn) => ({ id: conn.id, score: conn.score, role: conn.device_role || 'node', action: 'keep' })),
    disconnect: finalDrop.map((conn) => ({ id: conn.id, score: conn.score, role: conn.device_role || 'node', action: 'drop_or_burst_only' })),
    burst_only: finalDrop.filter((conn) => conn.status === 'ok' && conn.fresh).map((conn) => conn.id),
    coordinator_note: 'Phone should coordinate route selection only; validator and relay load should stay on nodes/AWS/local mesh.',
  };
}

function regionsToConnections(regions = {}) {
  return Object.values(regions).map((region) => ({
    id: region.region,
    region: region.region,
    status: region.status,
    last_seen_ms: region.last_seen_ms,
    avg_latency_ms: region.avg_latency_ms,
    packet_loss_pct: region.packet_loss_pct || 0,
    jitter_ms: region.jitter_ms || 0,
    device_role: region.region && region.region.includes('local') ? 'phone' : 'node',
    is_validator: false,
  }));
}

export {
  DEFAULT_LIMITS,
  scoreConnection,
  buildConnectionPlan,
  regionsToConnections,
};
