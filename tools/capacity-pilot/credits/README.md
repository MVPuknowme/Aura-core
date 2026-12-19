# Local analytics credit drill

One service unit represents one completed, licensed aggregate analytics report. This example uses synthetic reports only. It has no consumer data, monetary backing, payout, exchange or transfer function.

Run these commands from the capacity pilot folder using Python 3.12. The tested environment was Linux x86-64. Installing the pinned tools requires an approved package source or a prepared wheel cache. The subsequent drill is offline.

```powershell
$envDir = Join-Path $HOME 'skygrid-credit-tools'
python -m venv $envDir
$python = Join-Path $envDir 'Scripts/python.exe'
& $python -m pip install --only-binary=:all: -r credits/requirements.txt
& $python credits/check_credits.py
```

On POSIX use the interpreter at `$HOME/skygrid-credit-tools/bin/python` after creating the environment. Keep the interpreter and toolchain outside the project.

To test the link with a synthetic report, add `--proof` and a nonzero digest of exactly 64 hexadecimal characters without a prefix. The default is a deterministic fixture. Only use an opaque synthetic ID. The program repeats the supplied digest in its result. Never pass customer identifiers, credentials or wallet keys.

The harness compiles [ReportCredit.vy](ReportCredit.vy) and runs its bytecode directly in an in-memory EVM. It builds no signed transaction, opens no RPC connection and installs no contract account. Every invocation starts with fresh state. Chain ID 31337 is a fixture guard. The in-memory harness provides the isolation.

A successful run shows one unit granted and consumed with zero remaining. It also checks the 1,000-unit boundary using a separate batch proof and rejects invalid callers, repeated proofs, overdraws, transfers and payments. Only the simulated operator can grant units. Only the credited account can use its own balance.

A proof ID prevents duplicate use within this simulation. The contract cannot check whether a report exists, a license is valid or consent was given. A production decision would need independently authenticated evidence, revocation handling and durable replay protection. No result permits a real service charge or an on-chain action.
