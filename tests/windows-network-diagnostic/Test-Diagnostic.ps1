# Run with Windows PowerShell 5.1 or PowerShell 7. Each case starts in a fresh process.
[CmdletBinding()]
param(
    [string]$DiagnosticPath = (Join-Path $PSScriptRoot '../../scripts/skygrid-firewall-freq-leak-test.ps1')
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$DiagnosticPath = (Resolve-Path -LiteralPath $DiagnosticPath).Path
$fixture = Join-Path $PSScriptRoot 'Invoke-Fixture.ps1'
$engineName = if ($PSVersionTable.PSEdition -eq 'Desktop') { 'powershell.exe' }
              elseif ($env:OS -eq 'Windows_NT') { 'pwsh.exe' }
              else { 'pwsh' }
$engine = Join-Path $PSHOME $engineName

function Assert-Equal($Actual, $Expected, [string]$Label) {
    if ([string]$Actual -cne [string]$Expected) {
        throw "$Label expected '$Expected', got '$Actual'."
    }
}

function Assert-SummaryValue($Lines, [string]$Field, $Expected) {
    $prefix = "$Field" + ': '
    $values = @($Lines | Where-Object { $_.StartsWith($prefix, [StringComparison]::Ordinal) })
    Assert-Equal $values.Count 1 "Summary occurrences of '$Field'"
    Assert-Equal $values[0] ($prefix + $Expected) $Field
}

function Test-Samples([string]$Path, [bool]$Connected) {
    $rows = @(Import-Csv -LiteralPath $Path)
    Assert-Equal $rows.Count 2 'Sample rows in the single fixture interval'
    $columns = 'timestamp,type,localAddress,localPort,remoteAddress,remotePort,state,owningProcess,ssid,bssid,channel,signal,radio'
    Assert-Equal ($rows[0].PSObject.Properties.Name -join ',') $columns 'Sample CSV header'
    Assert-Equal (($rows.type | Sort-Object) -join ',') 'tcp,udp' 'Sample protocols'

    foreach ($row in $rows) {
        Assert-Equal $row.localAddress '127.0.0.1' 'Loopback address'
        if ($row.type -ceq 'tcp') {
            Assert-Equal $row.localPort 8080 'TCP listener port'
            Assert-Equal $row.remoteAddress '0.0.0.0' 'TCP remote address'
            Assert-Equal $row.remotePort 0 'TCP remote port'
            Assert-Equal $row.state 'Listen' 'TCP state'
            Assert-Equal $row.owningProcess 4242 'TCP process'
        } else {
            Assert-Equal $row.localPort 5353 'UDP local port'
            Assert-Equal $row.remoteAddress '' 'UDP remote address'
            Assert-Equal $row.remotePort '' 'UDP remote port'
            Assert-Equal $row.state 'endpoint' 'UDP state'
            Assert-Equal $row.owningProcess 4243 'UDP process'
        }
        if ($Connected) {
            # The embedded comma and quotes must survive Export-Csv and Import-Csv.
            Assert-Equal $row.ssid 'Kit,"Lab"' 'SSID round-trip'
            Assert-Equal $row.bssid '02:00:00:00:00:01' 'BSSID'
            Assert-Equal $row.channel 1 'Channel'
            Assert-Equal $row.signal 85 'Signal'
            Assert-Equal $row.radio '802.11ax' 'Radio'
        } else {
            foreach ($field in 'ssid', 'bssid', 'channel', 'signal', 'radio') {
                Assert-Equal $row.$field '' "Unavailable Wi-Fi value '$field'"
            }
        }
    }
}

# Check read-only operations before any fixture runs.
& (Join-Path $PSScriptRoot 'Test-ReadOnly.ps1') -DiagnosticPath $DiagnosticPath

$cases = @(
    @{ Name = 'Connected';       Exit = 0; Log = 'NOT_REQUESTED';          Drops = 0; Valid = 1 }
    @{ Name = 'Historical';      Exit = 0; Log = 'READ_NEW_ENTRIES';       Drops = 0; Valid = 1 }
    @{ Name = 'Appended';        Exit = 0; Log = 'READ_NEW_ENTRIES';       Drops = 1; Valid = 1 }
    @{ Name = 'Rotated';         Exit = 2; Log = 'UNAVAILABLE_OR_ROTATED'; Drops = 0; Valid = 1 }
    @{ Name = 'MissingLog';      Exit = 2; Log = 'UNAVAILABLE';            Drops = 0; Valid = 1 }
    @{ Name = 'Disconnected';    Exit = 2; Log = 'NOT_REQUESTED';          Drops = 0; Valid = 0 }
    @{ Name = 'NetshFailure';    Exit = 2; Log = 'NOT_REQUESTED';          Drops = 0; Valid = 0 }
    @{ Name = 'InvalidDuration'; Exit = 1 }
)
# With a matching SSID and loopback-only endpoints, findings.csv would be spurious.
$expectedFiles = @(
    'bluetooth-devices.csv', 'dns-client-server-addresses.csv', 'firewall-rules-all.csv',
    'hash-manifest-sha256.csv', 'network-samples.csv', 'skygrid-firewall-freq-leak-summary.md',
    'skygrid-lora-backhaul-firewall.csv', 'skygrid-unified-port-firewall.csv',
    'tcp-listeners-after.csv', 'tcp-listeners-before.csv', 'udp-endpoints-after.csv',
    'udp-endpoints-before.csv', 'wifi-direct-adapters.csv', 'wlan-interface-after.txt',
    'wlan-interface-before.txt'
)
$root = Join-Path ([IO.Path]::GetTempPath()) ('SKYGRID test ' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $root
$failures = @()
try {
    foreach ($case in $cases) {
        try {
            $scenarioRoot = Join-Path $root $case.Name
            $null = New-Item -ItemType Directory -Path $scenarioRoot
            & $engine -NoLogo -NoProfile -NonInteractive -File $fixture -DiagnosticPath $DiagnosticPath -OutputRoot $scenarioRoot -Scenario $case.Name | Out-Null
            Assert-Equal $LASTEXITCODE $case.Exit 'Child process exit'
            $entries = @(Get-ChildItem -LiteralPath $scenarioRoot -Force)
            if ($case.Name -eq 'InvalidDuration') {
                Assert-Equal $entries.Count 0 'Outputs after parameter rejection'
            } else {
                Assert-Equal $entries.Count 1 'Run directories'
                if (-not $entries[0].PSIsContainer) { throw 'Expected a report directory.' }
                $report = $entries[0].FullName
                $files = @(Get-ChildItem -LiteralPath $report -Force)
                Assert-Equal (($files.Name | Sort-Object) -join '|') (($expectedFiles | Sort-Object) -join '|') 'Report file set'

                $summary = @(Get-Content -LiteralPath (Join-Path $report 'skygrid-firewall-freq-leak-summary.md'))
                $status = if ($case.Exit -eq 0) { 'COLLECTED' } else { 'INCOMPLETE' }
                Assert-SummaryValue $summary 'Collection status' $status
                Assert-SummaryValue $summary 'Valid Wi-Fi sample intervals' $case.Valid
                Assert-SummaryValue $summary 'Firewall log status' $case.Log
                Assert-SummaryValue $summary 'New DROP rows observed' $case.Drops
                Test-Samples (Join-Path $report 'network-samples.csv') ([bool]$case.Valid)
                & (Join-Path $PSScriptRoot 'Assert-ReportManifest.ps1') -ReportDirectory $report
            }
            Write-Output "PASS $($case.Name)"
        } catch {
            $failures += "$($case.Name): $($_.Exception.Message)"
            Write-Output "FAIL $($failures[-1])"
        }
    }
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
if ($failures.Count) { throw "$($failures.Count) of $($cases.Count) diagnostic fixture cases failed." }
Write-Output "Passed all $($cases.Count) diagnostic fixture cases."
# The final negative test has a nonzero child exit; give CI the suite result.
exit 0
