[CmdletBinding()]
param([Parameter(Mandatory)][string]$ReportDirectory)

$ErrorActionPreference = 'Stop'
$manifestName = 'hash-manifest-sha256.csv'
$members = @{}
foreach ($item in Get-ChildItem -LiteralPath $ReportDirectory -Force) {
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Report contains an unexpected directory or link.'
    }
    $members.Add($item.Name, $item)
}
if (!$members.ContainsKey($manifestName)) {
    throw 'Report is missing its SHA-256 manifest.'
}
$rows = @(Import-Csv -LiteralPath $members[$manifestName].FullName)
$members.Remove($manifestName)
if ($rows.Count -eq 0 -or $rows.Count -ne $members.Count) {
    throw 'Manifest coverage differs from the report file count.'
}
foreach ($row in $rows) {
    # Resolve only by a directory entry observed above, never by a path from the CSV.
    if (!$row.file -or !$members.ContainsKey($row.file)) {
        throw 'Manifest contains an unknown, duplicate, or self entry.'
    }
    $member = $members[$row.file]
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $member.FullName).Hash
    if ($row.sha256 -notmatch '^[0-9a-fA-F]{64}$' -or $hash -ne $row.sha256) {
        throw 'Report SHA-256 digest differs from its manifest.'
    }
    if ($member.Length.ToString([Globalization.CultureInfo]::InvariantCulture) -cne $row.size_bytes) {
        throw 'Report byte count differs from its manifest.'
    }
    $members.Remove($row.file)
}
