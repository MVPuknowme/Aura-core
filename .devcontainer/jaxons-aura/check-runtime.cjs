const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

assert.equal(process.cwd(), '/workspace/jaxons-aura');
assert.equal(os.userInfo().username, 'vscode');
assert.equal(process.versions.node.split('.')[0], '22');
assert.deepEqual(Object.keys(os.networkInterfaces()), ['lo'], 'Expected loopback networking only');
const processStatus = fs.readFileSync('/proc/self/status', 'utf8');
assert.match(processStatus, /^NoNewPrivs:\s+1$/m);
assert.match(processStatus, /^CapEff:\s+0+$/m);

for (const name of Object.keys(process.env)) {
  if (/^(SKYGRID_|AWS_|AZURE_|ARM_|VERCEL_|RAILWAY_|CLOUDFLARE_|PNPK_)|^(GOOGLE_APPLICATION_CREDENTIALS|SSH_AUTH_SOCK|DOCKER_HOST|GITHUB_TOKEN|GH_TOKEN|OPENAI_API_KEY)$/.test(name)) {
    assert.ok(!process.env[name], 'Unexpected infrastructure environment variable: ' + name);
  }
}
for (const location of ['/var/run/docker.sock', '/run/dbus/system_bus_socket', '/var/run/secrets/kubernetes.io/serviceaccount', '/workspace/.git']) {
  assert.ok(!fs.existsSync(location), 'Unexpected host or infrastructure path: ' + location);
}

const evidence = process.env.JAXONS_AURA_EVIDENCE_DIR;
assert.equal(evidence, '/home/vscode/.jaxons-aura');
const stat = fs.statSync(evidence);
assert.equal(stat.uid, process.getuid(), 'Review the owner of the existing private volume before reuse');
assert.equal(stat.gid, process.getgid());
assert.equal(stat.mode & 0o777, 0o700);
const probe = fs.mkdtempSync(path.join(evidence, '.write-check-'));
fs.rmdirSync(probe);
console.log('Jaxon’s Aura runtime checks passed.');
