import helmStatus from "../api/skygrid/helm.js";
import runtimeHandler from "../api/runtime.mjs";
import aerodromeWalletHandler from "../api/aerodrome/wallet.mjs";
import dualLaneWalletHandler from "../api/wallet/dual-lane.mjs";
import watchOnlyWalletHandler from "../api/wallet/watch-only.mjs";

const dedicatedRoutes = new Map([
  ["/api/skygrid/helm", helmStatus],
  ["/api/aerodrome/wallet", aerodromeWalletHandler],
  ["/api/wallet/dual-lane", dualLaneWalletHandler],
  ["/api/wallet/watch-only", watchOnlyWalletHandler]
]);

function requestPath(req) {
  const host = req.headers?.host || "localhost";
  return new URL(req.url || "/", `http://${host}`).pathname;
}

export default async function localRuntimeRouter(req, res) {
  const handler = dedicatedRoutes.get(requestPath(req));
  if (handler) return handler(req, res);
  return runtimeHandler(req, res);
}
