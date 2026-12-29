# Compatibility entry point. No firewall changes, identifier exports or automatic sharing.
param(
  [ValidateRange(0,86400)][int]$DurationSeconds = 180,
  [ValidateRange(1,3600)][int]$IntervalSeconds = 10,
  [string]$ExpectedSsid,
  [ValidateRange(1,233)][int]$ExpectedChannel,
  [ValidateRange(1,100)][int]$MinimumSignalPercent = 70
)
$ErrorActionPreference = 'Stop'
$entry = Join-Path $PSScriptRoot '..\network-integrity\cli.mjs'
$arguments = @($entry, '--windows', '--open', '--duration', $DurationSeconds,
  '--interval', $IntervalSeconds, '--threshold', $MinimumSignalPercent)
if ($PSBoundParameters.ContainsKey('ExpectedChannel')) {
  $arguments += @('--channel', $ExpectedChannel)
}
$prior = $env:SKYGRID_EXPECTED_SSID
try {
  if ($PSBoundParameters.ContainsKey('ExpectedSsid')) { $env:SKYGRID_EXPECTED_SSID = $ExpectedSsid }
  & node.exe @arguments
  if ($LASTEXITCODE -ne 0) { throw 'Network integrity session failed.' }
} finally {
  $env:SKYGRID_EXPECTED_SSID = $prior
}
