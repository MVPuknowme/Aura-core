# Assemble the read-only client without copying the repository, credentials or session output.
param([string]$DestinationPath = (Join-Path $PWD 'SKYGRID-Network-Integrity-Monitor.zip'))
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$files = @(
  'bridge/skygrid-emergency-onramp.pnpk',
  'lib/network-integrity.mjs',
  'scripts/skygrid-firewall-freq-leak-test.ps1',
  'network-integrity/README.md',
  'network-integrity/Start-SKYGRID.cmd',
  'network-integrity/cli.mjs',
  'network-integrity/collect-windows.ps1',
  'network-integrity/collector.mjs',
  'network-integrity/dashboard-server.mjs',
  'network-integrity/dashboard.html',
  'network-integrity/monitor.mjs',
  'network-integrity/proof.mjs',
  'network-integrity/reporting.mjs'
)
if (Test-Path -LiteralPath $DestinationPath) { throw 'Choose a new archive path.' }
$stage = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
try {
  foreach ($file in $files) {
    $target = Join-Path $stage $file
    New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
    Copy-Item -LiteralPath (Join-Path $root $file) -Destination $target
  }
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $DestinationPath
  Get-FileHash -Algorithm SHA256 -LiteralPath $DestinationPath
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -Recurse -Force -LiteralPath $stage }
}
