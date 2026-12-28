# PNPK relight execution hold

SKYGRID Protocol (skygrid-protocol.net) keeps production relight execution
unavailable while original-authority verification and durable atomic receipt
consumption are missing at the execution boundary.

The signed preflight endpoint remains an evidence check. A `RELIGHT_APPROVED`
receipt, caller-supplied approval booleans or a recomputed receipt checksum do
not authorize execution. The existing executor rejects every request with
`relight_executor_authority_integration_required`; its network POST transport
has been removed.

The configured API execution endpoint returns HTTP 503 and `FAIL_CLOSED` before
reading a request body. Status reports `execution_available: false` separately
from whether executor environment settings are present. Existing unconfigured
requests retain their HTTP 503 configuration error.

Restoring execution requires independently reviewed verification of original
authority bound to exact execution bytes, policy, issuer, environment and
target; independent u=2 parties; and durable atomic consumption with recovery,
replay and concurrency evidence at that same boundary. The offline SQLite
adapter is not integrated into this runtime. Revocation, isolation, rollback
and production adapter evidence remain release requirements under MVP-93.

The regression suite intentionally removes synthetic `RELIGHT_COMPLETED` and
`ROLLBACK_REQUIRED` success paths. It proves that forged, precomputed, stale,
tampered, repeated and concurrent input, including genuine synthetic signed
preflight evidence, causes no executor or health fetch. These tests establish
containment, not production authorization or completion of MVP-93.
