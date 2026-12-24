import { createHash, randomUUID } from 'node:crypto';

const BANKS = Object.freeze({ chime: 'ins_35', sofi: 'ins_126339' });
const providers = ['stripe', 'plaid', 'chime', 'sofi', 'allbridge_core'];
const flags = Object.freeze({
  sentinel: 'fail_closed',
  mode: 'controlled_pilot',
  payment_execution_allowed: false,
  wallet_signing_allowed: false,
  transaction_broadcast_allowed: false,
  funds_moved: false,
});
const value = (env, key) => typeof env[key] === 'string' ? env[key].trim() : '';
const row = (provider, status, reasons = []) => ({ provider, status, reasons });
const hash = (data) => 'sha256:' + createHash('sha256').update(JSON.stringify(data)).digest('hex');

function stripeConfig(env) {
  const mode = value(env, 'SKYGRID_ATM_STRIPE_MODE') || 'test';
  const key = value(env, 'SKYGRID_ATM_STRIPE_READ_KEY');
  const reasons = [];
  if (!['test', 'live'].includes(mode)) reasons.push('stripe_mode_invalid');
  if (!key) reasons.push('stripe_restricted_read_key_missing');
  else if (!/^rk_(test|live)_[A-Za-z0-9_]+$/.test(key) || !key.startsWith('rk_' + mode + '_'))
    reasons.push('stripe_restricted_key_mode_mismatch');
  return { mode, key, reasons };
}
function plaidConfig(env, bank) {
  const mode = value(env, 'SKYGRID_ATM_PLAID_ENV') || 'sandbox';
  const clientId = value(env, 'SKYGRID_ATM_PLAID_CLIENT_ID');
  const secret = value(env, 'SKYGRID_ATM_PLAID_SECRET');
  const reasons = [];
  if (!['sandbox', 'production'].includes(mode)) reasons.push('plaid_environment_invalid');
  if (!clientId) reasons.push('plaid_client_id_missing');
  if (!secret) reasons.push('plaid_secret_missing');
  let accessToken, accountId, institutionId;
  if (bank) {
    const prefix = 'SKYGRID_ATM_' + bank.toUpperCase() + '_';
    accessToken = value(env, prefix + 'PLAID_ACCESS_TOKEN');
    accountId = value(env, prefix + 'PLAID_ACCOUNT_ID');
    institutionId = mode === 'production' ? BANKS[bank] : value(env, prefix + 'SANDBOX_INSTITUTION_ID');
    if (!accessToken) reasons.push('bank_consent_token_missing');
    else if (!accessToken.startsWith('access-' + mode + '-')) reasons.push('bank_token_environment_mismatch');
    if (!accountId) reasons.push('bank_account_id_missing');
    if (!institutionId) reasons.push('sandbox_institution_id_missing');
  }
  return { mode, clientId, secret, accessToken, accountId, institutionId, reasons };
}
function bridgeConfig(env) {
  const sourceChain = value(env, 'SKYGRID_ATM_BRIDGE_SOURCE_CHAIN');
  const sourceToken = value(env, 'SKYGRID_ATM_BRIDGE_SOURCE_TOKEN');
  const destinationChain = value(env, 'SKYGRID_ATM_BRIDGE_DESTINATION_CHAIN');
  const destinationToken = value(env, 'SKYGRID_ATM_BRIDGE_DESTINATION_TOKEN');
  const validChain = (s) => /^[A-Z0-9_]{2,16}$/.test(s);
  const validToken = (s) => /^[A-Za-z0-9:._-]{3,160}$/.test(s);
  const reasons = [];
  if (!validChain(sourceChain) || !validChain(destinationChain) || sourceChain === destinationChain) reasons.push('bridge_chain_pair_invalid_or_missing');
  if (!validToken(sourceToken) || !validToken(destinationToken)) reasons.push('bridge_exact_token_addresses_required');
  return { sourceChain, sourceToken, destinationChain, destinationToken, reasons };
}

export function diagnoseAtm(env = {}, { sdkInstalled = false } = {}) {
  const bankRows = Object.keys(BANKS).map(bank => {
    const config = plaidConfig(env, bank);
    return row(bank, config.reasons.length ? 'HOLD' : 'CONFIGURED_UNVERIFIED', config.reasons);
  });
  const stripe = stripeConfig(env);
  const plaid = plaidConfig(env);
  const bridge = bridgeConfig(env);
  const bridgeReasons = [...bridge.reasons, ...(!sdkInstalled ? ['allbridge_sdk_not_installed'] : [])];
  return {
    schema: 'skygrid.atm.diagnostic.v1', ...flags, network_requests: 0,
    providers: [
      row('stripe', stripe.reasons.length ? 'HOLD' : 'CONFIGURED_UNVERIFIED', stripe.reasons),
      row('plaid', plaid.reasons.length ? 'HOLD' : 'CONFIGURED_UNVERIFIED', plaid.reasons),
      ...bankRows,
      row('allbridge_core', bridgeReasons.length ? 'HOLD' : 'CONFIGURED_UNVERIFIED', bridgeReasons),
      row('unverified_external_domain', 'QUARANTINED', ['independent_attribution_and_authorization_required']),
    ],
  };
}

const MAX_BODY = 1024 * 1024;
async function readJson(fetcher, url, init) {
  const response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok || response.redirected || !response.body) throw new Error('provider_http_or_redirect_error');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) throw new Error('provider_response_too_large');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function stripeUsd(list) {
  if (!Array.isArray(list)) throw new Error('invalid_stripe_balance');
  const usd = list.filter(x => x?.currency === 'usd');
  if (usd.length > 1 || usd.some(x => !Number.isSafeInteger(x.amount))) throw new Error('invalid_stripe_usd_balance');
  return usd.length === 1 ? String(usd[0].amount) : null;
}
function bankUsdCents(n) {
  if (n === null || n === undefined) return null;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error('invalid_bank_balance');
  const s = String(n);
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) throw new Error('invalid_bank_minor_units');
  const [whole, fraction = ''] = s.replace(/^-/, '').split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return (s.startsWith('-') ? -cents : cents).toString();
}
const sameToken = (a, b) => /^0x[0-9a-f]{40}$/i.test(a) && /^0x[0-9a-f]{40}$/i.test(b)
  ? a.toLowerCase() === b.toLowerCase() : a === b;

async function defaultLoadBridge() {
  const { AllbridgeCoreSdk, nodeRpcUrlsDefault } = await import('@allbridge/bridge-core-sdk');
  return new AllbridgeCoreSdk(nodeRpcUrlsDefault);
}

export async function probeAtmProvider(provider, env = {}, options = {}) {
  const out = { schema: 'skygrid.atm.read.v1', ...flags, provider: providers.includes(provider) ? provider : 'unknown', status: 'HOLD', reasons: [] };
  if (!providers.includes(provider) || provider === 'plaid') return { ...out, reasons: ['select_a_specific_bank_or_provider'] };
  if (options.allowProviderRequest !== true) return { ...out, reasons: ['explicit_provider_read_required'] };
  const fetcher = options.fetcher ?? globalThis.fetch;
  try {
    if (provider === 'stripe') {
      const c = stripeConfig(env);
      if (c.reasons.length) return { ...out, reasons: c.reasons };
      if (c.mode === 'live' && options.allowLiveRead !== true) return { ...out, reasons: ['explicit_live_read_required'] };
      const data = await readJson(fetcher, 'https://api.stripe.com/v1/balance', {
        method: 'GET', headers: { Authorization: 'Bearer ' + c.key, Accept: 'application/json' },
      });
      if (data.object !== 'balance' || data.livemode !== (c.mode === 'live')) throw new Error('stripe_mode_or_schema_mismatch');
      const available = stripeUsd(data.available), pending = stripeUsd(data.pending);
      return { ...out, status: 'READ_VERIFIED', environment: c.mode, observed_at: new Date().toISOString(), ...(options.showBalances === true ? { available_usd_minor: available, pending_usd_minor: pending } : {}) };
    }
    if (Object.hasOwn(BANKS, provider)) {
      const c = plaidConfig(env, provider);
      if (c.reasons.length) return { ...out, reasons: c.reasons };
      if (c.mode === 'production' && options.allowLiveRead !== true) return { ...out, reasons: ['explicit_live_read_required'] };
      const data = await readJson(fetcher, 'https://' + c.mode + '.plaid.com/accounts/balance/get', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ client_id: c.clientId, secret: c.secret, access_token: c.accessToken, options: { account_ids: [c.accountId] } }),
      });
      if (data.item?.institution_id !== c.institutionId || !Array.isArray(data.accounts)) throw new Error('bank_institution_or_schema_mismatch');
      const matched = data.accounts.filter(a => a.account_id === c.accountId);
      if (matched.length !== 1) return { ...out, reasons: ['bank_account_not_resolved'] };
      const bank = matched[0];
      if (bank.type !== 'depository' || !['checking', 'savings'].includes(bank.subtype)) return { ...out, reasons: ['bank_account_not_eligible_depository'] };
      if (!bank.balances || bank.balances.iso_currency_code !== 'USD') return { ...out, reasons: ['bank_currency_or_balance_unknown'] };
      const available = bankUsdCents(bank.balances.available), current = bankUsdCents(bank.balances.current);
      return { ...out, status: 'READ_VERIFIED', environment: c.mode, synthetic: c.mode === 'sandbox', observed_at: new Date().toISOString(), payout_destination_verified: false,
        ...(options.showBalances === true ? { available_usd_minor: available, current_usd_minor: current } : {}) };
    }
    const c = bridgeConfig(env);
    if (c.reasons.length) return { ...out, reasons: c.reasons };
    if (options.allowLiveRead !== true) return { ...out, reasons: ['explicit_live_catalog_read_required'] };
    const sdk = await (options.loadBridge ?? defaultLoadBridge)();
    // The only SDK operation invoked here is a public token catalog read; never create raw transactions or call bridge.send.
    const map = await sdk.chainDetailsMap();
    const match = (chain, token) => Array.isArray(map?.[chain]?.tokens) &&
      map[chain].tokens.filter(t => typeof t.tokenAddress === 'string' && sameToken(t.tokenAddress, token)).length === 1;
    if (!match(c.sourceChain, c.sourceToken) || !match(c.destinationChain, c.destinationToken))
      return { ...out, reasons: ['bridge_token_pair_not_in_catalog'] };
    return { ...out, status: 'CATALOG_MATCH_ONLY', observed_at: new Date().toISOString(), route_supported: 'UNVERIFIED', quote_verified: false, wallet_verified: false };
  } catch {
    // Do not expose provider response bodies, exception messages, URLs with credentials or identities.
    return { ...out, reasons: ['provider_read_failed_or_response_invalid'] };
  }
}

export function prepareFiatIntent({ operation, source, destination, amountUsdMinor } = {}, now = new Date()) {
  const allowed = (operation === 'deposit' && Object.hasOwn(BANKS, source) && destination === 'stripe') ||
    (['withdrawal', 'cashout'].includes(operation) && source === 'stripe' && Object.hasOwn(BANKS, destination));
  if (!allowed || typeof amountUsdMinor !== 'string' || !/^[1-9]\d{0,11}$/.test(amountUsdMinor)) {
    return { schema: 'skygrid.atm.intent.v1', ...flags, status: 'HOLD', reasons: ['unsupported_route_or_invalid_usd_minor_units'] };
  }
  const intent = { intent_id: randomUUID(), operation, source, destination, amount_usd_minor: amountUsdMinor,
    currency: 'USD', created_at: now.toISOString() };
  return { schema: 'skygrid.atm.intent.v1', ...flags, ...intent, intent_hash: hash(intent),
    status: 'HOLD', reasons: ['provider_payment_grant_missing', 'exact_destination_binding_missing', 'external_settlement_evidence_missing'],
    validation_fee_usd_minor: '0', fee_charged: false };
}

export function prepareBridgeIntent(env = {}, amountAtomic, now = new Date()) {
  const c = bridgeConfig(env);
  if (c.reasons.length || typeof amountAtomic !== 'string' || !/^[1-9]\d{0,77}$/.test(amountAtomic) || BigInt(amountAtomic) >= 2n ** 256n) {
    return { schema: 'skygrid.atm.crypto-intent.v1', ...flags, status: 'HOLD', reasons: [...c.reasons, 'valid_exact_atomic_amount_and_token_route_required'] };
  }
  const binding = {
    intent_id: randomUUID(), provider: 'allbridge_core', source_chain: c.sourceChain, source_token: c.sourceToken,
    destination_chain: c.destinationChain, destination_token: c.destinationToken, amount_atomic: amountAtomic, created_at: now.toISOString(),
  };
  return { schema: 'skygrid.atm.crypto-intent.v1', ...flags, intent_id: binding.intent_id,
    intent_hash: hash(binding), provider: 'allbridge_core', amount_atomic: amountAtomic, created_at: binding.created_at,
    status: 'HOLD', reasons: ['exact_wallet_binding_missing', 'bridge_route_and_quote_unverified', 'offramp_and_bank_grant_missing'],
    fiat_conversion_verified: false, fee_charged: false };
}
