[CmdletBinding()]
param([Parameter(Mandatory)][string]$DiagnosticPath)

$ErrorActionPreference = 'Stop'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    (Get-Item -LiteralPath $DiagnosticPath).FullName, [ref]$tokens, [ref]$parseErrors
)
if ($parseErrors.Count) { throw "Diagnostic does not parse: $($parseErrors[0].Message)" }

$outputParameter = @($ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'OutputRoot' })
if ($outputParameter.Count -ne 1 -or
    $outputParameter[0].DefaultValue.Extent.Text -notmatch '^\(Join-Path\s+\(\[System\.IO\.Path\]::GetTempPath\(\)\)\s+["'']skygrid-network["'']\)$') {
    throw 'OutputRoot must default to the reviewed temporary report directory.'
}

# This is a regression check for the reviewed collector. Keep new host commands
# explicit so that CI cannot silently fall through from a fixture to the machine.
$commands = @(
    'Add-Finding', 'Get-WlanText', 'Parse-WlanInterface', 'netsh',
    'Get-NetFirewallRule', 'Get-NetTCPConnection', 'Get-NetUDPEndpoint',
    'Get-PnpDevice', 'Get-DnsClientServerAddress', 'Get-Content',
    'Join-Path', 'Get-Date', 'New-Item', 'Select-Object', 'Where-Object',
    'ForEach-Object', 'Sort-Object', 'Out-Null', 'Out-String', 'Import-Csv',
    'Export-Csv', 'Set-Content', 'Get-ChildItem', 'Get-FileHash', 'Test-Path',
    'Format-Table', 'Start-Sleep', 'Write-Host', 'Write-Output'
)
$reportLeaf = '["''][a-z0-9_-]+\.(?:md|csv|txt)["'']'
$reportJoin = "Join-Path\s+" + '\$OutDir\s+' + $reportLeaf
$reportTarget = '^(?:\$(?:Summary|SamplesCsv|FindingsCsv|HashManifest)|\(\s*' + $reportJoin + '\s*\))$'
$assignments = @{
    OutputRoot = '(?!)' # Supplied by the caller or the parameter default.
    Root = '^\$OutputRoot$'
    OutDir = '^' + [regex]::Escape('Join-Path $Root ("firewall-freq-leak-test-{0}-{1}" -f $Stamp, [guid]::NewGuid().ToString("N").Substring(0,8))') + '$'
    Summary = "^$reportJoin$"
    SamplesCsv = "^$reportJoin$"
    FindingsCsv = "^$reportJoin$"
    HashManifest = "^$reportJoin$"
}

foreach ($node in $ast.FindAll({ $true }, $true)) {
    $line = $node.Extent.StartLineNumber
    if ($node -is [System.Management.Automation.Language.FileRedirectionAst]) {
        throw "Line $line uses file redirection outside the report writers."
    }
    if ($node -is [System.Management.Automation.Language.InvokeMemberExpressionAst]) {
        if ($node.Member.Value -notin @('GetTempPath','NewGuid','ToString','Substring','Trim','ToUniversalTime','AddSeconds','Equals')) {
            throw "Line $line invokes an unreviewed method."
        }
    }
    if ($node -is [System.Management.Automation.Language.StringConstantExpressionAst] -and $node.Value -match '^E:[\\/]') {
        throw "Line $line requires a fixed E: drive."
    }
    if ($node -is [System.Management.Automation.Language.AssignmentStatementAst] -and
        $node.Left -is [System.Management.Automation.Language.VariableExpressionAst]) {
        $variable = $node.Left.VariablePath.UserPath -replace '^(?:global|script|local|private):', ''
        if ($assignments.ContainsKey($variable) -and
            ($node.Operator -ne 'Equals' -or $node.Right.Extent.Text -notmatch $assignments[$variable])) {
            throw "Line $line changes the reviewed output path for $variable."
        }
    }
    if ($node -isnot [System.Management.Automation.Language.CommandAst]) { continue }
    $name = $node.GetCommandName()
    if ($name -notin $commands) { throw "Line $line invokes an unreviewed command '$name'." }
    $argumentText = @($node.CommandElements | Select-Object -Skip 1 | ForEach-Object { $_.Extent.Text })
    if ($name -eq 'netsh' -and ($argumentText -join ' ') -ne 'wlan show interfaces') {
        throw "Line $line changes the allowed netsh query."
    }
    if ($name -eq 'New-Item' -and ($argumentText -join ' ') -ne '-ItemType Directory -Force $OutDir -ErrorAction Stop') {
        throw "Line $line creates an item outside the reviewed output-directory operation."
    }
    if ($name -notin @('Export-Csv', 'Set-Content')) { continue }

    # Both writers receive data from the pipeline. After removing the reviewed
    # formatting options there must be exactly one argument, the report path.
    $targets = @(for ($i = 0; $i -lt $argumentText.Count; $i++) {
        $argText = $argumentText[$i]
        if ($argText -in @('-Path','-LiteralPath','-Append','-NoTypeInformation')) { continue }
        if ($argText -eq '-Encoding' -and $argumentText[$i+1] -eq 'utf8') { $i++; continue }
        if ($argText -eq '-ErrorAction' -and $argumentText[$i+1] -eq 'Stop') { $i++; continue }
        $argText
    })
    if ($targets.Count -ne 1 -or $targets[0] -notmatch $reportTarget) {
        throw "Line $line invokes $name with an unreviewed destination or argument."
    }
}
Write-Host 'PASS: read-only command and report-path checks'
