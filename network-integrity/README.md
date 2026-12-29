# SKYGRID Network Integrity Monitor

Run a read-only connectivity check on a Windows PC. The monitor warns about weak Wi-Fi, unexpected networks or channels, missing DNS and disabled firewall profiles. It never changes network settings. The dashboard can show a saved, minimized report on another device.

## Check Wi-Fi immediately from Bash

From the Aura-core root with Node.js 24.x, run one of these commands. No dependency install is needed.

~~~bash
./Wake-SKYGRID.sh now
./Wake-SKYGRID.sh now --samples 32 --interval 1 --threshold 70
~~~

The first command takes 10 readings, waiting two seconds between reads. The second requests 32 readings with a one-second wait. Native calls may add delay. The default warning threshold is 70%. Use 1–60 samples, 1–30 seconds and a threshold of 1–100. Press Ctrl+C to cancel.

Git Bash on Windows uses the existing English-language Windows Wi-Fi reader. Linux uses `/usr/bin/busctl` and NetworkManager to read signal quality for one active Wi-Fi connection. It leaves RSSI unknown. A cloud terminal can only inspect its own host. To measure your laptop, run the command there. A missing reader, inaccessible system bus or absent Wi-Fi device can stop the check immediately.

Exit 0 means all readings met the threshold. Exit 1 means some readings were weak or missing, with at least one valid reading. Exit 2 means no usable measurement or a setup error. Unknown readings never count as zero. This command does not wake hardware, change settings, scan for nearby networks, start a server, store readings or send telemetry.

## Start here

1. Extract the full archive to a private folder. Open **Start-SKYGRID.cmd** in the network-integrity folder.
2. Choose **1** for an offline example. Select a warning to inspect its signal level, then choose **Latest**. The demo does not read the computer. You can also open **dashboard.html** directly in a modern browser.
3. Choose **2** to monitor this Windows PC. You need Node.js 24.x and Windows PowerShell 5.1 with local policy permitting the collector. No dependency install, elevated prompt or firewall reconfiguration is needed. If a source is blocked, its value stays unknown. Use your organization’s approved script distribution process.
4. Keep the console open. The local dashboard refreshes every three seconds. The collector defaults to a ten-second interval and never overlaps probes. Press **Ctrl+C** in the console to stop. Closing the browser alone leaves monitoring active.

The default location is a unique session folder beneath the local user's .skygrid/network-integrity directory in LocalAppData. Keep that folder private. The monitor replaces its latest window of up to 360 samples. Older sessions remain until you delete them. Use one writer per output directory. Windows uses inherited folder permissions.

For mobile review, open dashboard.html in a browser that supports local HTML and file selection. Transfer only the desired minimized **artifacts/pnpk/proofs/network-integrity.json** using an approved private channel, then select **Open report**. Imported snapshots pause local updates. **Resume** returns to the running monitor. The viewer never listens on the LAN. The desktop CLI prints the session folder and an address for this PC only.

## PowerShell

Run these commands from the extracted project root. The first two use synthetic observations. Use a new private output folder for a new session.

~~~powershell
node network-integrity/cli.mjs --demo --samples 8 --interval 1 --output .skygrid/demo
node network-integrity/cli.mjs --verify .skygrid/demo
node network-integrity/cli.mjs --windows --open --duration 180 --interval 10 --threshold 70
~~~

Omit --duration for continuous monitoring. Set --channel only if you know which channel to expect. Set SKYGRID_EXPECTED_SSID locally for an optional exact, case-sensitive, printable ASCII comparison. The original scripts/skygrid-firewall-freq-leak-test.ps1 entry point accepts the original parameter names. It now produces a private JSON report and a PNPK package instead of raw CSV dumps. No fixed drive, default network name, forced channel, firewall changes or Notepad launch.

## Understand a reading

- **OK** means the sampled checks were available and no degradation rule fired. Inventory changes and dropped traffic can be informational.
- **DEGRADED** means a configured threshold failed, an expected network or channel differed, no DNS server was configured or a firewall profile was off. Review the next sample. No automatic failover follows.
- **UNKNOWN** means visibility is incomplete. A known warning still appears if another signal is unavailable. No Wi-Fi data on a wired PC is possible. An ambiguous or localized WLAN interface listing can also produce missing values.
- The port counts are local, non-loopback bindings for the watched set, including MQTT and LoRa-related ports. They do not establish remote reachability, protocol use or compromise. Bluetooth counts describe present PnP entries. They do not identify active links. No radio emissions, content, credentials or private messages are inspected.
- DROP counts use the elapsed interval only, with an exclusive start and inclusive end. Reading requires the standard local firewall log, active logging on all three profiles, and sufficient readable history. The first sample has no full interval. A missing, ambiguous or truncated source is unknown. Logs have second precision, so delayed writes and rotation can cause undercounts.

Each window has a local **artifacts/pnpk/packages/network-integrity.pnpk** proof package. The CLI verifies its allowed actions, report digest and policy reference. The policy digest uses UTF-8 with LF endings. An unsigned digest checks consistency, not authorship. The browser displays a reference only. Stale reports cannot authorize an action.

## Optional Aura-Core advisory reporting

Reporting defaults to off. The separate operator-approved receiver is the hardened Aura-Core POST /api/agent/signals route. The runtime requires SKYGRID_MONITOR_ENABLED=1 and a dedicated SKYGRID_MONITOR_SECRET provisioned securely as 32 random bytes encoded as 64 lowercase hex digits. Never reuse a gateway or proof secret. Install the same dedicated key using the sender's secure process environment. Do not place keys in source, screenshots or CLI arguments.

Set SKYGRID_MONITOR_ORIGIN to the exact approved HTTPS origin, without path or trailing slash. An operator must explicitly choose that same origin and a 1 to 15 minute window for each run. This command starts an authorized five-minute session in PowerShell.

~~~powershell
node network-integrity/cli.mjs --windows --open --share $env:SKYGRID_MONITOR_ORIGIN --minutes 5
~~~

The collector sends only the status category, mode, observation time, consent interval, fixed source and event type, and report and policy digests. Device identifiers, addresses, port lists, signal measurements and report contents stay local. A network peer can observe transport metadata. Consent is an operator assertion authenticated with a shared key, not independent proof of a person's identity. Use per-pilot keys. Stop the process to withdraw consent. Disable the receiver or revoke the key to stop acceptance. Rejection, expiry, stale observations or an invalid response halt sharing for that run. Local monitoring continues. No queue or fallback route.

The receiver checks the policy, authentication, timestamp, nonce and strict payload shape. It returns a bound acknowledgement without storing the report, routing traffic, initiating failover or authorizing execution. Replay protection is instance-local. Keep this pilot on a single receiver. Simulated data can only go to IPv4 loopback and always returns TRAINING_ONLY.

## Test the integration from the Aura-Core repository

Run **node --run monitor:test** for offline tests and **node network-integrity/staging.mjs --smoke** for an eight-sample synthetic exercise with temporary loopback listeners and a fresh in-memory test key. **node --run monitor:stage** serves a local synthetic dashboard for ten minutes. No live devices, persistent hosting, production secrets or external services are needed. The standalone Windows bundle contains the sender, viewer and policy. The receiver and staging code are retained in Aura-Core.

To assemble the Windows ZIP from a tested checkout, run **./network-integrity/package-windows.ps1** in PowerShell. This script copies only the client files, prints the SHA-256 digest and refuses to overwrite an existing archive.
