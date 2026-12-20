import { createWatchOnlyWallet, watchOnlyConfigFromEnv, WatchOnlyWalletError } from "../lib/skygrid-watch-only-wallet.mjs";

const requested = process.argv[2] ?? "both";
if (process.argv.length > 3 || !["scroll", "base", "both"].includes(requested)) {
  console.error("Usage: node scripts/skygrid-wallet-read.mjs [scroll|base|both]");
  process.exitCode = 2;
} else {
  const names = requested === "both" ? ["scroll", "base"] : [requested];
  const observations = {};
  for (const name of names) {
    try {
      const wallet = createWatchOnlyWallet(watchOnlyConfigFromEnv(process.env, name));
      observations[name] = { ok: true, snapshot: await wallet.getSnapshot() };
    } catch (error) {
      observations[name] = { ok: false, error: error instanceof WatchOnlyWalletError ? error.code : "wallet_read_failed" };
      process.exitCode = 1;
    }
  }
  console.log(JSON.stringify({
    component: "rec-rake recyclermatic money hole",
    mode: "read_only_non_custodial",
    observations
  }, null, 2));
}
