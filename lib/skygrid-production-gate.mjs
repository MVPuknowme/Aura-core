import { createPublicKey, verify } from "node:crypto";

const roles = ["sender", "receiver", "production"];
const stableRefs = ["refs/heads/MVPuknowme", "refs/heads/master"];
const workers = ["cloudflare-worker.yml", "cloudflare-worker.fixed.yml"];
const windowMs = 15 * 60 * 1000;

function exact(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

// The verifier derives the target from the runner. The approval cannot choose it.
export function signingBytes(context, evidence, role) {
  const { repository, ref, sha, workflow, runNumber, runAttempt } = context;
  const proof = evidence[role];
  const payload = [
    "skygrid.worker.production.gate9.v1", "skygrid-emergency-on-ramp",
    repository, ref, sha, workflow, runNumber, runAttempt, evidence.u, evidence.expiresAt,
    role, proof.id, proof.at
  ];
  if (role === "production") {
    for (const party of ["sender", "receiver"]) {
      const { id, at, signature } = evidence[party];
      payload.push([party, id, at, signature]);
    }
  }
  return Buffer.from(JSON.stringify(payload), "utf8");
}

export function evaluateGate9({ context, trust, evidence, now = Date.now() } = {}) {
  const result = (decision, reason) => ({ gate: 9, decision, reason, executionAllowed: false });
  const hold = reason => result("HOLD", reason);
  try {
    if (context?.repository !== "MVPuknowme/Aura-core" || !stableRefs.includes(context.ref)
        || !workers.includes(context.workflow) || context.runAttempt !== "1"
        || typeof context.sha !== "string" || !/^[0-9a-f]{40}$/.test(context.sha)
        || typeof context.runNumber !== "string" || !/^[1-9][0-9]*$/.test(context.runNumber)) {
      return hold("invalid_release_target");
    }
    if (!exact(trust, roles) || !exact(evidence, ["u", "expiresAt", ...roles]) || evidence.u !== 2) {
      return hold("missing_or_invalid_approvals");
    }
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(evidence.expiresAt)
        || evidence.expiresAt <= now) return hold("invalid_or_expired_window");

    const identities = new Set();
    const keys = new Set();
    for (const role of roles) {
      const signer = trust[role];
      const proof = evidence[role];
      if (!exact(proof, ["id", "at", "signature"]) || !exact(signer, ["id", "publicKey"])
          || typeof signer.id !== "string" || !/^[A-Za-z0-9._@-]{1,128}$/.test(signer.id)
          || proof.id !== signer.id || identities.has(signer.id.toLowerCase())) return hold("invalid_signer");
      identities.add(signer.id.toLowerCase());
      if (!Number.isSafeInteger(proof.at) || proof.at <= 0 || proof.at > now
          || evidence.expiresAt - proof.at > windowMs) return hold("invalid_approval_time");
      if (role === "production" && proof.at <= Math.max(evidence.sender.at, evidence.receiver.at)) {
        return hold("final_signature_out_of_order");
      }
      if (typeof signer.publicKey !== "string" || !signer.publicKey.startsWith("-----BEGIN PUBLIC KEY-----")) {
        return hold("invalid_trust");
      }
      const key = createPublicKey(signer.publicKey);
      const identity = key.export({ format: "der", type: "spki" }).toString("base64");
      if (key.asymmetricKeyType !== "ed25519" || keys.has(identity)) return hold("invalid_or_reused_key");
      keys.add(identity);
      if (typeof proof.signature !== "string" || proof.signature.length !== 88) return hold("invalid_signature");
      const sig = Buffer.from(proof.signature, "base64");
      if (sig.length !== 64 || sig.toString("base64") !== proof.signature
          || !verify(null, signingBytes(context, evidence, role), key, sig)) return hold("invalid_signature");
    }
    return result("PASS", "u2_and_final_signature_verified");
  } catch {
    return hold("malformed_approval");
  }
}

export function runnerGate9(env) {
  try {
    const prefix = env.GITHUB_REPOSITORY + "/.github/workflows/";
    const workflow = workers
      .find(name => env.GITHUB_WORKFLOW_REF === prefix + name + "@" + env.GITHUB_REF);
    return evaluateGate9({
      context: {
        repository: env.GITHUB_REPOSITORY, ref: env.GITHUB_REF, sha: env.GITHUB_SHA, workflow,
        runNumber: env.GITHUB_RUN_NUMBER, runAttempt: env.GITHUB_RUN_ATTEMPT
      },
      trust: JSON.parse(env.SKYGRID_RELEASE_TRUST),
      evidence: JSON.parse(env.SKYGRID_RELEASE_EVIDENCE)
    });
  } catch {
    return { gate: 9, decision: "HOLD", reason: "missing_or_malformed_input", executionAllowed: false };
  }
}
