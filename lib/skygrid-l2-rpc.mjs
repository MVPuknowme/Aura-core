const METHODS = new Set(["eth_chainId", "eth_syncing", "eth_getBlockByNumber"]);
const TAGS = new Set(["latest", "safe", "finalized"]);
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/;
const RESPONSE_LIMIT = 1_048_576;
const ERROR_CODES = new Set([
  "rpc_url_invalid", "rpc_timeout_invalid", "rpc_limit_invalid", "rpc_fetch_invalid",
  "rpc_method_blocked", "rpc_params_invalid", "rpc_timeout", "rpc_http_failed",
  "rpc_redirect_blocked", "rpc_response_too_large", "rpc_content_type_invalid",
  "rpc_response_invalid", "rpc_unsupported", "rpc_invalid_params",
  "rpc_provider_error", "rpc_transport_error",
]);

// Provider messages and endpoint URLs can contain credentials. Only stable codes
// and numeric metadata cross the transport boundary.
export class L2RpcError extends Error {
  constructor(code, { rpcCode, status } = {}) {
    const safeCode = ERROR_CODES.has(code) ? code : "rpc_transport_error";
    super(safeCode);
    this.name = "L2RpcError";
    this.code = safeCode;
    if (Number.isSafeInteger(rpcCode)) this.rpcCode = rpcCode;
    if (Number.isInteger(status) && status >= 100 && status <= 599) this.status = status;
  }
}

function validateParams(method, params) {
  if (!METHODS.has(method)) throw new L2RpcError("rpc_method_blocked");
  if (!Array.isArray(params)) throw new L2RpcError("rpc_params_invalid");
  if (method !== "eth_getBlockByNumber") {
    if (params.length !== 0) throw new L2RpcError("rpc_params_invalid");
    return;
  }
  if (params.length !== 2 || params[1] !== false || typeof params[0] !== "string" ||
      !(TAGS.has(params[0]) || QUANTITY.test(params[0]))) {
    throw new L2RpcError("rpc_params_invalid");
  }
}

function parseEnvelope(bytes, id) {
  let payload;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new L2RpcError("rpc_response_invalid");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.jsonrpc !== "2.0" || payload.id !== id ||
      Object.hasOwn(payload, "result") === Object.hasOwn(payload, "error")) {
    throw new L2RpcError("rpc_response_invalid");
  }
  if (Object.hasOwn(payload, "error")) {
    const error = payload.error;
    if (!error || typeof error !== "object" || Array.isArray(error) ||
        !Number.isSafeInteger(error.code) || typeof error.message !== "string") {
      throw new L2RpcError("rpc_response_invalid");
    }
    const code = [-32601, -32004].includes(error.code) ? "rpc_unsupported"
      : error.code === -32602 ? "rpc_invalid_params" : "rpc_provider_error";
    throw new L2RpcError(code, { rpcCode: error.code });
  }
  return payload.result;
}

export function createL2ReadOnlyRpc({
  url,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8_000,
  maxResponseBytes = RESPONSE_LIMIT,
} = {}) {
  let endpoint;
  try {
    if (typeof url !== "string" || !url.trim()) throw new Error();
    endpoint = new URL(url);
  } catch {
    throw new L2RpcError("rpc_url_invalid");
  }
  if (endpoint.protocol !== "https:" || !endpoint.hostname || endpoint.username ||
      endpoint.password || endpoint.href.includes("#")) {
    throw new L2RpcError("rpc_url_invalid");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new L2RpcError("rpc_timeout_invalid");
  }
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > RESPONSE_LIMIT) {
    throw new L2RpcError("rpc_limit_invalid");
  }
  if (typeof fetchImpl !== "function") throw new L2RpcError("rpc_fetch_invalid");

  let sequence = 0;
  return async function rpc(method, params) {
    validateParams(method, params);
    const id = ++sequence;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params: [...params] });
    const controller = new AbortController();
    let reader;
    let timer;
    const cancelReader = () => {
      // Cancellation must not make a timed-out request wait on a provider.
      try { Promise.resolve(reader?.cancel()).catch(() => {}); } catch { /* already closed */ }
    };
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        cancelReader();
        reject(new L2RpcError("rpc_timeout"));
      }, timeoutMs);
    });
    const request = (async () => {
      const response = await fetchImpl(endpoint.href, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body,
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        try { Promise.resolve(response?.body?.cancel()).catch(() => {}); } catch { /* closed */ }
        throw new L2RpcError("rpc_timeout");
      }
      if (response?.body && typeof response.body.getReader === "function") {
        reader = response.body.getReader();
      }
      if (!response?.ok) throw new L2RpcError("rpc_http_failed", { status: response?.status });
      if (response.redirected) throw new L2RpcError("rpc_redirect_blocked");
      if (!reader) {
        throw new L2RpcError("rpc_response_invalid");
      }
      const contentType = response.headers?.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
      if (contentType && contentType !== "application/json" && contentType !== "application/json-rpc" &&
          !/^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(contentType)) {
        throw new L2RpcError("rpc_content_type_invalid");
      }
      const contentLength = response.headers?.get("content-length");
      if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxResponseBytes) {
        throw new L2RpcError("rpc_response_too_large");
      }
      const chunks = [];
      let length = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) throw new L2RpcError("rpc_timeout");
        if (done) break;
        if (!(value instanceof Uint8Array)) throw new L2RpcError("rpc_response_invalid");
        length += value.byteLength;
        if (length > maxResponseBytes) throw new L2RpcError("rpc_response_too_large");
        chunks.push(value);
      }
      return parseEnvelope(Buffer.concat(chunks, length), id);
    })();
    try {
      return await Promise.race([timeout, request]);
    } catch (error) {
      if (error instanceof L2RpcError) throw error;
      throw new L2RpcError("rpc_transport_error");
    } finally {
      clearTimeout(timer);
      controller.abort();
      cancelReader();
    }
  };
}
