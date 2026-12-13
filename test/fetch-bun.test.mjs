import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BUN } from '../scripts/fetch-bun.mjs';
import { TEST_TMP } from './temp-root.mjs';

const skip = process.platform !== 'linux' || process.arch !== 'x64';
const script = path.resolve(import.meta.dirname, '../scripts/fetch-bun.mjs');

function fetchOffline({ badHash = false, version = BUN } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'fetch-'));
  const executable = (name, body) => fs.writeFileSync(path.join(root, name), '#!/bin/sh\nset -eu\n' + body, { mode: 0o755 });
  fs.mkdirSync(path.join(root, 'package/bin'), { recursive: true });
  executable('package/bin/bun', '[ "$*" = "--version" ] && echo "$VERSION"');
  const archive = execFileSync('tar', ['-czf', '-', 'package'], { cwd: root, windowsHide: true });
  fs.writeFileSync(path.join(root, 'bun.tgz'), archive);
  const integrity = 'sha512-' + createHash('sha512').update(badHash ? 'wrong' : archive).digest('base64');
  executable('npm', `
echo "$1 $2" >> "$ROOT/calls"
case "$1" in
  view) [ "$*" = "view $PKG dist.integrity --json" ]
        echo '"${integrity}"' ;;
  pack) [ "$*" = "pack $PKG --pack-destination $PWD --json" ]
        cp "$ROOT/bun.tgz" .
        echo '[{"filename":"bun.tgz"}]' ;;
  *) exit 64 ;;
esac`);
  executable('tar', 'echo tar >> "$ROOT/calls"\nPATH="$TOOLS" exec tar "$@"');
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, ROOT: root, TMPDIR: root, VERSION: version, PKG: `@oven/bun-linux-x64@${BUN}`,
      TOOLS: process.env.PATH, PATH: root + ':' + process.env.PATH },
  });
  assert.ifError(result.error);
  const calls = fs.readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n');
  return { ...result, calls, root };
}

test('the verified fetch requests only Bun 1.4.5 and prints its executable path', { skip }, () => {
  const r = fetchOffline();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, ['view @oven/bun-linux-x64@1.4.5', 'pack @oven/bun-linux-x64@1.4.5', 'tar']);
  assert.ok(fs.statSync(r.stdout.trim()).isFile());
});

test('bad SHA-512 stops the fetch before extraction', { skip }, () => {
  const r = fetchOffline({ badHash: true });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /the tarball's sha512-\S+ is not the registry's sha512-/);
  assert.ok(!r.calls.includes('tar'));
  assert.equal(r.stdout, '');
  assert.ok(!fs.readdirSync(r.root).some(name => name.startsWith('hb-bun-')));
});

test('a verified archive with the wrong Bun version is refused', { skip }, () => {
  const r = fetchOffline({ version: '0.0.0' });
  assert.equal(r.status, 1, r.stderr);
  assert.ok(r.stderr.includes(`bun --version printed 0.0.0, not ${BUN}`), r.stderr);
  assert.equal(r.stdout, '');
  assert.ok(!fs.readdirSync(r.root).some(name => name.startsWith('hb-bun-')));
});
