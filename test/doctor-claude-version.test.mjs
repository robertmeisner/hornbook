import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureEnv } from './fixture-program.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { nextSteps } from '../src/doctor.mjs';
import { writeJson } from '../src/util.mjs';

const binary = path.join(TEST_TMP, 'selected.mjs');
function versionProgram(file, version) {
  fs.writeFileSync(file, `if (process.argv[2] !== '--version') process.exit(1);
console.log('${version} (Claude Code)');`);
}
const selected = () => ({ ...fixtureEnv(TEST_TMP, { [binary]: binary }), CLAUDE_BIN_PATH: binary });
const probe = { onPath: () => true, auth: () => ({ claude: true }), claude: () => ({}),
  origin: () => null, toolInstalled: () => true };
writeJson(path.join(TEST_TMP, '.hornbook/active.json'), { release: 'test' });
for (const [engine, version, count] of [['0.19.0', '2.1.325', 1], ['0.19.0', '2.1.334', 0], ['0.18.0', '2.1.325', 0]]) {
  test('Claude ' + version + ' on Archon ' + engine, () => {
    writeJson(path.join(TEST_TMP, '.hornbook/releases/test/release.json'), {
      archon: { provider: 'claude' }, tools: { archon: { version: engine, bin: { 'linux-x64': 'archon' } } },
    });
    versionProgram(binary, version);
    const env = selected();
    const lines = nextSteps(TEST_TMP, { probe, env }).items.filter((i) => i.actor === 'person' && i.id === 'claude-version');
    assert.equal(lines.length, count);
    if (count) assert.match(lines[0].what, /2\.1\.325.*2\.1\.334/);
  });
}

test('doctor checks the engine home selection with shell, dotenv and YAML precedence', () => {
  const base = path.join(TEST_TMP, 'base');
  const home = path.join(base, 'hornbook-engines/0.19.0');
  fs.mkdirSync(home, { recursive: true });
  writeJson(path.join(TEST_TMP, '.hornbook/releases/test/release.json'), {
    archon: { provider: 'claude' }, tools: { archon: { version: '0.19.0', bin: { 'linux-x64': 'archon' } } },
  });
  const old = path.join(home, 'old claude.mjs');
  const current = path.join(home, 'current.mjs');
  versionProgram(old, '2.1.325');
  versionProgram(current, '2.1.334');
  const untrusted = path.join(TEST_TMP, 'project-command.mjs');
  const env = { ...fixtureEnv(home, { [old]: old, [current]: current, [untrusted]: untrusted }), ARCHON_HOME: base };
  delete env.CLAUDE_BIN_PATH;
  const warnings = () => nextSteps(TEST_TMP, { probe, env }).items
    .filter((i) => i.actor === 'person' && i.id === 'claude-version').map((i) => i.what);
  const warning = ['Claude Code 2.1.325 is older than 2.1.334'];
  const yaml = (file) => fs.writeFileSync(path.join(home, 'config.yaml'), `assistants:\n  claude:\n    claudeBinaryPath: "${file}" # selected\n`);
  yaml(old);
  assert.deepEqual(warnings(), warning);
  const projectConfig = path.join(TEST_TMP, '.archon/config.yaml');
  fs.mkdirSync(path.dirname(projectConfig), { recursive: true });
  const marker = path.join(TEST_TMP, 'executed');
  fs.writeFileSync(untrusted, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'called');`);
  fs.writeFileSync(projectConfig, `assistants:\n  claude:\n    claudeBinaryPath: ${untrusted}\n`);
  assert.deepEqual(warnings(), []);
  assert.equal(fs.existsSync(marker), false);
  fs.unlinkSync(projectConfig);
  yaml(current);
  assert.deepEqual(warnings(), []);
  fs.writeFileSync(path.join(home, '.env'), `export CLAUDE_BIN_PATH='${old}'\n`);
  assert.deepEqual(warnings(), warning);
  env.CLAUDE_BIN_PATH = current;
  assert.deepEqual(warnings(), []);
});

test('Claude in a runtime profile needs a version check even with Codex-only conventional steps', () => {
  const profile = { id: 'personal', providers: ['claude'], models: { task: { implement: { provider: 'claude' } } } };
  writeJson(path.join(TEST_TMP, '.hornbook/releases/test/release.json'), {
    archon: { provider: 'claude', providers: ['claude', 'codex'], models: { task: { implement: { provider: 'codex' } } } },
    providerProfiles: { runtime: 'profile-selection', profiles: [profile] },
    tools: { archon: { version: '0.19.0', bin: { 'linux-x64': 'archon' } } },
  });
  versionProgram(binary, '2.1.325');
  const env = selected();
  const warnings = nextSteps(TEST_TMP, { probe, env }).items.filter((i) => i.actor === 'person' && i.id === 'claude-version');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].what, /2\.1\.325.*2\.1\.334/);
});
