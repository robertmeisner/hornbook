import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { nextSteps } from '../src/doctor.mjs';
import { writeJson } from '../src/util.mjs';

const binary = path.join(TEST_TMP, 'selected');
const probe = { onPath: () => true, auth: () => ({ claude: true }), claude: () => ({}),
  origin: () => null, toolInstalled: () => true };
writeJson(path.join(TEST_TMP, '.hornbook/active.json'), { release: 'test' });
for (const [engine, version, count] of [['0.19.0', '2.1.325', 1], ['0.19.0', '2.1.334', 0], ['0.18.0', '2.1.325', 0]]) {
  test('Claude ' + version + ' on Archon ' + engine, () => {
    writeJson(path.join(TEST_TMP, '.hornbook/releases/test/release.json'), {
      archon: { provider: 'claude' }, tools: { archon: { version: engine, bin: { 'linux-x64': 'archon' } } },
    });
    fs.writeFileSync(binary, '#!/bin/sh\n[ "$1" = --version ] && echo "' + version + ' (Claude Code)"\n', { mode: 0o755 });
    const env = { ...process.env, CLAUDE_BIN_PATH: binary };
    const lines = nextSteps(TEST_TMP, { probe, env }).items.filter((i) => i.actor === 'person' && i.id === 'claude-version');
    assert.equal(lines.length, count);
    if (count) assert.match(lines[0].what, /2\.1\.325.*2\.1\.334/);
  });
}
