#requires -Version 5.1
[CmdletBinding()]
param([switch]$Drill)
$ErrorActionPreference = 'Stop'
$nodePath = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$version = & $nodePath --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v24\.') { throw 'Use Node.js 24.x.' }
if ($Drill) {
    $out = Join-Path $HOME ('.skygrid/drills/' + [guid]::NewGuid().ToString())
    & $nodePath (Join-Path $PSScriptRoot 'drill.mjs') --out $out
    if ($LASTEXITCODE -eq 0) { Write-Host "Saved local drill evidence in $out" }
} else {
    & $nodePath (Join-Path $PSScriptRoot '../server.mjs')
}
exit $LASTEXITCODE
