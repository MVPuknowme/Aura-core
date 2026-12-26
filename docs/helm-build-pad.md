# SKYGRID Protocol (skygrid-protocol.net) • Aura-Core Helm

The local Helm command checks one signed request for a build pad. It returns
a candidate for review or a hold. It cannot reserve space, change a route,
sign transactions, deploy software or bill anyone.

1. Michael Vincent Patrick authorizes a time-limited read of one public wallet
   on one network and a specific workload. An operator ID alone has no authority.
2. Helm requests a signed inventory from a separately configured HTTPS service.
   It checks the service signature, health, job binding, network and time window.
   The RPC reader checks the chain ID and requests the latest block number.
3. The reader requests the ETH balance of the configured public address at that
   block. Zero is a valid observation. The report omits both address and amount.
   A successful read establishes neither wallet ownership nor authority to spend.
4. AutoDrill checks each offer for enough threads, RAM, storage, GPUs and time in
   the requested region. The regional planner ranks eligible offers. Capacity
   must fit on one pad. Neither the local registration file nor a provider's
   activation flag can start a job.

## Offline verification

Run with Node 24 in the repository root.

```sh
node --test tests/skygrid-watch-only-helm.test.mjs
```

The tests use disposable keys, fictional inventory and simulated RPC replies.
GET /api/skygrid/helm on the operator exposes the stage names and a permanent
activation hold. It never invokes a remote service.

## Connected read, when authorized

Set SKYGRID_HELM_OWNER_PUBKEY and SKYGRID_HELM_SERVICE_PUBKEY to different
trusted Ed25519 public PEM file paths in the operator environment. Remove the
relevant pin to disable a compromised signer. Never source pins from a job.
Configure SKYGRID_HELM_INVENTORY_URL, SKYGRID_WALLET_NETWORK (scroll or base),
SKYGRID_WALLET_ADDRESS and the corresponding SKYGRID_SCROLL_RPC_URL or
SKYGRID_BASE_RPC_URL. Only use an approved service and RPC provider. The provider
will receive the public address. Do not supply wallet keys.

```sh
node scripts/skygrid-helm-plan.mjs --read-and-plan signed-job.json
```

Both envelopes have a payload and a base64 Ed25519 signature over the UTF-8
canonicalPayload of that payload. Use integer epoch milliseconds for at and
until, at most five minutes apart. The end is exclusive. Hashes use digest
from lib/autodrill-helm.mjs. Repeated reads during this window are possible.
These reports are never reusable activation grants.

The operator payload uses schema skygrid.helm.operator.v1, operator
michael-vincent-patrick, intent read_and_plan, id, at, until, network, region,
hours, demand (cpu_threads, memory_mb, storage_gb, gpu_count), wallet_hash
of the lower-case address, rpc_hash and service_hash of normalized URL strings.
The HTTPS GET sends X-SKYGRID-Job-Hash with the digest of this payload.
The service returns a signed skygrid.helm.inventory.v1 payload with job_hash,
at, until, healthy, network and at most 64 uniquely identified offers.
See the test fixture for exact fields. The service must independently validate
the PNPK receipts before attesting to the offers. Helm checks the signed claim
and digest format. It cannot independently verify physical capacity or a
receipt whose underlying evidence it has never received.

A REVIEW_ONLY result exits 0. Holds exit 1 and usage errors exit 2. No live
inventory endpoint, operator authorization, deployment schedule or keys ship
with this code.
