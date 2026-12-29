# SKYGRID Removal Tool

Status: local/devcontainer-first, receipt-first, fail-closed.

Run this tool from the repository root to check local files against `config/skygrid-removal-map.v1.json`. The default map verifies that public route checks require explicit opt-in and that smoke tests avoid deployment protection bypass headers.

## Safe default

By default, PowerShell previews the operations.

```powershell
./scripts/Invoke-SkygridRemovalTool.ps1
```

Use Node.js directly for the same preview.

```powershell
node scripts/skygrid-removal-tool.mjs --dry-run
```

## Check one target

```powershell
./scripts/Invoke-SkygridRemovalTool.ps1 -Target remote-public-ci-edge
```

To check the same target with Node.js, run the following command.

```powershell
node scripts/skygrid-removal-tool.mjs --target=remote-public-ci-edge --dry-run
```

A dry run is sufficient for the default assertions. Inspect the receipt for failed checks. Any custom map with modifications requires explicit approval to apply changes.

## Receipts

Every default run writes a JSON receipt under `artifacts/removal/`. Use `-NoReceipt` or `--no-receipt` only for disposable local checks.

## Boundary

The tool only inspects or changes repository files. Provider projects, GitHub integrations, secrets, DNS and payments stay outside its scope.
