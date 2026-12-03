<#
.SYNOPSIS
Runs the diagnostic against this Windows host and checks its report locally.
.EXAMPLE
./Test-WindowsHost.ps1 -Expect NoWlan
Checks the incomplete-collection path on a Windows runner with no active Wi-Fi.
.EXAMPLE
./Test-WindowsHost.ps1 -Expect Connected -DurationSeconds 30 -IntervalSeconds 5
Checks an authorized Windows test device with active Wi-Fi and readable
Windows network data. The diagnostic currently parses English netsh field names.
Only a pass/fail result is intended for sharing. Raw observations are deleted
from the user's temporary directory after verification.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Connected', 'NoWlan')][string]$Expect,
    [ValidateRange(1, 3600)][int]$DurationSeconds = 3,
    [ValidateRange(1, 3600)][int]$IntervalSeconds = 1,
    [string]$DiagnosticPath = (Join-Path $PSScriptRoot '../../scripts/skygrid-firewall-freq-leak-test.ps1')
)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'The native Windows smoke test requires Windows.' }
$diagnostic = (Resolve-Path -LiteralPath $DiagnosticPath).ProviderPath
& (Join-Path $PSScriptRoot 'Test-ReadOnly.ps1') -DiagnosticPath $diagnostic

# Use an OS network API to establish the test precondition independently of netsh parsing.
$activeWifi = @([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
    Where-Object { $_.NetworkInterfaceType -eq 'Wireless80211' -and $_.OperationalStatus -eq 'Up' })
$connected = $Expect -eq 'Connected'
if (($activeWifi.Count -gt 0) -ne $connected) {
    throw 'This host does not meet the selected Wi-Fi precondition.'
}
$expectedStatus = if ($connected) { 'COLLECTED' } else { 'INCOMPLETE' }
$expectedExit = if ($connected) { 0 } else { 2 }
$engineName = if ($PSVersionTable.PSEdition -eq 'Desktop') { 'powershell.exe' } else { 'pwsh.exe' }
$engine = Join-Path $PSHOME $engineName
$temp = Join-Path ([IO.Path]::GetTempPath()) ('skygrid-host-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $temp
try {
    $started = [DateTimeOffset]::UtcNow
    $exitCode = & {
        # Native stderr may include host identifiers. Only return the child's exit code.
        $ErrorActionPreference = 'Continue'
        $PSNativeCommandUseErrorActionPreference = $false
        & $engine -NoLogo -NoProfile -NonInteractive -File $diagnostic -OutputRoot $temp `
            -DurationSeconds $DurationSeconds -IntervalSeconds $IntervalSeconds *> $null
        $LASTEXITCODE
    }
    $finished = [DateTimeOffset]::UtcNow
    if ($exitCode -ne $expectedExit) {
        throw "Expected diagnostic exit $expectedExit for $Expect, received $exitCode."
    }
    $reports = @(Get-ChildItem -LiteralPath $temp -Directory -Filter 'firewall-freq-leak-test-*')
    if ($reports.Count -ne 1) { throw 'Expected one diagnostic report directory.' }
    $report = $reports[0].FullName
    & (Join-Path $PSScriptRoot 'Assert-ReportManifest.ps1') -ReportDirectory $report
    $summary = Get-Content -LiteralPath (Join-Path $report 'skygrid-firewall-freq-leak-summary.md') -Raw
    if ($summary -notmatch "(?m)^Collection status: $expectedStatus\r?$" -or
        $summary -notmatch '(?m)^Firewall log status: NOT_REQUESTED\r?$' -or
        $summary -notmatch '(?m)^New DROP rows observed: 0\r?$') {
        throw 'The report status or default firewall-log result was unexpected.'
    }
    if ($summary -notmatch '(?m)^Valid Wi-Fi sample intervals: (\d+)\r?$') {
        throw 'The report did not provide a valid Wi-Fi interval count.'
    }
    if (([int]$Matches[1] -gt 0) -ne $connected) {
        throw 'The Wi-Fi interval count did not match the independently checked interface state.'
    }

    # A generic INCOMPLETE on a broken Windows installation must not pass the VM smoke.
    $samples = @(Import-Csv -LiteralPath (Join-Path $report 'network-samples.csv'))
    $tcp = $samples | Where-Object {
        $_.type -eq 'tcp' -and $_.localAddress -and $_.localPort -match '^\d+$' -and $_.state
    } | Select-Object -First 1
    $sampleTime = [DateTimeOffset]::MinValue
    if (!$tcp -or ![DateTimeOffset]::TryParse($tcp.timestamp, [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::None, [ref]$sampleTime) -or
        $sampleTime -lt $started -or $sampleTime -gt $finished) {
        throw 'Expected a Windows TCP observation timestamped within the collection window.'
    }
    $wifi = $samples | Where-Object {
        $_.ssid -and $_.channel -match '^\d+$' -and $_.signal -match '^\d+$'
    } | Select-Object -First 1
    if ([bool]$wifi -ne $connected) { throw 'Wi-Fi sample records disagreed with the selected host state.' }
    foreach ($name in @('tcp-listeners-before.csv', 'tcp-listeners-after.csv', 'firewall-rules-all.csv')) {
        if (!(Import-Csv -LiteralPath (Join-Path $report $name) | Select-Object -First 1)) {
            throw "Expected at least one Windows observation in $name."
        }
    }
} finally {
    Remove-Item -LiteralPath $temp -Recurse -Force
}
Write-Output "PASS Windows host ($Expect): $expectedStatus, exit $expectedExit, TCP sample and report hashes verified."
exit 0
