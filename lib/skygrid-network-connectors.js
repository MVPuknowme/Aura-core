import https from 'node:https';

const DEFAULT_CONNECTORS = [
  { id: 'jupiter-price-api', provider: 'jupiter', url: 'https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112', type: 'market-data', chain: 'solana' },
  { id: 'jupiter-token-api', provider: 'jupiter', url: 'https://lite-api.jup.ag/tokens/v1/tagged/verified', type: 'token-registry', chain: 'solana' },
  { id: 'coinbase-exchange-time', provider: 'coinbase', url: 'https://api.exchange.coinbase.com/time', type: 'exchange-status', chain: 'multi' },
  { id: 'coinbase-btc-usd', provider: 'coinbase', url: 'https://api.exchange.coinbase.com/products/BTC-USD/ticker', type: 'market-data', chain: 'bitcoin' },
  { id: 'ethereum-rpc-cloudflare', provider: 'cloudflare', url: 'https://cloudflare-eth.com', type: 'rpc', chain: 'ethereum', method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] } },
  { id: 'base-public-rpc', provider: 'base', url: 'https://mainnet.base.org', type: 'rpc', chain: 'base', method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] } },
  { id: 'solana-public-rpc', provider: 'solana', url: 'https://api.mainnet-beta.solana.com', type: 'rpc', chain: 'solana', method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'getHealth', params: [] } },
  { id: 'rainbow-home', provider: 'rainbow', url: 'https://rainbow.me', type: 'wallet-web', chain: 'evm' },
];

function successfulStatus(code) {
  return Number.isInteger(code) && code >= 200 && code < 300;
}

const MAX_RPC_BYTES = 64 * 1024;

function isRpc(connector) {
  return connector?.type === 'rpc' || connector?.body?.jsonrpc !== undefined;
}

// These are the two read-only, parameterless probes in DEFAULT_CONNECTORS.
function supportedProbe(body) {
  return body?.jsonrpc === '2.0'
    && (typeof body.id === 'string' || Number.isSafeInteger(body.id))
    && (body.method === 'getHealth' || body.method === 'eth_blockNumber')
    && (body.params === undefined || (Array.isArray(body.params) && body.params.length === 0));
}

function validReply(body, reply) {
  if (!supportedProbe(body) || reply?.jsonrpc !== '2.0' || reply.id !== body.id
      || Object.hasOwn(reply, 'error') || !Object.hasOwn(reply, 'result')) return false;
  if (body.method === 'getHealth') return reply.result === 'ok';
  return typeof reply.result === 'string' && /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(reply.result);
}

function probeConnector(connector, timeoutMs = Number(process.env.SKYGRID_CONNECTOR_TIMEOUT_MS || 4500)) {
  return new Promise((resolve) => {
    const started = Date.now();
    const rpc = isRpc(connector);
    let req, deadline;
    let settled = false;
    let statusCode = null;
    let bytes = 0;

    // A single outcome owns cleanup, even when abort, error and close all fire.
    function finish(error, reply) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      const finished = Date.now();
      if (error) req?.destroy();
      const result = {
        ...connector,
        status: !error && successfulStatus(statusCode) ? 'ok' : 'degraded',
        status_code: statusCode,
        avg_latency_ms: finished - started,
        bytes,
        device_role: 'node',
        is_validator: false,
        last_seen_ms: finished,
      };
      if (error) result.error = error;
      else delete result.error;
      // Never inherit a previous sample or keep arbitrary provider content.
      delete result.rpc_response;
      if (reply) result.rpc_response = { jsonrpc: reply.jsonrpc, id: reply.id, result: reply.result };
      resolve(result);
    }

    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 0x7fffffff) {
      return finish('invalid_timeout');
    }
    // A socket inactivity timeout alone never fires for an endless trickle.
    deadline = setTimeout(() => finish('request_timeout'), timeoutMs);
    try {
      const body = connector.body ? JSON.stringify(connector.body) : null;
      const request = rpc ? JSON.parse(body) : null;
      if (rpc && !supportedProbe(request)) return finish('invalid_rpc_probe');
      const url = new URL(connector.url);
      req = https.request({
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || undefined,
        path: url.pathname + url.search,
        method: connector.method || 'GET',
        headers: body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {},
      }, (res) => {
        statusCode = res.statusCode;
        const chunks = [];
        res.on('data', (chunk) => {
          if (settled) return;
          bytes += chunk.length;
          if (!rpc) return;
          if (bytes > MAX_RPC_BYTES) return finish('rpc_response_too_large');
          chunks.push(chunk);
        });
        res.once('aborted', () => finish('response_aborted'));
        res.on('error', () => finish('response_error'));
        res.once('end', () => {
          if (settled) return;
          if (!res.complete) return finish('response_incomplete');
          if (!rpc || !successfulStatus(statusCode)) return finish();
          let reply;
          try {
            reply = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
          } catch {
            return finish('invalid_rpc_json');
          }
          if (!validReply(request, reply)) return finish('invalid_rpc_response');
          finish(undefined, reply);
        });
        res.once('close', () => finish('response_closed'));
      });
      req.on('error', (error) => finish(error.code || 'request_error'));
      req.once('timeout', () => finish('request_timeout'));
      req.once('close', () => {
        if (statusCode === null) finish('request_closed');
      });
      req.end(body);
    } catch (error) {
      finish(error.code || 'invalid_connector');
    }
  });
}

async function probeAllConnectors(connectors = DEFAULT_CONNECTORS, timeoutMs) {
  const results = await Promise.all(connectors.map((connector) => probeConnector(connector, timeoutMs)));
  const byId = new Map();
  for (const result of results) {
    const id = String(result.id);
    if (byId.has(id)) {
      result.status = 'degraded';
      result.error = 'duplicate_id';
    }
    byId.set(id, result);
  }
  return Object.fromEntries(byId);
}

function connectorsToConnections(connectorResults = {}) {
  return Object.values(connectorResults).map((connector) => {
    // Cached 'ok' labels alone cannot establish HTTP or RPC success.
    const ok = connector.status === 'ok' && successfulStatus(connector.status_code)
      && connector.error === undefined
      && (!isRpc(connector) || validReply(connector.body, connector.rpc_response));
    const status = ok ? 'ok' : 'degraded';
    return {
      id: connector.id,
      region: connector.provider,
      status,
      last_seen_ms: connector.last_seen_ms,
      avg_latency_ms: connector.avg_latency_ms,
      jitter_ms: 0,
      packet_loss_pct: status === 'ok' ? 0 : 10,
      device_role: 'node',
      is_validator: false,
      provider: connector.provider,
      chain: connector.chain,
      type: connector.type,
    };
  });
}

export {
  DEFAULT_CONNECTORS,
  probeConnector,
  probeAllConnectors,
  connectorsToConnections,
};
