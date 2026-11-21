// DH-1048: a stage-everything commit must not add key material or local environment files. The root .gitignore
// ignores the owner's audited names at any depth, while templates, public keys and tracked repository files stay addable.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.dirname(here);

// The check-ignore status of one path: 0 ignored, 1 not ignored; any other status is a git error and fails here.
function ignoreStatus(rel) {
  const res = spawnSync('git', ['-C', repo, 'check-ignore', '--no-index', '-q', '--', rel], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.error, undefined, `git check-ignore could not start for ${rel}: ${res.error?.message}`);
  assert.ok(res.status === 0 || res.status === 1, `git check-ignore failed for ${rel} (status ${res.status}): ${res.stderr}`);
  return res.status;
}

// Every audited key and environment name, at the root and in a subfolder.
const IGNORED = [
  '.env', 'sub/.env',
  '.env.local', 'sub/.env.local',
  '.env.production', 'sub/.env.production',
  '.env.staging', 'sub/.env.staging',
  '.env.ci', 'sub/.env.ci',
  'prod.env', 'sub/prod.env',
  '.dev.vars', 'sub/.dev.vars',
  '.claude/settings.local.json', 'sub/.claude/settings.local.json',
  '.zcode/settings.local.json', 'sub/.zcode/settings.local.json',
  '.codex/auth.json', 'sub/.codex/auth.json',
  'key.pem', 'sub/key.pem',
  'server.key', 'sub/server.key',
  'release.keystore', 'sub/release.keystore',
  'sign.p12', 'sub/sign.p12',
  'id_rsa', 'sub/id_rsa',
  'id_ed25519', 'sub/id_ed25519',
  '.cori-secrets/token', 'sub/.cori-secrets/token',
  // The existing node_modules/ rule keeps its behaviour.
  'node_modules/x',
];

// Templates, public keys and files this repository commits stay addable.
const ADDABLE = ['.env.example', 'sub/.env.example', 'id_rsa.pub', 'docs/guide.md', 'harness.json'];

test('every audited key and environment path is ignored at any depth', () => {
  for (const rel of IGNORED) assert.equal(ignoreStatus(rel), 0, `${rel} must be ignored`);
});

test('templates, public keys and tracked repository files stay addable', () => {
  for (const rel of ADDABLE) assert.equal(ignoreStatus(rel), 1, `${rel} must not be ignored`);
});
