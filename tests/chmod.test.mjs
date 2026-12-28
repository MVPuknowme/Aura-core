import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync,
  realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const posix = { skip: process.platform === 'win32' };
const bits = path => statSync(path).mode & 0o7777;

function fixture(t) {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'Aura permissions '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = join(cwd, 'test checkout');
  const files = ['chmod.sh', 'Wake-SKYGRID.sh', 'ios/SKYGRIDLink/verify.sh',
    'scripts/skygrid-ramp-smoke.sh'].map(name => join(root, name));
  const helper = join(cwd, 'external builder', 'scripts', 'build.sh');
  const unrelated = join(root, 'unrelated.sh');
  for (const file of [...files, helper, unrelated]) {
    mkdirSync(dirname(file), { recursive: true });
    if (file === files[0]) copyFileSync(new URL('../chmod.sh', import.meta.url), file);
    else writeFileSync(file, '#!/usr/bin/env bash\ntouch RAN_SCRIPT\n');
    chmodSync(file, 0o644);
  }
  function run(expected, ...args) {
    const result = spawnSync('bash', [files[0], ...args], { cwd, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, expected, result.stderr || result.stdout);
    assert.equal(existsSync(join(cwd, 'RAN_SCRIPT')), false);
    assert.equal(bits(unrelated), 0o644);
    return result;
  }
  return { files, helper, run };
}

test('preview and check do not write, apply preserves all other bits and is repeatable', posix, t => {
  const { files, helper, run } = fixture(t);
  chmodSync(files[1], 0o751);
  chmodSync(files[2], 0o640);
  chmodSync(files[3], 0o655);
  assert.match(run(0).stdout, /Would update/);
  run(0, '--dry-run');
  run(1, '--check');
  assert.deepEqual(files.map(bits), [0o644, 0o751, 0o640, 0o655]);
  run(0, '--apply');
  run(0, '--check');
  assert.doesNotMatch(run(0, '--apply').stdout, /Updated/);
  assert.deepEqual(files.map(bits), [0o744, 0o751, 0o740, 0o755]);
  assert.equal(bits(helper), 0o644);
});

test('xFormers requires an explicit path and accepts spaces and relative paths', posix, t => {
  const { helper, run } = fixture(t);
  run(1, '--xformers', helper, '--check');
  assert.equal(bits(helper), 0o644);
  run(0, '--apply', '--xformers', 'external builder/scripts/build.sh');
  run(0, '--check', '--xformers', helper);
  assert.equal(bits(helper), 0o744);
});

test('invalid arguments never write', posix, t => {
  const { files, run } = fixture(t);
  for (const args of [['--xformers'], ['--xformers', files[1]], ['--unknown'], ['--check']]) {
    run(2, '--apply', ...args);
  }
  run(2, '--app');
  assert.ok(files.every(file => bits(file) === 0o644));
});

for (const [reason, change] of Object.entries({
  missing: path => rmSync(path),
  directory: path => { rmSync(path); mkdirSync(path); },
  symlink: path => { renameSync(path, path + '.old'); symlinkSync(path + '.old', path); },
  'symlinked parent': path => {
    const parent = dirname(path);
    renameSync(parent, parent + '.old');
    symlinkSync(parent + '.old', parent);
  },
  'hard link': path => linkSync(path, path + '.copy'),
  'special mode': path => chmodSync(path, 0o4644),
  'non-script': path => writeFileSync(path, 'arbitrary data\n'),
})) {
  test('preflight stops before any writes on ' + reason, posix, t => {
    const { files, helper, run } = fixture(t);
    change(helper);
    assert.match(run(2, '--apply', '--xformers', helper).stderr, /chmod.sh/);
    assert.ok(files.every(file => bits(file) === 0o644));
  });
}
