// DH-1626: the launch check finds the Claude Code executable in the order the Archon 0.17.2 provider uses
// (CLAUDE_BIN_PATH, then claudeBinaryPath in its config, then <home>/.local/bin/claude), never on PATH (the pinned 0.18.0
// also tries PATH last; following it is a DH-1802 follow-up), so a run
// started from cron's minimal environment is refused before it starts instead of failing at its first Claude step.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { agentCliProblem } from '../src/node-env.mjs';

const STEPS = [{ node: 'implement', provider: 'claude', model: 'm' }];
const skip = process.platform === 'win32';
let n = 0;

// A fresh home, Archon home and stand-in folder per case, so no case sees another's files or remembered probe.
function setup() {
  const dir = path.join(TEST_TMP, `case ${++n}`);
  const home = path.join(dir, 'home');
  const archonHome = path.join(dir, 'archon-home');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(archonHome, { recursive: true });
  const configFiles = [path.join(archonHome, 'config.yaml'), path.join(archonHome, '.env')];
  return { dir, home, archonHome, configFiles, env: { PATH: '/usr/bin:/bin', HOME: home, ARCHON_HOME: archonHome } };
}

// A stand-in Claude Code that prints a version and leaves a marker, so a case sees whether it was started.
function standIn(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const marker = `${file}.started`;
  fs.writeFileSync(file, `#!/bin/sh\necho started > '${marker}'\necho "2.1.319 (Claude Code)"\n`, { mode: 0o755 });
  return marker;
}

const check = ({ env, configFiles }) => agentCliProblem(STEPS, { env, configFiles, warn: (line) => assert.fail(`unexpected warning: ${line}`) });

test('no override: a claude only on PATH, as in cron, is refused naming CLAUDE_BIN_PATH and the value to set', { skip }, () => {
  const s = setup();
  const onPath = path.join(s.dir, 'bin', 'claude');
  standIn(onPath);
  const problem = check({ ...s, env: { ...s.env, PATH: `${path.dirname(onPath)}:/usr/bin:/bin` } });
  assert.match(String(problem), /CLAUDE_BIN_PATH/);
  assert.match(String(problem), /assistants\.claude\.claudeBinaryPath/);
  assert.match(String(problem), /nothing launched/);
  assert.ok(String(problem).includes(`CLAUDE_BIN_PATH=${onPath}`), problem);
  // With no claude on PATH either, the refusal stands and suggests no value.
  const bare = check(setup());
  assert.match(String(bare), /CLAUDE_BIN_PATH.*nothing launched/);
  assert.ok(!String(bare).includes('CLAUDE_BIN_PATH='), bare);
});

test('explicit path: a valid CLAUDE_BIN_PATH in a minimal environment is probed and passes', { skip }, () => {
  const s = setup();
  const file = path.join(s.dir, 'native', 'claude');
  const marker = standIn(file);
  assert.equal(check({ ...s, env: { ...s.env, CLAUDE_BIN_PATH: file } }), null);
  assert.ok(fs.existsSync(marker), 'the executable at CLAUDE_BIN_PATH was started');
});

test('home fallback: a working <HOME>/.local/bin/claude is probed, and a link there to a missing file is refused', { skip }, () => {
  const s = setup();
  const marker = standIn(path.join(s.home, '.local', 'bin', 'claude'));
  assert.equal(check(s), null);
  assert.ok(fs.existsSync(marker), 'the home fallback was started');

  const d = setup();
  const link = path.join(d.home, '.local', 'bin', 'claude');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(path.join(d.dir, 'versions', '2.1.320'), link);
  const problem = check(d);
  assert.match(String(problem), /cannot be started \(it is a link to .*2\.1\.320, which does not exist\)/);
  assert.match(String(problem), /nothing launched/);
});

test('configured: an executable named in Archon\'s config.yaml or .env is not judged', { skip }, () => {
  const yaml = setup();
  fs.writeFileSync(yaml.configFiles[0], 'assistants:\n  claude:\n    claudeBinaryPath: /opt/claude/bin/claude\n');
  assert.equal(check(yaml), null);
  const dotenv = setup();
  fs.writeFileSync(dotenv.configFiles[1], 'CLAUDE_BIN_PATH=/opt/claude/bin/claude\n');
  assert.equal(check(dotenv), null);
});
