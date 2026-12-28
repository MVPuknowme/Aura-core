import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { verifyApprovals } from './atm-approvals.mjs';

// No transport, credentials or signing keys. An approved rehearsal is never a grant.
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const hash = value => digest(JSON.stringify(value));
const sha = x => typeof x === 'string' && /^sha256:[a-f0-9]{64}$/.test(x);
const cents = n => Number.isSafeInteger(n) && n >= 0;
const fresh = (at, now) => cents(at) && at <= now && now - at < 120;
const bankIds = Object.freeze({ chime: 'ins_35', sofi: 'ins_126339' });
const safety = Object.freeze({
  schema: 'skygrid.atm.settlement.v1', status: 'HOLD', mode: 'controlled_pilot',
  synthetic: true, sentinel: 'fail_closed',
  payment_execution_allowed: false, wallet_signing_allowed: false,
  transaction_broadcast_allowed: false, funds_moved: false, fee_charged: false,
  provider_requests: 0, production_signature_requested: false,
});
const baseReasons = ['payment_execution_blocked', 'stripe_live_mode_blocked'];
const deny = (...reasons) => ({ ...safety, u: 0, gate9: false, reasons: [...baseReasons, ...reasons] });

function policyFingerprint() {
  const bytes = readFileSync(new URL('../bridge/skygrid-emergency-onramp.pnpk', import.meta.url));
  const p = JSON.parse(bytes);
  if (p.pnpk_profile !== 'runtime-policy' || p.mode !== 'controlled_pilot' || p.sentinel !== 'fail_closed' ||
      p.runtime_policy?.payment_execution !== false || p.platforms?.stripe?.mode !== 'test_or_disabled' ||
      p.platforms.stripe.live_mode_allowed !== false ||
      !p.aura_core_ai_switch?.blocked_actions?.includes('payment_execution') ||
      !p.provisioning_router?.guardrails?.includes('No payment execution')) throw new Error('policy');
  return digest(bytes);
}

// Only normalized, private observations belong here. The trusted binding is
// provisioned out of band, never inferred from a bank label or four digits.
function inspect(input, binding, now) {
  const { account: a, balance, bank, ledger: l, amount, issuedAt, expiresAt, nonce, observedAt } = input;
  const issues = [];
  if (!fresh(observedAt, now) || !fresh(issuedAt, now) || !cents(expiresAt) ||
      expiresAt <= now || expiresAt - issuedAt > 120 || observedAt > issuedAt ||
      typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) issues.push('invalid_or_stale_exchange');
  if (!cents(amount) || amount < 1 || amount > 999999999999) issues.push('positive_integer_cents_required');
  if (a?.object !== 'account' || a.country !== 'US' || a.payouts_enabled !== true ||
      typeof a.id !== 'string' || !/^acct_[a-zA-Z0-9]+$/.test(a.id)) issues.push('stripe_account_unavailable');
  if (a?.settings?.payouts?.schedule?.interval !== 'manual') issues.push('automatic_or_unknown_schedule');
  const usd = Array.isArray(balance?.available) ? balance.available.filter(v => v?.currency === 'usd') : [];
  if (balance?.object !== 'balance' || balance.livemode !== false) issues.push('test_balance_required');
  if (!input.balanceSource || input.balanceSource !== a?.id) issues.push('balance_account_mismatch');
  // A pending balance and another source type can never fund this card-only route.
  if (usd.length !== 1 || !cents(usd[0]?.amount) || !cents(usd[0]?.source_types?.card) ||
      usd[0].amount < 1 || usd[0].amount < amount || usd[0].source_types.card < amount)
    issues.push('available_usd_insufficient_or_unknown');
  const dest = a?.external_accounts?.data;
  const rows = Array.isArray(dest) ? dest.filter(d => d?.id === binding?.destination) : [];
  const d = rows[0];
  if (rows.length !== 1 || d?.object !== 'bank_account' || typeof d.id !== 'string' ||
      !/^ba_[A-Za-z0-9]+$/.test(d.id) || d.currency !== 'usd' || d.country !== 'US' ||
      (d.account != null && d.account !== a.id) || d.status !== 'new' ||
      !Array.isArray(d.available_payout_methods) || !d.available_payout_methods.includes('standard'))
    issues.push('external_bank_missing_or_ineligible');
  if (typeof bank?.name !== 'string' || bank.type !== 'depository' || !['checking','savings'].includes(bank.subtype) ||
      bank.currency !== 'usd' || !sha(bank.accountHash) || !Object.hasOwn(bankIds, bank.name) ||
      bank.institution !== bankIds[bank.name] || bank.consent !== true || !fresh(bank.observedAt, now) ||
      bank.observedAt > issuedAt) issues.push('bank_consent_or_depository_missing');
  if (!binding || binding.mode !== 'test' || binding.account !== a?.id || binding.bank !== bank?.name ||
      binding.accountHash !== bank?.accountHash || !sha(binding.ownershipProof) ||
      !cents(binding.validUntil) || binding.validUntil < expiresAt ||
      !cents(binding.limit) || amount > binding.limit) issues.push('independent_binding_or_limit_missing');
  // A single reconciled invoice/receipt can fund at most one draft in this pilot.
  if (!l || !sha(l.invoice) || !sha(l.receipt) || l.invoice === l.receipt || l.state !== 'posted' ||
      l.account !== a?.id || l.currency !== 'usd' || !fresh(l.observedAt, now) || l.observedAt > issuedAt ||
      ![l.gross, l.holds, l.withdrawn].every(cents) || !['founder','partner'].includes(l.capacityOwner)) {
    issues.push('posted_ledger_evidence_required');
  } else if (cents(amount)) {
    const gross = BigInt(l.gross);
    const share = l.capacityOwner === 'founder' ? gross : gross * 350n / 10000n;
    if (BigInt(amount) + BigInt(l.holds) + BigInt(l.withdrawn) > share)
      issues.push('exceeds_net_attribution');
  }
  return issues;
}

// Field order is part of the v1 signature contract. All references in the
// printable challenge are commitments, never raw Stripe or bank identifiers.
function challenge(input, binding, policy) {
  const { amount, nonce, issuedAt, expiresAt, ledger: l, account, observedAt, balance, bank } = input;
  const funds = balance.available.find(r => r.currency === 'usd');
  const fields = {
    profile: 'skygrid.atm.stripe-usd.rehearsal.v1', policy, amount, currency: 'usd',
    source_type: 'card', method: 'standard', bank: bank.name,
    account: hash(account.id), destination: hash(binding.destination), bankAccount: bank.accountHash,
    ownershipProof: binding.ownershipProof, validUntil: binding.validUntil, limit: binding.limit,
    invoice: l.invoice, receipt: l.receipt, gross: l.gross, capacityOwner: l.capacityOwner,
    holds: l.holds, withdrawn: l.withdrawn, ledgerAt: l.observedAt, observedAt,
    available: funds.amount, card: funds.source_types.card, bankAt: bank.observedAt,
    subtype: bank.subtype, nonce, issuedAt, expiresAt,
  };
  return { fields, routeHash: hash(fields) };
}

export function reviewSettlement(input, trusted, now = Math.floor(Date.now() / 1000)) {
  let policy;
  try { policy = policyFingerprint(); } catch { return deny('runtime_policy_unavailable_or_changed'); }
  try {
    if (!cents(now) || !input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(k => !['account','balance','balanceSource','bank','ledger','amount','issuedAt',
          'expiresAt','nonce','observedAt','approvals'].includes(k))) return deny('invalid_input');
    const issues = inspect(input, trusted?.binding, now);
    if (issues.length) return deny(...issues);
    const draft = challenge(input, trusted.binding, policy);
    const { issuedAt, expiresAt, approvals = [] } = input;
    const { u, gate9, reason } = verifyApprovals({
      routeHash: draft.routeHash, issuedAt, expiresAt, approvals, registry: trusted.registry, now,
    });
    return { ...safety, ...draft, u, gate9, reasons: gate9 ? [...baseReasons] : [...baseReasons, reason] };
  } catch { return deny('invalid_input'); }
}

// Only serialize an inert fixture. There is intentionally no send callback.
// The caller supplies one private, local SQLite journal for all rehearsals.
export function rehearseSettlement(input, trusted, db, now = Math.floor(Date.now() / 1000)) {
  const result = reviewSettlement(input, trusted, now);
  if (result.u !== 2 || !result.gate9) return result;
  const { fields: f, routeHash } = result;
  const snapshot = hash([f.account, f.observedAt]);
  const idempotency = hash(['skygrid.atm.rehearsal', f.account, f.receipt]);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS atm_rehearsal (nonce TEXT PRIMARY KEY, invoice TEXT UNIQUE NOT NULL, receipt TEXT UNIQUE NOT NULL, route TEXT UNIQUE NOT NULL, snapshot TEXT UNIQUE NOT NULL) STRICT');
    // One autocommit write before creating a fixture. Conflicts fail closed.
    if (db.isTransaction || db.prepare('INSERT OR IGNORE INTO atm_rehearsal VALUES (?,?,?,?,?)')
      .run(f.nonce, f.invoice, f.receipt, routeHash, snapshot).changes !== 1)
      return { ...result, reasons: [...baseReasons, 'replay_or_open_transaction'] };
  } catch { return { ...result, reasons: [...baseReasons, 'journal_unavailable'] }; }
  const form = new URLSearchParams({
    amount: String(f.amount), currency: f.currency, destination: trusted.binding.destination,
    method: f.method, source_type: f.source_type, 'metadata[route_hash]': routeHash,
  });
  return { ...result, rehearsal: 'REQUEST_BUILT_OFFLINE', idempotency,
    requestHash: hash(['POST', '/v1/payouts', idempotency, form.toString()]) };
}

// Reconcile Stripe test fixtures with an independently observed test deposit.
// A provider 'paid' response alone can still be followed by a failure.
export function reconcileRehearsal(draft, payout, posting, db) {
  const result = { ...safety, synthetic: true, matched: false };
  try {
    const f = draft.fields;
    const claim = db.prepare('SELECT route FROM atm_rehearsal WHERE nonce=? AND invoice=? AND receipt=?')
      .get(f.nonce, f.invoice, f.receipt);
    if (!claim || db.isTransaction || claim.route !== draft.routeHash || draft.synthetic !== true ||
        draft.rehearsal !== 'REQUEST_BUILT_OFFLINE' || draft.gate9 !== true || draft.u !== 2 ||
        hash(f) !== draft.routeHash || f.profile !== 'skygrid.atm.stripe-usd.rehearsal.v1' ||
        payout?.object !== 'payout' || payout.livemode !== false || payout.automatic !== false ||
        typeof payout.id !== 'string' || !/^po_[a-zA-Z0-9]+$/.test(payout.id) || payout.currency !== 'usd' || payout.amount !== f.amount ||
        payout.method !== f.method || payout.source_type !== f.source_type ||
        hash(payout.destination) !== f.destination || payout.metadata?.route_hash !== draft.routeHash)
      return { ...result, reconciliation: 'MISMATCH' };
    if (payout.status === 'failed' || payout.status === 'canceled' || payout.failure_code || payout.reversed_by)
      return { ...result, reconciliation: 'FAILED_OR_REVERSED' };
    if (payout.status !== 'paid' || posting?.status !== 'posted' || posting.payout !== payout.id ||
        posting.amount !== f.amount || posting.currency !== 'usd' || posting.accountHash !== f.bankAccount ||
        !sha(posting.proof) || [f.invoice, f.receipt, f.ownershipProof].includes(posting.proof))
      return { ...result, reconciliation: 'AWAITING_CONFIRMATION' };
    return { ...result, matched: true, reconciliation: 'SYNTHETIC_MATCH' };
  } catch { return { ...result, reconciliation: 'MISMATCH' }; }
}

// Accept a redacted report from an authorized, separate read-only check.
// No live provider access and no approval challenge can originate here.
export function assessPayoutReadiness(observation) {
  const reasons = [...baseReasons];
  const x = observation ?? {};
  if (x.payoutsEnabled !== true) reasons.push('payouts_disabled_or_unknown');
  if (!cents(x.availableUsdMinor) || !x.availableUsdMinor) reasons.push('no_confirmed_available_usd');
  if (x.schedule !== 'manual') reasons.push('automatic_or_unknown_schedule');
  if (!cents(x.requestedUsdMinor) || !x.requestedUsdMinor) reasons.push('amount_unspecified_or_invalid');
  else if (x.requestedUsdMinor > x.availableUsdMinor) reasons.push('insufficient_available_usd');
  if (x.standardDestination !== true) reasons.push('standard_destination_unconfirmed');
  if (x.depositoryObserved !== true) reasons.push('depository_unconfirmed');
  reasons.push('independent_binding_required', 'posted_ledger_evidence_required',
    'sender_and_receiver_attestations_required', 'gate9_not_requested');
  return { ...safety, schema: 'skygrid.atm.readiness.v1', synthetic: false, evidence: 'untrusted_summary',
    u: 0, gate9: false, reasons };
}
