#!/usr/bin/env python3
"""Use the exact Skygrid edge evaluator to produce synthetic, run-bound mock evidence."""
from datetime import datetime, timezone, timedelta
import base64
import hashlib
import hmac
import importlib.util
import json
import os
from pathlib import Path
import secrets
import sys

# The caller supplies a reviewed, pinned checkout of Skygrid; no downloaded code is executed here.
source = Path(os.environ["SKYGRID_EDGE_EVALUATOR"]).resolve(strict=True)
if source.name != "edge-link-drill.py":
    raise SystemExit("invalid Skygrid evaluator path")
spec = importlib.util.spec_from_file_location("edge_link_drill", source)
edge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(edge)

request = json.load(sys.stdin)
run_id, scenario = request["run_id"], request["scenario"]
if not isinstance(run_id, str) or not run_id.startswith("mock-") or scenario not in {
    "normal", "cellular_down", "aws_down", "combined", "all_down", "no_capacity",
    "unknown_primary", "stale_edge", "unapproved_lease"
}:
    raise SystemExit("unknown mock scenario")
now = datetime.now(timezone.utc)
stamp = now.isoformat()
key = secrets.token_hex(32)
handoff_key = os.environ["SKYGRID_MOCK_HANDOFF_KEY"]
if len(handoff_key.encode()) < 32:
    raise SystemExit("mock handoff key too short")
policy = {
    "site": "mock-skygrid-site", "workload": "emergency_telemetry",
    "routes": [{"id": f"mock-{medium}", "transport": medium, "authorized": True}
               for medium in edge.ORDER],
}
samples = []
for route in policy["routes"]:
    down = scenario == "all_down" or (scenario in {"cellular_down", "combined"} and route["transport"] == "cellular")
    samples.append({"id": route["id"], "transport": route["transport"], "observed_at": stamp,
                    "path_verified": True, "mesh_verified": True,
                    "sent": 20, "delivered": 0 if down else 20, "median_latency_ms": 25})
payload = {"schema": 1, "site": policy["site"], "workload": policy["workload"],
           "issued_at": (now - timedelta(minutes=16)).isoformat() if scenario == "stale_edge" else stamp,
           "routes": samples}
evidence = {"payload": payload,
            "hmac_sha256": hmac.new(key.encode(), edge.canonical(payload), hashlib.sha256).hexdigest()}
report = edge.evaluate(policy, evidence, key, now)
attestation = {
    "schema": "skygrid.edge-mock-handoff.v1", "mode": "mock_only", "run_id": run_id,
    "issued_at": stamp, "expires_at": (now + timedelta(minutes=5)).isoformat(),
    "workload": policy["workload"], "status": report["status"],
    "priority": report["priority"], "selected_route": report["selected_route"],
    "selected_transport": report["selected_transport"],
    "edge_report_hash": "sha256:" + hashlib.sha256(edge.canonical(report)).hexdigest(),
}
encoded = edge.canonical(attestation)
print(json.dumps({"payload_b64": base64.b64encode(encoded).decode(),
                  "hmac_sha256": hmac.new(handoff_key.encode(), encoded, hashlib.sha256).hexdigest()}))
