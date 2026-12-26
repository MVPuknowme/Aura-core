import { createHash, timingSafeEqual } from "node:crypto";
import {
  createWatchOnlyWallet,
  watchOnlyConfigFromEnv,
  WATCH_ONLY_PERMISSIONS,
  WatchOnlyWalletError
} from "../../lib/skygrid-watch-only-wallet.mjs";

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.end(JSON.stringify({
    product: "SKYGRID Emergency Data On-Ramp",
    component: "rec-rake recyclermatic money hole",
    mode: "read_only_non_custodial",
    permissions: WATCH_ONLY_PERMISSIONS,
    ...payload
  }));
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return send(res, 405, { ok: false, failClosed: true, error: "method_not_allowed" });
  }
  // Public chain data must not silently publish the operator-to-wallet association.
  // This scoped HTTP read token is unrelated to wallet keys and is never returned.
  const token = process.env.SKYGRID_WALLET_READ_TOKEN;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
    return send(res, 503, { ok: false, failClosed: true, error: "wallet_http_auth_not_configured" });
  }
  const supplied = typeof req.headers?.authorization === "string"
    ? /^Bearer ([A-Za-z0-9_-]{32,128})$/i.exec(req.headers.authorization)?.[1]
    : undefined;
  if (!supplied || !timingSafeEqual(
    createHash("sha256").update(supplied).digest(),
    createHash("sha256").update(token).digest()
  )) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="skygrid-wallet-read"');
    return send(res, 401, { ok: false, failClosed: true, error: "wallet_read_unauthorized" });
  }
  let url;
  try { url = new URL(req.url || "/api/wallet/watch-only", "http://localhost"); } catch {
    return send(res, 400, { ok: false, failClosed: true, error: "invalid_request" });
  }
  if ([...url.searchParams.keys()].some((key) => key !== "network")
      || url.searchParams.getAll("network").length > 1) {
    return send(res, 400, { ok: false, failClosed: true, error: "unsupported_query" });
  }
  const network = url.searchParams.get("network") ?? "both";
  if (!["scroll", "base", "both"].includes(network)) {
    return send(res, 400, { ok: false, failClosed: true, error: "unsupported_network" });
  }
  const names = network === "both" ? ["scroll", "base"] : [network];
  let wallets;
  try {
    wallets = names.map((name) => [name, createWatchOnlyWallet(watchOnlyConfigFromEnv(process.env, name))]);
  } catch (error) {
    return send(res, 503, {
      ok: false, failClosed: true,
      error: error instanceof WatchOnlyWalletError ? error.code : "wallet_configuration_error"
    });
  }
  const results = await Promise.all(wallets.map(async ([name, wallet]) => {
    try { return [name, { ok: true, snapshot: await wallet.getSnapshot() }]; } catch (error) {
      return [name, { ok: false, error: error instanceof WatchOnlyWalletError ? error.code : "wallet_read_failed" }];
    }
  }));
  const observations = Object.fromEntries(results);
  const ok = results.every(([, result]) => result.ok);
  return send(res, ok ? 200 : 502, { ok, failClosed: !ok, observations });
}
