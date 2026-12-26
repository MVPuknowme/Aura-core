// Read-only LAN demo. Match the raw request target, including the fixed quote query.
export const approvedPaths = Object.freeze([
  '/', '/health.json', '/api/highway/status', '/api/highway/postman', '/api/pay/quote?amount=25'
]);

const service = 'SKYGRID Emergency Data On-Ramp';
const network = 'Aura-Core';
const mode = 'controlled-pilot';
const home = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${service} | Wi-Fi demo</title></head>
<body><main><h1>${service}</h1>
<p>This local Wi-Fi demo is read-only. It cannot dispatch emergency services or process payments.</p>
<ul>
<li><a href="/health.json">Health</a></li>
<li><a href="/api/highway/status">Route status</a></li>
<li><a href="/api/highway/postman">Postman checks</a></li>
<li><a href="/api/pay/quote?amount=25">Sample fee estimate for $25</a></li>
</ul></main></body></html>`;

const payloads = {
  '/health.json': {
    runtime: 'node-esm',
    required_public_routes: approvedPaths,
    guardrails: [
      'controlled-pilot/advisory output only', 'no public production traffic cutover',
      'no public payment execution', 'no public private-data transfer',
      'no public device activation', 'no unsupported emergency-service claims'
    ]
  },
  '/api/highway/status': {
    status: 'route-map-online',
    routes: approvedPaths.map(route => ({ route, state: 'served' }))
  },
  '/api/highway/postman': {
    proof: 'public-runtime-route-check',
    postman_collection: 'skygrid-runtime-proof-lane.postman_collection.json',
    expected_assertions: ['HTTP 200 on public demo routes', 'JSON on status and quote routes', 'no execution on unsafe routes']
  },
  '/api/pay/quote?amount=25': {
    quote_only: true, amount_usd: 25, estimated_system_fee_rate: 0.035,
    estimated_system_fee_usd: 0.88, execution: 'disabled on public route', payment_activation: 'not performed'
  }
};

export function handleSkygridRequest(req, res) {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  if (req.method !== 'GET' || !approvedPaths.includes(req.url)) {
    res.statusCode = req.method === 'GET' ? 404 : 405;
    if (res.statusCode === 405) res.setHeader('allow', 'GET');
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    return res.end('Request outside the read-only SKYGRID demo.');
  }
  res.statusCode = 200;
  res.setHeader('x-skygrid-network', network);
  res.setHeader('x-skygrid-service', service);
  res.setHeader('x-skygrid-mode', mode);
  if (req.url === '/') {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end(home);
  }
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({
    ok: true, service, network, mode, ...payloads[req.url], timestamp: new Date().toISOString()
  }));
}

// Exercise the actual handler without opening a socket or contacting other nodes.
export function localRouteChecks() {
  try {
    return approvedPaths.length === 5 && new Set(approvedPaths).size === 5 && approvedPaths.every(url => {
      const response = {
        headers: {},
        setHeader(name, value) { this.headers[name] = value; },
        end(body) { this.body = body; }
      };
      handleSkygridRequest({ method: 'GET', url }, response);
      if (response.statusCode !== 200) return false;
      const type = response.headers['content-type'];
      if (url === '/') {
        return type === 'text/html; charset=utf-8' && response.body.includes(`<h1>${service}</h1>`);
      }
      if (type !== 'application/json; charset=utf-8') return false;
      const data = JSON.parse(response.body);
      if (data.ok !== true || data.service !== service || data.mode !== mode || data.network !== network) return false;
      switch (url) {
        case '/health.json':
          return data.runtime === 'node-esm' && approvedPaths.every(path => data.required_public_routes.includes(path));
        case '/api/highway/status':
          return data.status === 'route-map-online' && approvedPaths.every(path =>
            data.routes.some(item => item.route === path && item.state === 'served'));
        case '/api/highway/postman':
          return data.proof === 'public-runtime-route-check' && data.expected_assertions.length === 3;
        case '/api/pay/quote?amount=25':
          return data.quote_only === true && data.amount_usd === 25 && data.estimated_system_fee_usd === 0.88 &&
            data.estimated_system_fee_rate === 0.035 && data.execution === 'disabled on public route' &&
            data.payment_activation === 'not performed';
        default:
          return false;
      }
    });
  } catch {
    return false;
  }
}
