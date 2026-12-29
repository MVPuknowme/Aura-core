import test from 'node:test';
import assert from 'node:assert/strict';
import { countDrops, createCollector } from './collector.mjs';

const header = '#Time Format: UTC\r\n#Fields: date time action protocol src-ip dst-ip\r\n';
const example = {
  header,
  rows: header + [
    '2026-12-01 09:59:01 DROP TCP 192.0.2.2 192.0.2.3',
    '2026-12-01 10:00:00 DROP UDP 192.0.2.4 192.0.2.1',
    '2026-12-01 10:00:02 ALLOW TCP 192.0.2.2 192.0.2.3',
    '2026-12-01 10:00:04 DROP UDP 192.0.2.1 192.0.2.4',
    '2026-12-01 10:00:05 DROP TCP 192.0.2.1 192.0.2.4',
    '2026-12-01 10:00:06 DROP TCP 192.0.2.1 192.0.2.4'
  ].join('\r\n'),
  truncated: false
};
const sinceMs = Date.parse('2026-12-01T10:00:00Z'), untilMs = sinceMs + 5000;
const opts = { sinceMs, untilMs, expectedSsid:'Test', expectedChannel:11, watchPorts:[443,8883] };
const windows = { platform:'win32', root:'C:\\Windows', readLog:async () => example };
const sample = { ssidMatch:true, channel:6, signalPct:81, tcpListeners:3, udpEndpoints:1,
  bluetoothDevices:2, wifiDirectAdapters:0, dnsServers:2, firewallEnabled:true };
const none = s => assert.ok(Object.keys(s).length === 11 && Object.values(s).every(x => x === null));

test('collector returns only aggregate schema and computes optional expectations', async () => {
  const probe = async (system, config) => {
    assert.equal(system, 'C:\\Windows\\System32');
    assert.deepEqual(config, { expectedSsid:'Test', watchPorts:[443,8883] });
    return { ...sample, readDefaultLog:true, ssid:'private', ips:['192.0.2.1'], device:'speaker' };
  };
  assert.deepEqual(await createCollector({...windows, probe})(opts),
    { ...sample, channelMatch:false, firewallDrops:2 });
  const auto = await createCollector({...windows, probe:async () => sample})();
  assert.equal(auto.ssidMatch, null);
  assert.equal(auto.channelMatch, null);
  assert.equal(auto.firewallDrops, null);
});

test('unavailable or aborted collectors never report false zeroes or invoke a probe', async () => {
  let calls = 0;
  const probe = () => { calls++; return sample; };
  none(await createCollector({ ...windows, platform:'linux', probe })());
  none(await createCollector({ ...windows, root:'\\\\server\\root', probe })());
  const collect = createCollector({ ...windows, probe });
  none(await collect({ signal:AbortSignal.abort() }));
  none(await collect({ watchPorts:[0] }));
  none(await collect({ watchPorts:['445'] }));
  assert.equal(calls, 0);
  none(await createCollector({...windows, probe:async () => { throw new Error('timeout'); }})());
});

test('reject impossible values, raw strings, fractional counts, untrusted flags and bad channels', async () => {
  const probe = () => ({ signalPct:110, channel:-1, ssidMatch:'false', tcpListeners:0.5,
    dnsServers:'192.0.2.1', udpEndpoints:NaN, bluetoothDevices:-5, firewallEnabled:1, firewallDrops:42 });
  none(await createCollector({...windows, probe})(opts));
});

test('missing log permissions or logging disabled preserve other checks and return null drops', async () => {
  for (const readDefaultLog of [false, true]) {
    let calls = 0;
    const readLog = () => { calls++; throw new Error('Access denied'); };
    const probe = () => ({...sample, readDefaultLog});
    const result = await createCollector({...windows, probe, readLog})(opts);
    assert.equal(result.firewallEnabled, true);
    assert.equal(result.firewallDrops, null);
    assert.equal(calls, Number(readDefaultLog));
  }
});

test('DROP rows use exclusive start and inclusive end across successive intervals', () => {
  assert.equal(countDrops(example, sinceMs, untilMs), 2);
  assert.equal(countDrops(example, untilMs, untilMs + 5000), 1);
  assert.equal(countDrops(example, sinceMs, sinceMs + 3000), 0);
  assert.equal(countDrops(example, sinceMs, sinceMs), null);
  const local = Date.parse('2026-12-01T10:00:00');
  assert.equal(countDrops({...example, header: header.replace('UTC','Local')}, local, local + 5000), 2);
});

test('invalid log layout, invalid dates, incomplete tail and malformed events are unknown', () => {
  for (const partial of [
    {header:''}, {header:header.replace('UTC','UNKNOWN')}, {header:header.replace('date time','time date')},
    {rows:'2026-02-30 10:00:00 DROP TCP'}, {rows:'unparseable'},
    {truncated:true, rows:'2026-12-01 10:00:04 DROP TCP'}
  ]) assert.equal(countDrops({...example, ...partial}, sinceMs, untilMs), null);
  assert.equal(countDrops({...example, truncated:true}, sinceMs, untilMs), 2);
});

// Windows runners exercise the real PS 5.1 parser and filtering code. Dot-sourcing
// only defines the sample function. Every device provider is replaced by a fixture.
if (process.platform === 'win32') test('PowerShell collector filters local fixtures without using real devices', async () => {
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { win32 } = await import('node:path');
  const exe = win32.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = fileURLToPath(new URL('collect-windows.ps1', import.meta.url));
  const fixture = String.raw`
    $ErrorActionPreference = 'Stop'
    . $env:SAMPLE_SCRIPT
    function Get-NetTCPConnection {
      [pscustomobject]@{State='Listen';LocalPort=443;LocalAddress='0.0.0.0'}
      [pscustomobject]@{State='Listen';LocalPort=443;LocalAddress='127.0.0.2'}
      [pscustomobject]@{State='Listen';LocalPort=443;LocalAddress='::ffff:127.0.0.1'}
      [pscustomobject]@{State='Established';LocalPort=443;LocalAddress='192.0.2.1'}
    }
    function Get-NetUDPEndpoint {
      [pscustomobject]@{LocalPort=80;LocalAddress='::'}
      [pscustomobject]@{LocalPort=443;LocalAddress='::1'}
    }
    function Get-PnpDevice([switch]$PresentOnly) {
      if (-not $PresentOnly) { throw 'Expected present devices only' }
      [pscustomobject]@{Class='Bluetooth';FriendlyName='fixture'}
      [pscustomobject]@{Class='Net';FriendlyName='Microsoft Wi-Fi Direct Virtual Adapter #3'}
    }
    function Get-DnsClientServerAddress { [pscustomobject]@{ServerAddresses=@('192.0.2.1','192.0.2.1')} }
    function Get-NetFirewallProfile($PolicyStore) {
      foreach ($n in 'Domain','Private','Public') {
        [pscustomobject]@{Name=$n;Enabled='True';LogBlocked='True';LogFileName='%systemroot%\System32\LogFiles\Firewall\pfirewall.log'}
      }
    }
    $config = @{expectedSsid='Example';watchPorts=@(443)}
    $lines = @('SSID : Example','BSSID : fixture','Signal : 62%','Channel : 1')
    $one = Get-IntegritySample $config $lines
    $many = Get-IntegritySample $config ($lines + $lines)
    if ($null -ne $many.signalPct -or $null -ne $many.ssidMatch) { throw 'Ambiguous wireless data' }
    $one | ConvertTo-Json -Compress
  `;
  const out = execFileSync(exe, ['-NoLogo','-NoProfile','-NonInteractive','-Command',fixture],
    { windowsHide:true, timeout:15000, env:{...process.env, SAMPLE_SCRIPT:script} });
  assert.deepEqual(JSON.parse(out), { signalPct:62, channel:1, ssidMatch:true,
    tcpListeners:1, udpEndpoints:0, bluetoothDevices:1, wifiDirectAdapters:1,
    dnsServers:1, firewallEnabled:true, readDefaultLog:true });
});
