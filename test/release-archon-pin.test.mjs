import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { boundaryAdmission } from '../src/step-boundary.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { OFFLINE_COMPONENTS } from './offline-components.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const pin = readJson(path.join(repoRoot, 'hornbook.lock.json')).components.archon;

// DH-2135: the built release.json must keep the locked Archon commit, or every real release refuses a protected recheck.
test('a normal build with the repository Archon pin records its exact locked commit, and the protected recheck accepts that tool', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'archon-pin-'));
  try {
    assert.equal(readJson(path.join(repoRoot, 'profiles/default/hornbook.json')).components.archon.source.constraint, '0.20.2');
    assert.deepEqual(pin, readJson(path.join(repoRoot, 'test/fixtures/archon/engines.json')).candidate);
    const { archon, ...others } = OFFLINE_COMPONENTS;
    assert.equal(archon, null, 'the default profile lists Archon');
    writeJson(path.join(dir, 'harness.json'), { name: 'fixture', version: '1.0.0', extends: 'hb:default', components: { ...others, workflows: { shared: {} }, 'skill-stand-ins': skillsComponent(path.join(dir, 'skill-stand-ins'), ['ponytail']) } });
    writeJson(path.join(dir, 'harness.lock.json'), { components: { archon: pin } });
    const release = await buildRelease(dir, { outDir: path.join(dir, 'out') });
    const built = readJson(path.join(release.dir, 'release.json'));
    assert.equal(built.tools.archon.commit, pin.commit);
    assert.equal(built.tools.archon.version, pin.version);
    // The real pinned-input check reads the built record: it gets past the Archon version and commit test, to the installed files.
    const client = path.join(dir, 'claude.exe');
    fs.writeFileSync(client, '');
    fs.chmodSync(client, 0o555);
    const decision = boundaryAdmission({
      release: built, releaseDir: release.dir, steps: [{ node: 'review', provider: 'claude' }],
      env: { HB_STEP_BOUNDARY_ANTHROPIC_API_KEY: `sk-ant-${'k'.repeat(40)}`, HB_STEP_BOUNDARY_CLAUDE_BIN: client, ARCHON_HOME: path.join(dir, 'no-archon'), HB_HOME: path.join(dir, 'no-hb') },
      platform: 'linux-x64', enforce: () => true,
    });
    assert.equal(decision.available, false);
    assert.match(decision.reason, /matching installed Archon 0\.20\.2 Claude provider is required/);
  } finally { removeFolder(dir); }
});
