import assert from "node:assert/strict";
import test from "node:test";
import messenger from "../api/payments/messenger.js";
import deviceLink from "../api/stripe/device-link.js";
import worker from "../src/worker.js";

function fetchRoute(path, init) {
  return worker.fetch(new Request(new URL(path, "https://pilot.example"), init), {});
}

function intake(body) {
  return fetchRoute("/api/skygrid/intake", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body
  });
}

test("Worker intake rejects a transaction mixed with an outage message", async () => {
  const response = await intake(JSON.stringify({
    message: "Power restored",
    event: { transaction: { to: "0x" + "1".repeat(40), value: "0x5" } }
  }));
  const result = await response.json();
  assert.equal(response.status, 403);
  assert.equal(result.accepted, false);
  assert.equal(result.payment_execution, false);
});

test("Worker intake accepts a continuity message", async () => {
  const response = await intake(JSON.stringify({ message: "Power restored", site: "pilot-site" }));
  assert.equal(response.status, 202);
  assert.equal((await response.json()).accepted, true);
});

test("Worker intake refuses unreadable messages", async () => {
  for (const body of ['{"transaction":', "null"]) {
    const response = await intake(body);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).accepted, false);
  }
});

test("Worker health and communication status do not advertise checkout or execution", async () => {
  for (const path of ["/health", "/health.json", "/api/skygrid/status", "/api/highway/status"]) {
    const response = await fetchRoute(path);
    const state = await response.json();
    assert.equal(response.status, 200, path);
    assert.equal(state.payment_execution, false, path);
    for (const key of ["checkout_route", "sponsor_url", "payment_provider"]) {
      assert.equal(Object.hasOwn(state, key), false, `${path} exposes ${key}`);
    }
  }
});

test("Worker device link and directory retain sponsor discovery without payment execution", async () => {
  for (const path of ["/", "/api/stripe/device-link"]) {
    const response = await fetchRoute(path);
    const state = await response.json();
    assert.equal(response.status, 200, path);
    assert.equal(state.checkout_route, "/api/sponsors/link", path);
    assert.equal(state.payment_execution, false, path);
  }
});

test("Vercel device link exposes external sponsorship without payment execution", () => {
  const response = {
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; }
  };
  deviceLink({ method: "GET" }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.payment_provider, "github_sponsors");
  assert.equal(response.body.external_payment_redirect, true);
  assert.equal(response.body.payment_execution, false);
});

test("Messenger contact lookup refuses transaction submissions on both hosts", async () => {
  const body = { transaction: { amount: 10, currency: "USD" } };
  const workerResponse = await fetchRoute("/api/payments/messenger", {
    method: "POST", body: JSON.stringify(body)
  });
  assert.equal(workerResponse.status, 405);
  assert.equal(workerResponse.headers.get("allow"), "GET, HEAD");
  assert.equal((await workerResponse.json()).payment_execution, false);

  const headers = new Headers();
  const apiResponse = {
    setHeader(name, value) { headers.set(name, value); },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; }
  };
  messenger({ method: "POST", body }, apiResponse);
  assert.equal(apiResponse.statusCode, 405);
  assert.equal(headers.get("allow"), "GET, HEAD");
  assert.equal(apiResponse.body.payment_execution, false);
});
