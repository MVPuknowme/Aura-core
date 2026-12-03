# Windows network diagnostic test kit

Run these commands from the Aura-core repository root using Windows PowerShell 5.1 or PowerShell 7. The kit uses the checked-out `scripts/skygrid-firewall-freq-leak-test.ps1` and needs no additional PowerShell modules for its fixture tests.

## Repeatable fixture tests

```powershell
./tests/windows-network-diagnostic/Test-Diagnostic.ps1
```

Each case starts a fresh PowerShell process. The real script writes its reports to a temporary directory. The fixture supplies the clock, network cmdlets, WLAN response and firewall-log contents. A failing assertion returns a nonzero suite exit code and names the case.

| Case | Expected diagnostic result |
| --- | --- |
| Connected Wi-Fi, firewall log disabled | `COLLECTED`, exit 0, zero log reads |
| Historical DROP entry | `COLLECTED`, zero new drops |
| Appended DROP, ALLOW and comment | `COLLECTED`, one new drop |
| Same-length log replacement | `INCOMPLETE`, exit 2, log changed during collection |
| Requested log missing | `INCOMPLETE`, exit 2, log unavailable |
| Disconnected Wi-Fi | `INCOMPLETE`, exit 2, zero valid Wi-Fi intervals |
| Failed netsh query | `INCOMPLETE`, exit 2, zero valid Wi-Fi intervals |
| Zero duration | Parameter validation error before any report is created |

The suite checks TCP and UDP CSV records, including an SSID containing a comma and quotes. It verifies every report file's byte count and SHA-256 digest and rejects missing, extra or duplicate manifest entries and a manifest that lists itself. A source check runs before collection and flags changes to reviewed commands and report destinations, including firewall changes, nearby-network scans and UI launches.

## Native Windows tests

The `Windows network diagnostic` workflow runs the fixture suite in both PowerShell editions. Its Windows PowerShell job also exercises the installed Windows collectors on a hosted VM. To repeat that check on a Windows machine with no active Wi-Fi, run

```powershell
./tests/windows-network-diagnostic/Test-WindowsHost.ps1 -Expect NoWlan
```

A passing VM test requires the diagnostic to return `INCOMPLETE` with exit 2, zero valid Wi-Fi intervals, and real TCP and firewall-rule observations. The test wrapper returns 0 when all assertions pass.

For device-level acceptance, use an authorized Windows client with an active Wi-Fi connection and readable network data. The current diagnostic expects English WLAN field names. Run

```powershell
./tests/windows-network-diagnostic/Test-WindowsHost.ps1 -Expect Connected -DurationSeconds 30 -IntervalSeconds 5
```

The connected-device test requires `COLLECTED`, exit 0 and at least one valid Wi-Fi interval. A missing permission, failed collector or unexpected `INCOMPLETE` fails this test. Collection status describes the diagnostic's ability to gather observations. It cannot establish whether RF leakage occurred.

Both host modes leave firewall DROP log collection disabled. They check the report locally and delete their temporary files. If recording a result on the PR, include the commit, Windows and PowerShell versions, the chosen mode, and the pass/fail line. Raw reports can contain SSIDs, Bluetooth identifiers, IP addresses and firewall rules.
