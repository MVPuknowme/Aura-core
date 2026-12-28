import { createPublicKey, verify } from 'node:crypto';

const roles = ['sender', 'receiver', 'owner'];
const domain = 'skygrid.atm.stripe-usd.pnpk-u2-gate9.v1';
const seconds = n => Number.isSafeInteger(n) && n >= 0;
const exact = (x, fields) => x !== null && typeof x === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(x)) &&
  Reflect.ownKeys(x).length === fields.length &&
  fields.every(k => Object.hasOwn(Object.getOwnPropertyDescriptor(x, k) ?? {}, 'value'));

// Sign explicit tuples, including each preceding signature in order. No local
// key material is required to construct the challenge for the external signer.
export function approvalBytes({ routeHash, issuedAt, expiresAt, role, id, at, prior }) {
  return Buffer.from(JSON.stringify([
    domain, routeHash, issuedAt, expiresAt, role, id, at,
    prior.map(a => [a.role, a.id, a.at, a.signature]),
  ]), 'utf8');
}

// Inject the active public-key registry from protected operator configuration
// only. Key ownership and revocation are checked when maintaining this registry.
function trustedKeys(registry) {
  if (!exact(registry, roles)) throw new Error();
  const ids = new Set(), keys = new Set();
  return roles.map(role => {
    const entry = registry[role];
    if (!exact(entry, ['id', 'publicKey'])) throw new Error();
    const { id, publicKey } = entry;
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(id) ||
        typeof publicKey !== 'string' || publicKey.length > 256 ||
        !publicKey.startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error();
    const key = createPublicKey(publicKey);
    const pem = key.export({ type: 'spki', format: 'pem' });
    if (key.asymmetricKeyType !== 'ed25519' || publicKey.replaceAll('\r\n', '\n').trimEnd() !== pem.trimEnd() ||
        ids.has(id.toLowerCase()) || keys.has(pem)) throw new Error();
    ids.add(id.toLowerCase());
    keys.add(pem);
    return { id, key };
  });
}

// A valid chain proves approval signatures only. The caller must verify the
// underlying route, enforce policy and atomically consume the one-use nonce.
export function verifyApprovals(input) {
  let u = 0;
  const hold = reason => ({ u, gate9: false, reason });
  try {
    if (!exact(input, ['routeHash', 'issuedAt', 'expiresAt', 'approvals', 'registry', 'now']))
      return hold('approval_input_invalid');
    const { routeHash, issuedAt, expiresAt, approvals, registry, now } = input;
    if (typeof routeHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(routeHash))
      return hold('route_hash_invalid');
    if (![issuedAt, expiresAt, now].every(seconds) || expiresAt <= issuedAt ||
        expiresAt - issuedAt > 120 || issuedAt > now || now >= expiresAt)
      return hold('approval_window_invalid');
    if (!Array.isArray(approvals) || approvals.length > 3 ||
        Reflect.ownKeys(approvals).length !== approvals.length + 1)
      return hold('approvals_invalid');
    let keys;
    try { keys = trustedKeys(registry); } catch { return hold('registry_invalid'); }
    const prior = [];
    for (const [i, role] of roles.entries()) {
      if (i >= approvals.length) return hold(role + '_required');
      const a = Object.getOwnPropertyDescriptor(approvals, i)?.value;
      if (!exact(a, ['role', 'id', 'at', 'signature']) || a.role !== role || a.id !== keys[i].id ||
          !seconds(a.at) || a.at < (prior.at(-1)?.at ?? issuedAt) || a.at > now ||
          typeof a.signature !== 'string' || a.signature.length !== 88)
        return hold(role + '_invalid');
      const sig = Buffer.from(a.signature, 'base64');
      const bytes = approvalBytes({ routeHash, issuedAt, expiresAt, role, id: a.id, at: a.at, prior });
      if (sig.length !== 64 || sig.toString('base64') !== a.signature || !verify(null, bytes, keys[i].key, sig))
        return hold(role + '_signature_invalid');
      prior.push(a);
      if (i < 2) u++;
    }
    return { u, gate9: true, reason: 'ok' };
  } catch {
    return hold('approval_input_invalid');
  }
}
