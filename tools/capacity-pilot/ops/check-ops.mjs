// Offline regression checks for the packaged templates. Never invokes AWS.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const read = file => readFileSync(join(here, file), 'utf8');
const { pipeline } = JSON.parse(read('codepipeline.validation.json'));
const [source, build] = pipeline.stages.flatMap(stage => stage.actions);
assert.equal(pipeline.pipelineType, 'V2');
assert.deepEqual(pipeline.stages.map(s => [s.name, s.actions.length]), [['Source', 1], ['Validate', 1]]);
assert.equal(pipeline.triggers, undefined);
for (const value of [pipeline.name, pipeline.roleArn, pipeline.artifactStore.location]) {
  assert.match(value, /^REPLACE_WITH_/);
}
assert.equal(source.actionTypeId.provider, 'CodeStarSourceConnection');
assert.equal(source.configuration.DetectChanges, 'false');
assert.equal(source.configuration.BranchName, 'MVPuknowme');
assert.match(source.configuration.ConnectionArn, /^REPLACE_WITH_/);
assert.match(source.configuration.FullRepositoryId, /^REPLACE_WITH_/);
assert.equal(build.actionTypeId.provider, 'CodeBuild');
assert.deepEqual(build.configuration, { ProjectName: 'REPLACE_WITH_VALIDATION_ONLY_CODEBUILD_PROJECT' });
assert.deepEqual(build.inputArtifacts, source.outputArtifacts);
assert.deepEqual(build.outputArtifacts, [{ name: 'LocalDrillEvidence' }]);
const spec = read('buildspec.validation.yml').replaceAll('\r\n', '\n');
for (const command of ['nodejs: 24', 'node --test tests/*.test.mjs', 'node scripts/drill.mjs --out evidence']) {
  assert.ok(spec.includes(command));
}
assert.match(spec, /artifacts:\n  base-directory: \.capacity-validation-artifacts\n  files:\n    - 'evidence\/\*\.pnpk'\s*$/);
assert.doesNotMatch(spec, /\b(?:terraform|aws|kubectl|curl|wget|sudo|deploy)\b/i);

const launcher = join(here, 'open-local-editor.sh');
const shell = read('open-local-editor.sh');
assert.doesNotMatch(shell, /(?:\bsudo\b|\bcurl\b|\bsystemctl\b|\.ssh|--link|--auth none|0\.0\.0\.0)/);
assert.ok(shell.includes('--bind-addr 127.0.0.1:8080 --auth password --disable-proxy'));

if (process.platform !== 'win32') {
  const tmp = mkdtempSync(join(here, '.editor-test-'));
  try {
    // The first PATH entry resolves to a stub that cannot start a listener.
    writeFileSync(join(tmp, 'code-server'), `#!/bin/sh
set -eu
test -z "\${PASSWORD:-}"
test -z "\${HASHED_PASSWORD:-}"
test -z "\${CODE_SERVER_CONFIG:-}"
test -z "\${PORT:-}"
test "$1" = --config
test "$2" = "$HOME/config.yaml"
test ! -e "$2"
test "$3" = --user-data-dir
test "$4" = "$HOME/data"
test "$5" = --extensions-dir
test "$6" = "$HOME/extensions"
shift 6
test "$1" = --bind-addr
test "$2" = 127.0.0.1:8080
test "$3" = --auth
test "$4" = password
test "$5" = --disable-proxy
test "$6" = --disable-telemetry
test "$7" = --disable-update-check
test -f "$8/ops/open-local-editor.sh"
test "$#" -eq 8
printf '%s' "$HOME" > "$(dirname "$0")/session"
`, { mode: 0o700 });
    const run = args => spawnSync('/bin/sh', [launcher, ...args], {
      cwd: tmp, timeout: 5000, encoding: 'utf8',
      env: { PATH: tmp + ':/usr/bin:/bin', TMPDIR: tmp, HOME: tmp,
        PASSWORD: 'mock-only', HASHED_PASSWORD: 'mock-only', CODE_SERVER_CONFIG: 'mock-only', PORT: '9090' }
    });
    assert.equal(run(['--auth', 'none']).status, 2);
    const result = run([]);
    assert.doesNotMatch(result.stdout + result.stderr, /mock-only/);
    if (process.getuid() === 0) {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /unprivileged/);
      assert.equal(existsSync(join(tmp, 'session')), false);
    } else {
      assert.equal(result.status, 0, result.stderr);
      const session = readFileSync(join(tmp, 'session'), 'utf8');
      assert.ok(session.startsWith(join(tmp, 'skygrid-workbench.')));
      assert.equal(existsSync(session), false);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
console.log('Validation template and local editor checks passed. No cloud or editor service was started.');
