// Inspect structured requests only. A message can discuss an amount or cite
// a transaction hash without asking the communications service to handle money.
const transactionReason = "financial_transaction_requires_separate_route";
const executionFlags = new Map([
  ["wallet_signing_requested", "wallet_signing_prohibited"],
  ["transaction_broadcast_requested", "transaction_broadcast_prohibited"],
  ["payment_execution_requested", "payment_execution_prohibited"],
  ["bridge_execution_requested", "bridge_execution_prohibited"]
]);
const financialEnvelopes = new Set([
  "transaction", "transactions", "payment_intent", "payment_request",
  "transfer_request", "payout_request", "unsigned_transaction",
  "signed_transaction", "raw_transaction"
]);
const financialActions = new Set([
  "native_transfer", "erc20_transfer", "erc20_approval", "mint_token",
  "send_payment", "execute_payment", "sign_transaction", "broadcast_transaction"
]);
const financialRpcMethods = new Set([
  "eth_sendTransaction", "eth_sendRawTransaction", "eth_signTransaction",
  "wallet_sendCalls", "solana_signAndSendTransaction"
]);
const address = /^0x[\da-f]{40}$/i;
const fiatIntents = new Set(["payment", "transfer", "payout"]);
const discriminators = new Set(["action", "operation", "kind", "type", "intent"]);

function fieldName(key) {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/-/g, "_").toLowerCase();
}

function looksLikeTransfer(item) {
  if (typeof item.to === "string" && address.test(item.to) &&
      (Object.hasOwn(item, "from") || Object.hasOwn(item, "chainId")) &&
      (Object.hasOwn(item, "value") || Object.hasOwn(item, "data"))) {
    return true;
  }

  // Price and currency alone can appear in service notices.
  return Object.hasOwn(item, "amount") && Object.hasOwn(item, "currency") &&
    ["recipient", "destination", "payee", "to"].some(key => Object.hasOwn(item, key));
}

export function findFinancialRequest(value) {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== "object") continue;
    if (looksLikeTransfer(item)) return transactionReason;

    for (const [key, child] of Object.entries(item)) {
      const field = fieldName(key);
      if (child === true && executionFlags.has(field)) return executionFlags.get(field);
      if (child && typeof child === "object") {
        if (financialEnvelopes.has(field)) return transactionReason;
        pending.push(child);
      }
      if (typeof child !== "string") continue;
      if (field === "raw_transaction" || field === "signed_transaction") return transactionReason;
      if (field === "method" && financialRpcMethods.has(child)) return transactionReason;
      if (discriminators.has(field)) {
        const intent = fieldName(child);
        if (financialActions.has(intent) || (fiatIntents.has(intent) && Object.hasOwn(item, "amount"))) {
          return transactionReason;
        }
      }
    }
  }
  return null;
}
