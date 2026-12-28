export const RELIGHT_EXECUTION_UNAVAILABLE_REASON =
  "relight_executor_authority_integration_required";

/**
 * Signed preflight receipts are evidence, not execution authority.
 *
 * This boundary has no verifier for original authority bound to the execution
 * target, policy and environment, or durable atomic consumption. Until those
 * controls are integrated and independently reviewed, every execution stays
 * fail-closed, including calls with an approved preflight receipt.
 */
export async function executeProductionRelight(_request = {}) {
  throw new Error(RELIGHT_EXECUTION_UNAVAILABLE_REASON);
}
