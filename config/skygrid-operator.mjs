export const DEFAULT_SKYGRID_OPERATOR = "MVPuknowme";
export const DEFAULT_SKYGRID_EXTENSION_CLIENT_ID = "okfgecocjjeegpcaenbohgdhfhimieik";

const ALLOWED_RUNTIME_MODES = new Set([
  "local",
  "local-container",
  "ci"
]);
const REGISTERED_EXTENSION_CLIENT_IDS = new Set([
  DEFAULT_SKYGRID_EXTENSION_CLIENT_ID
]);

function normalizedFlag(value) {
  return String(value || "").trim().toLowerCase();
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1"]);
const CONTAINER_HOSTS = new Set([...LOOPBACK_HOSTS, "0.0.0.0", "::"]);
const BLOCKED_RUNTIME_POLICY_FIELDS = [
  "payment_execution",
  "device_activation",
  "production_failover",
  "private_data_movement"
];

export function resolveExtensionClientConfig(env = process.env) {
  const clientId = String(
    env.SKYGRID_EXTENSION_CLIENT_ID || DEFAULT_SKYGRID_EXTENSION_CLIENT_ID
  ).trim();

  if (!/^[a-p]{32}$/.test(clientId)) {
    throw new Error("invalid_skygrid_extension_client_id");
  }
  if (!REGISTERED_EXTENSION_CLIENT_IDS.has(clientId)) {
    throw new Error("unregistered_skygrid_extension_client_id");
  }

  return Object.freeze({
    clientId,
    clientType: "chromium_extension",
    authorization: "none",
    capabilities: Object.freeze({
      payment_execution: false,
      device_activation: false,
      production_failover: false,
      private_data_movement: false
    })
  });
}

export function resolveOperatorConfig(env = process.env) {
  const operator = String(env.SKYGRID_OPERATOR || DEFAULT_SKYGRID_OPERATOR).trim();
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(operator)) {
    throw new Error("invalid_skygrid_operator");
  }

  if (normalizedFlag(env.VERCEL) === "1") throw new Error("vercel_runtime_removed");
  const runtimeMode = normalizedFlag(env.SKYGRID_RUNTIME_MODE) || "local";
  if (!ALLOWED_RUNTIME_MODES.has(runtimeMode)) {
    throw new Error("invalid_skygrid_runtime_mode");
  }

  if (normalizedFlag(env.SKYGRID_VERCEL_BYPASS)) throw new Error("invalid_vercel_bypass_mode");

  return Object.freeze({
    operator,
    runtimeMode,
    authorization: "independent_fail_closed_controls"
  });
}

export function resolveRuntimeHost(env = process.env, runtimeMode) {
  const mode = runtimeMode || resolveOperatorConfig(env).runtimeMode;
  const defaultHost = mode === "local-container" ? "0.0.0.0" : "127.0.0.1";
  const host = String(env.HOST || defaultHost).trim();
  const allowedHosts = mode === "local-container" ? CONTAINER_HOSTS : LOOPBACK_HOSTS;

  if (!allowedHosts.has(host)) {
    throw new Error(
      CONTAINER_HOSTS.has(host)
        ? "wildcard_host_requires_local_container_mode"
        : "invalid_local_runtime_host"
    );
  }

  return host;
}

export function sanitizeDirectListenerHeaders(headers = {}, env = process.env) {
  const trustProxy = normalizedFlag(env.SKYGRID_TRUST_PROXY) === "1";
  if (trustProxy) return true;

  for (const key of Object.keys(headers)) {
    if (["forwarded", "x-forwarded-for", "x-real-ip"].includes(key.toLowerCase())) {
      delete headers[key];
    }
  }
  return false;
}

export function validateOperatorRuntimePolicy(policy) {
  if (!policy || typeof policy !== "object") {
    throw new Error("operator_policy_missing");
  }
  if (policy.mode !== "controlled_pilot" || policy.sentinel !== "fail_closed") {
    throw new Error("operator_policy_guardrails_invalid");
  }

  const runtimePolicy = policy.runtime_policy;
  if (!runtimePolicy || typeof runtimePolicy !== "object") {
    throw new Error("operator_runtime_policy_missing");
  }
  for (const field of BLOCKED_RUNTIME_POLICY_FIELDS) {
    if (runtimePolicy[field] !== false) {
      throw new Error(`operator_runtime_policy_enabled:${field}`);
    }
  }

  return true;
}

export function applyOperatorMode({ operator, runtimeMode, vercelBypass } = {}) {
  const candidate = { ...process.env };

  if (operator) candidate.SKYGRID_OPERATOR = operator;
  else if (!candidate.SKYGRID_OPERATOR) candidate.SKYGRID_OPERATOR = DEFAULT_SKYGRID_OPERATOR;
  if (runtimeMode) candidate.SKYGRID_RUNTIME_MODE = runtimeMode;

  if (vercelBypass) throw new Error("invalid_vercel_bypass_mode");
  const config = resolveOperatorConfig(candidate);
  process.env.SKYGRID_OPERATOR = config.operator;
  process.env.SKYGRID_RUNTIME_MODE = config.runtimeMode;

  return config;
}
