// One explicit public market-data read. No wallet, order, account or payment API.
// https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-ticker
const source = 'https://api.exchange.coinbase.com/products/ETH-USD/ticker';
const maxAge = 60_000;
const maxBody = 16_384;
const scale = 10n ** 18n;
const cent = scale / 100n;

function hold(reason) {
  return {
    status: 'HOLD',
    source,
    timestamp: null,
    receivedAt: null,
    validUntil: null,
    bidCents: null,
    askCents: null,
    ethUsdCents: null,
    reason,
    saleEvidence: false,
    allowedToExecute: false,
  };
}

// Exact fixed-point prices. Reject exponent notation, nonstrings and sub-cent bids.
function decimal(text) {
  if (typeof text !== 'string' || !/^(0|[1-9]\d{0,12})(?:\.\d{1,18})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const amount = BigInt(whole) * scale + BigInt(fraction.padEnd(18, '0'));
  return amount >= cent ? amount : null;
}

function quote(ticker, now) {
  const stamp = ticker?.time;
  if (typeof stamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(stamp))
    return hold('invalid_time');
  const at = Date.parse(stamp);
  if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 19) !== stamp.slice(0, 19)) {
    return hold('invalid_time');
  }
  if (at > now || now - at >= maxAge) return hold('stale_or_future');
  if (ticker.product_id !== undefined && ticker.product_id !== 'ETH-USD') return hold('wrong_market');
  const bid = decimal(ticker.bid),
    ask = decimal(ticker.ask),
    last = decimal(ticker.price);
  if (!bid || !ask || !last || bid > ask) return hold('invalid_price');
  // Reject a spread over 1% of bid, or last trade over 1% from midpoint.
  // One venue cannot detect a consistent error across all three fields.
  const sum = bid + ask;
  if ((ask - bid) * 100n > bid) return hold('wide_spread');
  if (last * 200n < sum * 99n || last * 200n > sum * 101n) return hold('outlier');
  const askCents = Number((ask + cent - 1n) / cent);
  return {
    status: 'INDICATIVE',
    source,
    timestamp: new Date(at).toISOString(),
    receivedAt: new Date(now).toISOString(),
    validUntil: new Date(at + maxAge).toISOString(),
    bidCents: Number(bid / cent),
    askCents,
    ethUsdCents: askCents,
    reason: 'single_venue_ask_only',
    saleEvidence: false,
    allowedToExecute: false,
  };
}

export async function fetchEthQuote({ live = false } = {}) {
  if (live !== true) return hold('opt_in_required');
  const signal = AbortSignal.timeout(5000);
  let response;
  try {
    response = await fetch(source, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal,
      headers: { accept: 'application/json', 'user-agent': 'SKYGRID-Capacity-Pilot/1.0' },
    });
    if (
      response.status !== 200 ||
      response.redirected ||
      response.url !== source ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') ||
      Number(response.headers.get('content-length')) > maxBody ||
      !response.body
    ) {
      await response.body?.cancel();
      return hold('invalid_response');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBody) return hold('response_too_large');
      chunks.push(chunk);
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    return quote(JSON.parse(text), Date.now());
  } catch {
    if (signal.aborted) return hold('timeout');
    return hold(response ? 'invalid_response' : 'network_unavailable');
  }
}

if (import.meta.main) {
  const result = await fetchEthQuote({
    live: process.argv.length === 3 && process.argv[2] === '--live',
  });
  console.log(JSON.stringify(result));
  if (result.status !== 'INDICATIVE') process.exitCode = 2;
}
