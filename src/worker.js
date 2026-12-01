import { findFinancialRequest } from "../lib/communication-boundary.mjs";
import { findBlockedExternalUrl } from "../lib/social-url-policy.mjs";

const PRODUCT = "SKYGRID Emergency Data On-Ramp";
const VERSION = "2026-06-14-skygrid-protocol-sponsors";

function json(payload, status = 200) {
  return Response.json(payload, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-SKYGRID-Product": PRODUCT,
      "X-SKYGRID-Runtime": VERSION
    }
  });
}

function sponsorUrl(env = {}) {
  const handle = env.GITHUB_SPONSORS_HANDLE || "MVPuknowme";
  return env.GITHUB_SPONSORS_URL || `https://github.com/sponsors/${handle}`;
}

function sponsorLinks(env) {
  return {
    payment_provider: "github_sponsors",
    sponsor_url: sponsorUrl(env),
    checkout_route: "/api/sponsors/link",
    messenger_contact_route: "/api/payments/messenger",
    legacy_route: "/api/stripe/device-link"
  };
}

function messengerUrl(env = {}) {
  const explicitUrl = String(env.FACEBOOK_MESSENGER_URL || "").trim();
  if (explicitUrl) return explicitUrl;

  const username = String(env.FACEBOOK_MESSENGER_USERNAME || "")
    .trim()
    .replace(/^@+/, "");
  if (!username) return null;

  return `https://m.me/${encodeURIComponent(username)}`;
}

function base() {
  return {
    ok: true,
    status: "online",
    service: PRODUCT,
    runtime: "cloudflare-worker",
    version: VERSION,
    mode: "controlled_pilot",
    sentinel: "fail_closed",
    public_runtime: true,
    payment_execution: false,
    device_activation: false,
    production_failover: false,
    private_data_movement: false,
    generated_at: new Date().toISOString()
  };
}

function routes() {
  return [
    "/",
    "/health",
    "/health.json",
    "/api/skygrid/status",
    "/api/skygrid/intake",
    "/api/highway/status",
    "/api/sponsors/link",
    "/api/payments/messenger",
    "/api/stripe/device-link"
  ];
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const state = base();

    if (["/", "/health", "/health.json"].includes(url.pathname)) {
      return json({
        ...state,
        ...(url.pathname === "/" ? sponsorLinks(env) : {}),
        routes: routes()
      });
    }

    if (url.pathname === "/api/skygrid/status" || url.pathname === "/api/highway/status") {
      return json({
        ...state,
        route: url.pathname,
        skygrid_protocol: "ready",
        transport: ["https"],
        protected_routes: true,
        highway: "advisory",
        routing: "pilot_only"
      });
    }

    if (url.pathname === "/api/sponsors/link") {
      return json({
        ok: true,
        status: "online",
        service: PRODUCT,
        route: "/api/sponsors/link",
        mode: "controlled_pilot",
        sentinel: "fail_closed",
        support_provider: "github_sponsors",
        sponsor_url: sponsorUrl(env),
        generated_at: new Date().toISOString()
      });
    }

    if (url.pathname === "/api/payments/messenger") {
      if (!["GET", "HEAD"].includes(request.method)) {
        const response = json({ ok: false, error: "method_not_allowed", payment_execution: false }, 405);
        response.headers.set("Allow", "GET, HEAD");
        return response;
      }
      const resolvedMessengerUrl = messengerUrl(env);
      if (!resolvedMessengerUrl) {
        return json({
          ok: false,
          error: "messenger_route_unconfigured",
          service: PRODUCT,
          route: "/api/payments/messenger",
          mode: "controlled_pilot",
          sentinel: "fail_closed",
          purpose: "payment_contact",
          payment_execution: false,
          generated_at: new Date().toISOString()
        }, 503);
      }

      return json({
        ok: true,
        status: "online",
        service: PRODUCT,
        route: "/api/payments/messenger",
        mode: "controlled_pilot",
        sentinel: "fail_closed",
        contact_provider: "facebook_messenger",
        purpose: "payment_contact",
        messenger_url: resolvedMessengerUrl,
        payment_execution: false,
        generated_at: new Date().toISOString()
      });
    }

    if (url.pathname === "/api/stripe/device-link") {
      return json({
        ...state,
        ...sponsorLinks(env),
        route: "/api/stripe/device-link",
        note: "Legacy compatibility route. Active provider is GitHub Sponsors. Use /api/sponsors/link."
      });
    }

    if (url.pathname === "/api/skygrid/intake") {
      if (request.method !== "POST") {
        return json({ ok: false, error: "method_not_allowed", allowed: ["POST"] }, 405);
      }

      let payload;
      try {
        payload = await request.json();
      } catch {
        return json({ accepted: false, reason: "invalid_json", payment_execution: false }, 400);
      }
      if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        return json({ accepted: false, reason: "invalid_payload", payment_execution: false }, 400);
      }

      const financialReason = findFinancialRequest(payload);
      if (financialReason) {
        return json({ accepted: false, reason: financialReason, payment_execution: false }, 403);
      }

      const blockedUrl = findBlockedExternalUrl(payload);
      if (blockedUrl) {
        return json(
          {
            accepted: false,
            mode: "controlled_pilot",
            service: PRODUCT,
            runtime: "cloudflare-worker",
            status: "quarantined",
            reason: blockedUrl.reason,
            classification: blockedUrl.classification,
            parameter: blockedUrl.parameter,
            malware_confirmed: false,
            source_path: blockedUrl.trail,
            generated_at: new Date().toISOString()
          },
          403
        );
      }

      return json(
        {
          accepted: true,
          mode: "controlled_pilot",
          service: PRODUCT,
          runtime: "cloudflare-worker",
          message: "Pilot intake acknowledged. No production failover activated.",
          payload_received: Boolean(Object.keys(payload).length),
          generated_at: new Date().toISOString()
        },
        202
      );
    }

    return json(
      {
        ...state,
        ok: false,
        error: "route_not_found",
        path: url.pathname,
        routes: routes()
      },
      404
    );
  }
};
