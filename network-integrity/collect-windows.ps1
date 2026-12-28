# Windows PowerShell 5.1. Read only. Never emit names, addresses, process IDs or raw errors.
function Get-IntegritySample($config, [string[]]$lines) {
    $ErrorActionPreference = 'Stop'
    $sample = [ordered]@{}

    # Use the current interface only. Ambiguous, localized or missing values stay unknown.
    try {
        if ($lines.Count -gt 0) {
            $ssids = @($lines -match '^\s*SSID\s*:')
            $signals = @($lines -match '^\s*Signal\s*:')
            $channels = @($lines -match '^\s*Channel\s*:')
            if ($ssids.Count -eq 1 -and $ssids[0] -cmatch '^\s*SSID\s*: (\S(?:.*\S)?)$') {
                $name = $Matches[1]
                if ($null -ne $config.expectedSsid -and $name -cmatch '^[ -~]+$' -and $config.expectedSsid -cmatch '^[ -~]+$') {
                    $sample.ssidMatch = [string]::Equals($name, $config.expectedSsid, [StringComparison]::Ordinal)
                }
                if ($signals.Count -eq 1 -and $signals[0] -match '^\s*Signal\s*:\s*(\d{1,3})%\s*$') {
                    $sample.signalPct = [int]$Matches[1]
                }
                if ($channels.Count -eq 1 -and $channels[0] -match '^\s*Channel\s*:\s*(\d{1,3})\s*$') {
                    $sample.channel = [int]$Matches[1]
                }
            }
        }
    } catch {}

    # Counts include wildcard binds and exclude all loopback addresses, including IPv4-mapped IPv6.
    function Test-WatchedEndpoint($endpoint) {
        if ($config.watchPorts -notcontains [int]$endpoint.LocalPort) { return $false }
        $ip = [ipaddress]::Parse($endpoint.LocalAddress)
        if ($ip.IsIPv4MappedToIPv6) { $ip = $ip.MapToIPv4() }
        return (-not [ipaddress]::IsLoopback($ip))
    }
    try {
        $sample.tcpListeners = @(Get-NetTCPConnection | Where-Object {
            $_.State -eq 'Listen' -and (Test-WatchedEndpoint $_)
        }).Count
    } catch {}
    try {
        $sample.udpEndpoints = @(Get-NetUDPEndpoint | Where-Object { Test-WatchedEndpoint $_ }).Count
    } catch {}
    try {
        # Present PnP inventory only. This does not determine active Bluetooth connections.
        $present = @(Get-PnpDevice -PresentOnly)
        $sample.bluetoothDevices = @($present | Where-Object { $_.Class -eq 'Bluetooth' }).Count
        $sample.wifiDirectAdapters = @($present | Where-Object {
            $_.FriendlyName -like 'Microsoft Wi-Fi Direct Virtual Adapter*'
        }).Count
    } catch {}
    try {
        $sample.dnsServers = @(Get-DnsClientServerAddress | ForEach-Object {
            $_.ServerAddresses
        } | Where-Object { $_ } | Sort-Object -Unique).Count
    } catch {}
    try {
        $profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
        if ((($profiles.Name | Sort-Object) -join ',') -eq 'Domain,Private,Public') {
            $enabled = @($profiles | Where-Object { [string]$_.Enabled -eq 'True' }).Count
            if ($enabled -eq 3) { $sample.firewallEnabled = $true }
            elseif ($profiles | Where-Object { [string]$_.Enabled -eq 'False' }) { $sample.firewallEnabled = $false }
            # Only enable the reader for the default local path with complete profile coverage.
            $sample.readDefaultLog = ($enabled -eq 3 -and @($profiles | Where-Object {
                [string]$_.LogBlocked -eq 'True' -and
                [Environment]::ExpandEnvironmentVariables($_.LogFileName) -eq "$env:SystemRoot\System32\LogFiles\Firewall\pfirewall.log"
            }).Count -eq 3)
        }
    } catch {}
    return $sample
}

# Dot sourcing only defines the function for isolated tests.
if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $WarningPreference = 'SilentlyContinue'
    $config = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())) | ConvertFrom-Json
    $wlan = @()
    try {
        $result = @(& "$env:SystemRoot\System32\netsh.exe" wlan show interfaces 2>$null)
        if ($LASTEXITCODE -eq 0) { $wlan = $result }
    } catch {}
    $sample = Get-IntegritySample $config $wlan
    [Console]::Out.WriteLine(($sample | ConvertTo-Json -Compress))
}
