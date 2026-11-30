# Run in a fresh PowerShell process. The diagnostic uses exit 2 for partial data.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$DiagnosticPath,
    [Parameter(Mandatory)][string]$OutputRoot,
    [Parameter(Mandatory)]
    [ValidateSet('Connected', 'Historical', 'Appended', 'Rotated', 'MissingLog',
                 'Disconnected', 'NetshFailure', 'InvalidDuration')]
    [string]$Scenario
)

$ErrorActionPreference = 'Stop'
# Shared across the diagnostic's nested script scopes, isolated to this process.
$global:SkygridFixture = @{
    Scenario = $Scenario
    Ssid = 'Kit,"Lab"'
    Now = [datetime]::new(2026, 1, 1, 12, 0, 0, [DateTimeKind]::Utc)
    ClockReads = 0
    LogReads = 0
    Violation = $null
}
$global:LASTEXITCODE = 0

function Stop-FixtureCall([string]$Message) {
    $global:SkygridFixture.Violation = $Message
    throw $Message
}

function Get-Date {
    param([string]$Format)
    if (++$global:SkygridFixture.ClockReads -gt 100) {
        Stop-FixtureCall 'Fixture clock exceeded 100 reads. Check that the sampling loop advances.'
    }
    if ($Format) {
        return $global:SkygridFixture.Now.ToString($Format, [cultureinfo]::InvariantCulture)
    }
    return $global:SkygridFixture.Now
}

function Start-Sleep {
    param([int]$Seconds)
    if ($Seconds -ne 1) { Stop-FixtureCall 'Expected a one-second sample interval.' }
    $global:SkygridFixture.Now = $global:SkygridFixture.Now.AddSeconds($Seconds)
}

function netsh {
    if (($args -join ' ') -ne 'wlan show interfaces') {
        Stop-FixtureCall 'Unexpected netsh command.'
    }
    $global:LASTEXITCODE = 0
    switch ($global:SkygridFixture.Scenario) {
        'Disconnected' { return '    State                  : disconnected' }
        'NetshFailure' {
            $global:LASTEXITCODE = 1
            return 'The Wireless AutoConfig Service is unavailable.'
        }
    }
    '    State                  : connected'
    "    SSID                   : $($global:SkygridFixture.Ssid)"
    '    BSSID                  : 02:00:00:00:00:01'
    '    Channel                : 1'
    '    Signal                 : 85%'
    '    Radio type             : 802.11ax'
}

function Get-NetFirewallRule {
    [CmdletBinding()] param([string]$Group)
    [pscustomobject]@{ DisplayName = 'Fixture rule'; Enabled = 'True'; Profile = 'Private'
        Direction = 'Inbound'; Action = 'Block'; Group = $Group }
}

function Get-NetTCPConnection {
    [CmdletBinding()] param([string]$State)
    [pscustomobject]@{ LocalAddress = '127.0.0.1'; LocalPort = 8080
        RemoteAddress = '0.0.0.0'; RemotePort = 0; State = 'Listen'; OwningProcess = 4242 }
}

function Get-NetUDPEndpoint {
    [CmdletBinding()] param()
    [pscustomobject]@{ LocalAddress = '127.0.0.1'; LocalPort = 5353; OwningProcess = 4243 }
}

function Get-PnpDevice {
    [CmdletBinding()] param([string]$Class, [string]$FriendlyName)
    if ($Class -eq 'Bluetooth') {
        return [pscustomobject]@{ Status = 'OK'; FriendlyName = 'Fixture Bluetooth'; InstanceId = 'TEST-BT' }
    }
    if ($FriendlyName -eq 'Microsoft Wi-Fi Direct Virtual Adapter*') {
        return [pscustomobject]@{ Status = 'OK'; FriendlyName = 'Fixture Wi-Fi Direct'; InstanceId = 'TEST-WFD' }
    }
    Stop-FixtureCall 'Unexpected PnP device query.'
}

function Get-DnsClientServerAddress {
    [CmdletBinding()] param()
    [pscustomobject]@{ InterfaceAlias = 'Fixture'; AddressFamily = 'IPv4'; ServerAddresses = '192.0.2.53' }
}

# All log content is in memory. Record forbidden reads even if the diagnostic catches the error.
function Get-Content {
    [CmdletBinding()] param([Alias('Path')][string]$LiteralPath)
    if ($LiteralPath -ne 'C:\Windows\System32\LogFiles\Firewall\pfirewall.log') {
        Stop-FixtureCall 'Unexpected file read.'
    }
    $global:SkygridFixture.LogReads++
    $case = $global:SkygridFixture.Scenario
    if ($case -notin @('Historical', 'Appended', 'Rotated', 'MissingLog')) {
        Stop-FixtureCall 'Firewall log accessed without opt-in.'
    }
    if ($case -eq 'MissingLog') { throw [IO.FileNotFoundException]::new('Fixture log is missing.') }
    '#Fields: date time action protocol src-ip dst-ip src-port dst-port'
    if ($case -eq 'Rotated' -and $global:SkygridFixture.LogReads -eq 2) {
        # Replace a row without changing the line count.
        '2026-01-01 12:00:01 DROP TCP 192.0.2.2 198.51.100.2 4001 443'
        return
    }
    '2026-01-01 11:59:00 DROP TCP 192.0.2.1 198.51.100.1 4000 443'
    if ($case -eq 'Appended' -and $global:SkygridFixture.LogReads -eq 2) {
        '# DROP is mentioned in this comment'
        '2026-01-01 12:00:01 ALLOW TCP 192.0.2.2 198.51.100.2 4001 443'
        '2026-01-01 12:00:01 DROP UDP 192.0.2.3 198.51.100.3 4002 53'
    }
}

$parameters = @{
    DurationSeconds = 1
    IntervalSeconds = 1
    ExpectedSsid = $global:SkygridFixture.Ssid
    OutputRoot = $OutputRoot
}
$expectedLogReads = 0
if ($Scenario -in @('Historical', 'Appended', 'Rotated', 'MissingLog')) {
    $parameters.IncludeFirewallDrops = $true
    $expectedLogReads = if ($Scenario -eq 'MissingLog') { 1 } else { 2 }
}
if ($Scenario -eq 'InvalidDuration') { $parameters.DurationSeconds = 0 }

try {
    & $DiagnosticPath @parameters
    $result = $LASTEXITCODE
} catch [System.Management.Automation.ParameterBindingException] {
    if ($Scenario -eq 'InvalidDuration' -and $_.Exception.ParameterName -eq 'DurationSeconds' -and
        $_.FullyQualifiedErrorId -like 'ParameterArgumentValidationError*') {
        exit 1
    }
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 99
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 99
}
if ($global:SkygridFixture.Violation) {
    [Console]::Error.WriteLine($global:SkygridFixture.Violation)
    exit 99
}
if ($global:SkygridFixture.LogReads -ne $expectedLogReads) {
    [Console]::Error.WriteLine("Expected $expectedLogReads firewall log reads, saw $($global:SkygridFixture.LogReads).")
    exit 99
}
exit $result
