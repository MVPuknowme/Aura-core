#requires -Version 5.1
[CmdletBinding(DefaultParameterSetName = 'WiFi', PositionalBinding = $false)]
param(
    [Parameter(ParameterSetName = 'WiFi', Position = 0)]
    [Parameter(ParameterSetName = 'Link')]
    [ValidateNotNullOrEmpty()]
    [string]$InterfaceAlias,

    [Parameter(ParameterSetName = 'Link', Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [ValidateCount(1, 8)]
    [string[]]$MeshLink,

    [Parameter(ParameterSetName = 'Generate', Mandatory = $true)]
    [switch]$NewMeshKey,

    [Parameter(ParameterSetName = 'Generate')]
    [Parameter(ParameterSetName = 'Link')]
    [ValidateNotNullOrEmpty()]
    [string]$MeshKeyFile = (Join-Path $HOME '.skygrid\mesh.key')
)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') {
    throw 'This launcher requires Windows. See docs/wifi-3000.md for the manual Node command.'
}

$nodePath = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$version = & $nodePath --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v([0-9]+)\.' -or [int]$Matches[1] -lt 24) {
    throw 'Use Node.js 24 or newer for Aura-Core.'
}
$entry = Join-Path $PSScriptRoot 'skygrid-wifi.mjs'

if ($PSCmdlet.ParameterSetName -ne 'WiFi') {
    # Resolve relative names in PowerShell's current location, including new files.
    if ([string]::IsNullOrWhiteSpace($MeshKeyFile) -or $MeshKeyFile -match '^[\\/]{2}|["\x00-\x1f]') {
        throw 'Choose a local mesh key file.'
    }
    $provider = $null
    $drive = $null
    $keyPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath(
        $MeshKeyFile, [ref]$provider, [ref]$drive
    )
    if ($provider.Name -ne 'FileSystem' -or $keyPath -notmatch '^[A-Za-z]:[\\/]') {
        throw 'Choose a local filesystem path for the mesh key.'
    }
    $volume = [System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($keyPath))
    if ($volume.DriveType -ne [System.IO.DriveType]::Fixed -or $drive.DisplayRoot) {
        throw 'Keep the mesh key on a private local disk.'
    }
}

if ($PSCmdlet.ParameterSetName -eq 'Generate') {
    if (-not $NewMeshKey) { throw 'Key creation requires -NewMeshKey.' }
    $nodeArgs = @($entry, '--new-mesh-key', $keyPath)
    & $nodePath @nodeArgs
    exit $LASTEXITCODE
}

# IF_TYPE_IEEE80211 is 71. Avoid guessing by a localized adapter name.
$adapters = @(Get-NetAdapter -Physical | Where-Object {
    $_.InterfaceType -eq 71 -and $_.Status -eq 'Up' -and
    (-not $InterfaceAlias -or $_.Name -eq $InterfaceAlias)
})
$profiles = @(Get-NetConnectionProfile)
$addresses = @(Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred)
$candidates = @(foreach ($adapter in $adapters) {
    $connected = @($profiles | Where-Object { $_.InterfaceIndex -eq $adapter.InterfaceIndex })
    if ($connected.Count -ne 1 -or $connected[0].NetworkCategory -ne 'Private') {
        continue
    }

    foreach ($address in $addresses) {
        if ($address.InterfaceIndex -ne $adapter.InterfaceIndex -or $address.SkipAsSource) {
            continue
        }
        $bytes = ([System.Net.IPAddress]$address.IPAddress).GetAddressBytes()
        if ($bytes[0] -eq 10 -or
            ($bytes[0] -eq 172 -and $bytes[1] -ge 16 -and $bytes[1] -le 31) -or
            ($bytes[0] -eq 192 -and $bytes[1] -eq 168)) {
            $address.IPAddress
        }
    }
})

if ($candidates.Count -eq 0) {
    throw 'No connected physical Wi-Fi adapter with a Private profile and a usable private IPv4 address was found.'
}
if ($candidates.Count -ne 1) {
    throw 'Multiple Wi-Fi addresses matched. Specify -InterfaceAlias for one adapter with a single eligible address.'
}

$nodeArgs = @($entry, $candidates[0])
if ($PSCmdlet.ParameterSetName -eq 'Link') {
    $nodeArgs += @('--mesh-key-file', $keyPath)
    $seen = @{}
    foreach ($peer in $MeshLink) {
        $ip = $null
        if (-not [System.Net.IPAddress]::TryParse($peer, [ref]$ip) -or
            $ip.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or
            $ip.ToString() -cne $peer -or
            $peer -notmatch '^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)') {
            throw 'Each -MeshLink entry must be a private IPv4 address in dotted decimal form.'
        }
        if ($peer -eq $candidates[0] -or $seen.ContainsKey($peer)) {
            throw 'Each mesh peer must be unique and different from the selected Wi-Fi address.'
        }
        $seen[$peer] = $true
        $nodeArgs += @('--mesh-link', $peer)
    }
}
& $nodePath @nodeArgs
exit $LASTEXITCODE
