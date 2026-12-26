import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  applyOperatorMode,
  DEFAULT_SKYGRID_EXTENSION_CLIENT_ID,
  DEFAULT_SKYGRID_OPERATOR,
  resolveExtensionClientConfig,
  resolveOperatorConfig,
  resolveRuntimeHost,
  sanitizeDirectListenerHeaders,
  validateOperatorRuntimePolicy
} from "../config/skygrid-operator.mjs";

test("defaults operator identity to MVPuknowme without making it an auth primitive", () => {
  const config = resolveOperatorConfig({});
  assert.equal(config.operator, DEFAULT_SKYGRID_OPERATOR);
  assert.equal(config.runtimeMode, "local");
  assert.equal(config.authorization, "independent_fail_closed_controls");
});

test("registers the approved Chromium extension as non-authorizing SKYGRID identity metadata", () => {
  assert.equal(DEFAULT_SKYGRID_EXTENSION_CLIENT_ID, "okfgecocjjeegpcaenbohgdhfhimieik");
  const config = resolveExtensionClientConfig({});
  assert.deepEqual(config, {
    clientId: DEFAULT_SKYGRID_EXTENSION_CLIENT_ID,
    clientType: "chromium_extension",
    authorization: "none",
    capabilities: {
      payment_execution: false,
      device_activation: false,
      production_failover: false,
      private_data_movement: false
    }
  });
});

test("rejects malformed SKYGRID extension client IDs", () => {
  assert.throws(
    () => resolveExtensionClientConfig({ SKYGRID_EXTENSION_CLIENT_ID: "not-a-chromium-extension-id" }),
    /invalid_skygrid_extension_client_id/
  );
});

test("rejects valid-format but unregistered SKYGRID extension client IDs", () => {
  assert.throws(
    () => resolveExtensionClientConfig({ SKYGRID_EXTENSION_CLIENT_ID: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }),
    /unregistered_skygrid_extension_client_id/
  );
});

test("removed hosting modes fail closed, including explicit local overrides on Vercel", () => {
  for (const mode of ["vercel", "vercel-build"]) {
    assert.throws(() => resolveOperatorConfig({ SKYGRID_RUNTIME_MODE: mode }), /invalid_skygrid_runtime_mode/);
  }
  assert.throws(() => resolveOperatorConfig({ VERCEL: "1", SKYGRID_RUNTIME_MODE: "local-container" }), /vercel_runtime_removed/);
});

test("local containers work independently and reject retired bypass options", () => {
  assert.equal(resolveOperatorConfig({ SKYGRID_RUNTIME_MODE: "local-container" }).runtimeMode, "local-container");
  assert.throws(() => resolveOperatorConfig({
    SKYGRID_RUNTIME_MODE: "local-container", SKYGRID_VERCEL_BYPASS: "local-container"
  }), /invalid_vercel_bypass_mode/);
  assert.throws(() => applyOperatorMode({ vercelBypass: true }), /invalid_vercel_bypass_mode/);
});

test("the operator CLI rejects retired bypass flags before starting any runtime", () => {
  const runner = fileURLToPath(new URL("../scripts/skygrid-operator-runner.mjs", import.meta.url));
  for (const mode of ["status", "local", "local-container"]) {
    for (const flag of ["--vercel-bypass", "--vercel-bypass=true"]) {
      const result = spawnSync(process.execPath, [runner, mode, flag], {
        // Even a regression must not bind a listener during this test.
        env: { ...process.env, PORT: "0" }, encoding: "utf8", timeout: 5000
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /invalid_vercel_bypass_mode/);
      assert.equal(result.stdout, "");
    }
  }
});

test("rejects malformed operator values", () => {
  assert.throws(
    () => resolveOperatorConfig({ SKYGRID_OPERATOR: "MVPuknowme admin=true" }),
    /invalid_skygrid_operator/
  );
});

test("rejects wildcard binds outside local-container mode", () => {
  assert.throws(
    () => resolveRuntimeHost({ HOST: "0.0.0.0" }, "local"),
    /wildcard_host_requires_local_container_mode/
  );
  assert.equal(
    resolveRuntimeHost({ HOST: "0.0.0.0" }, "local-container"),
    "0.0.0.0"
  );
});

test("validates inherited bypass state before applying a runtime mode", () => {
  const previous = {
    operator: process.env.SKYGRID_OPERATOR,
    runtimeMode: process.env.SKYGRID_RUNTIME_MODE,
    bypass: process.env.SKYGRID_VERCEL_BYPASS
  };

  try {
    process.env.SKYGRID_OPERATOR = "MVPuknowme";
    process.env.SKYGRID_RUNTIME_MODE = "local-container";
    process.env.SKYGRID_VERCEL_BYPASS = "typo";
    assert.throws(
      () => applyOperatorMode({ runtimeMode: "local-container", vercelBypass: false }),
      /invalid_vercel_bypass_mode/
    );
    assert.equal(process.env.SKYGRID_VERCEL_BYPASS, "typo");
  } finally {
    for (const [key, value] of Object.entries({
      SKYGRID_OPERATOR: previous.operator,
      SKYGRID_RUNTIME_MODE: previous.runtimeMode,
      SKYGRID_VERCEL_BYPASS: previous.bypass
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("direct listener strips spoofable forwarding identities by default", () => {
  const headers = {
    host: "localhost",
    "x-forwarded-for": "203.0.113.10",
    forwarded: "for=203.0.113.10",
    "x-real-ip": "203.0.113.10"
  };
  assert.equal(sanitizeDirectListenerHeaders(headers, {}), false);
  assert.deepEqual(headers, { host: "localhost" });

  const trusted = { "x-forwarded-for": "203.0.113.10" };
  assert.equal(
    sanitizeDirectListenerHeaders(trusted, { SKYGRID_TRUST_PROXY: "1" }),
    true
  );
  assert.equal(trusted["x-forwarded-for"], "203.0.113.10");
});

test("startup policy rejects the actual runtime execution fields", () => {
  const safePolicy = {
    mode: "controlled_pilot",
    sentinel: "fail_closed",
    runtime_policy: {
      payment_execution: false,
      device_activation: false,
      production_failover: false,
      private_data_movement: false
    }
  };
  assert.equal(validateOperatorRuntimePolicy(safePolicy), true);

  for (const field of Object.keys(safePolicy.runtime_policy)) {
    assert.throws(
      () => validateOperatorRuntimePolicy({
        ...safePolicy,
        runtime_policy: { ...safePolicy.runtime_policy, [field]: true }
      }),
      new RegExp(`operator_runtime_policy_enabled:${field}`)
    );
  }
});
