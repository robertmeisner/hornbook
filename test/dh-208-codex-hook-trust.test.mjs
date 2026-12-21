import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { codexHookStatus, doctor, printDoctor } from '../src/doctor.mjs';

test('the receipt must match a readable Bash command in the project hook file', () => {
  const project = path.join(TEST_TMP, 'project');
  const file = path.join(project, '.codex/hooks.json');
  const entries = [{ kind: 'codex-hook', command: 'rtk hook codex' }];
  assert.equal(codexHookStatus(project, entries), 'no hook');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{');
  assert.equal(codexHookStatus(project, entries), 'hook state unknown');
  assert.equal(codexHookStatus(project, []), 'hook state unknown');
  const write = (matcher, command) => fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: 'command', command }] }] } }));
  write('Bash', 'old');
  assert.equal(codexHookStatus(project, entries), 'no hook');
  write('Other', entries[0].command);
  assert.equal(codexHookStatus(project, entries), 'no hook');
  write('Bash', entries[0].command);
  assert.equal(codexHookStatus(project, entries, { CODEX_HOME: path.join(TEST_TMP, 'missing') }), 'project hook (needs /hooks trust)');
});


test('an empty recorded command is not an installed Codex hook', () => {
  const project = path.join(TEST_TMP, 'empty-command');
  const file = path.join(project, '.codex/hooks.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '  ' }] }] } }));
  assert.equal(codexHookStatus(project, [{ kind: 'codex-hook', command: '  ' }], { CODEX_HOME: path.join(TEST_TMP, 'empty-home') }), 'no hook');
});

test('omitted hook collections are empty', () => {
  const project = path.join(TEST_TMP, 'default-hooks');
  const file = path.join(project, '.codex/hooks.json');
  const entries = [{ kind: 'codex-hook', command: 'rtk hook codex' }];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const hooks of [{}, { hooks: { PreToolUse: [{ matcher: 'Bash' }] } }]) {
    fs.writeFileSync(file, JSON.stringify(hooks));
    assert.equal(codexHookStatus(project, entries), 'no hook');
  }
});

test('unknown hook events do not mask the Bash hook status', () => {
  const project = path.join(TEST_TMP, 'future-event');
  const file = path.join(project, '.codex/hooks.json');
  const command = 'rtk hook codex';
  const entries = [{ kind: 'codex-hook', command }];
  const env = { CODEX_HOME: path.join(TEST_TMP, 'missing-future-home') };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hooks: { FutureEvent: [] } }));
  assert.equal(codexHookStatus(project, entries, env), 'no hook');
  fs.writeFileSync(file, JSON.stringify({ hooks: { FutureEvent: { arbitrary: true }, PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] } }));
  assert.equal(codexHookStatus(project, entries, env), 'project hook (needs /hooks trust)');
});

test('the receipt matches the command Codex executes on each platform', () => {
  const project = path.join(TEST_TMP, 'platform-project');
  const file = path.join(project, '.codex/hooks.json');
  const env = { CODEX_HOME: path.join(TEST_TMP, 'missing-platform-home') };
  const entries = [{ kind: 'codex-hook', command: 'rtk hook codex' }];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    for (const alias of ['commandWindows', 'command_windows']) {
      const write = (command, override) => fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command, [alias]: override }] }] } }));
      write('rtk hook codex', 'other command');
      Object.defineProperty(process, 'platform', { value: 'win32' });
      assert.equal(codexHookStatus(project, entries, env), 'no hook');
      Object.defineProperty(process, 'platform', { value: 'linux' });
      assert.equal(codexHookStatus(project, entries, env), 'project hook (needs /hooks trust)');
      write('other command', 'rtk hook codex');
      Object.defineProperty(process, 'platform', { value: 'win32' });
      assert.equal(codexHookStatus(project, entries, env), 'project hook (needs /hooks trust)');
      Object.defineProperty(process, 'platform', { value: 'linux' });
      assert.equal(codexHookStatus(project, entries, env), 'no hook');
    }
  } finally { Object.defineProperty(process, 'platform', platform); }
});

test('Windows override cannot use approval for a different effective command', () => {
  const project = path.join(TEST_TMP, 'windows-approved');
  const file = path.join(project, '.codex/hooks.json');
  const codexHome = path.join(TEST_TMP, 'windows-approved-home');
  const command = 'rtk hook codex';
  const entries = [{ kind: 'codex-hook', command }];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  const key = `${file}:pre_tool_use:0:0`;
  const identity = '{"event_name":"pre_tool_use","hooks":[{"async":false,"command":"rtk hook codex","timeout":600,"type":"command"}],"matcher":"Bash"}';
  const hash = 'sha256:' + createHash('sha256').update(identity).digest('hex');
  fs.writeFileSync(path.join(codexHome, 'config.toml'), `[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "${hash}"\n`);
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    for (const alias of ['commandWindows', 'command_windows']) {
      const write = (base, override) => fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: base, [alias]: override }] }] } }));
      write(command, 'other command');
      assert.equal(codexHookStatus(project, entries, { CODEX_HOME: codexHome }), 'no hook');
    }
  } finally { Object.defineProperty(process, 'platform', platform); }
});

test('approval is bound to the hook path, command, and Codex home', () => {
  const project = path.join(TEST_TMP, process.platform === 'win32' ? "project [owner's copy]" : 'project "quoted"');
  const codexHome = path.join(TEST_TMP, 'codex-home');
  const file = path.join(project, '.codex/hooks.json');
  const command = 'rtk hook codex';
  const entries = [{ kind: 'codex-hook', command }];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] } }));
  const env = { CODEX_HOME: codexHome };
  const key = `${file}:pre_tool_use:0:0`;
  const identity = '{"event_name":"pre_tool_use","hooks":[{"async":false,"command":"rtk hook codex","timeout":600,"type":"command"}],"matcher":"Bash"}';
  const hash = 'sha256:' + createHash('sha256').update(identity).digest('hex');
  const config = path.join(codexHome, 'config.toml');
  const write = (k, h) => fs.writeFileSync(config, `[hooks.state.${JSON.stringify(k)}]\ntrusted_hash = "${h}"\n`);
  write(key, hash);
  if (process.platform !== 'win32') {
    const oldPath = process.env.PATH;
    process.env.PATH = '';
    // Apple's system Python can predate tomllib. Without a parser trust must stay unknown.
    const noParser = process.platform === 'darwin' && spawnSync('/usr/bin/python3', ['-c', 'import tomllib'], { windowsHide: true }).status !== 0;
    try { assert.equal(codexHookStatus(project, entries, env), noParser ? 'project hook (trust state unknown)' : 'project hook (trusted)'); }
    finally { if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath; }
  }
  assert.equal(codexHookStatus(project, entries, env), 'project hook (trusted)');
  const other = path.join(TEST_TMP, 'other project');
  fs.mkdirSync(path.join(other, '.codex'), { recursive: true });
  fs.copyFileSync(file, path.join(other, '.codex/hooks.json'));
  assert.equal(codexHookStatus(other, entries, env), 'project hook (needs /hooks trust)');
  // A double quote is legal in a TOML key even where it cannot name a directory.
  write('project "quoted":pre_tool_use:0:0', hash);
  assert.equal(codexHookStatus(project, entries, env), 'project hook (needs /hooks trust)');
  write(key, hash);
  for (const field of ['timeout', 'statusMessage', 'additionalContextLimit', 'commandWindows', 'command_windows']) {
    fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command, [field]: null }] }] } }));
    assert.equal(codexHookStatus(project, entries, env), 'project hook (trusted)', field);
  }
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] } }));
  const validConfig = fs.readFileSync(config);
  fs.writeFileSync(config, Buffer.concat([Buffer.from('unrelated = "'), Buffer.from([0xff]), Buffer.from('"\n'), validConfig]));
  assert.equal(codexHookStatus(project, entries, env), 'project hook (trust state unknown)');
  fs.writeFileSync(config, validConfig);
  const validHook = fs.readFileSync(file);
  fs.writeFileSync(file, Buffer.concat([Buffer.from('{\"description\":\"'), Buffer.from([0xff]), Buffer.from('\",'), validHook.subarray(1)]));
  assert.equal(codexHookStatus(project, entries, env), 'hook state unknown');
  fs.writeFileSync(file, validHook);
  fs.writeFileSync(config, `items = [1, 2, { name = "example" }]\n[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "${hash}"\n`);
  assert.equal(codexHookStatus(project, entries, env), 'project hook (trusted)');
  for (const number of ['01', '+01', '-01', '00']) {
    fs.writeFileSync(config, `invalid = ${number}\n[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "${hash}"\n`);
    assert.equal(codexHookStatus(project, entries, env), 'project hook (trust state unknown)');
  }
  for (const number of ['0', '+0', '-0', '10']) {
    fs.writeFileSync(config, `valid = ${number}\n[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "${hash}"\n`);
    assert.equal(codexHookStatus(project, entries, env), 'project hook (trusted)');
  }
  for (const [field, value] of [['enabled', '"invalid"'], ['trusted_hash', '42'], ['trusted_content_hash', 'false']]) {
    for (const stateKey of [key, key + 'other']) {
      const approval = stateKey === key && field === 'trusted_hash' ? '' : `trusted_hash = "${hash}"\n`;
      const other = stateKey === key ? '' : `[hooks.state.${JSON.stringify(stateKey)}]\n`;
      fs.writeFileSync(config, `[hooks.state.${JSON.stringify(key)}]\n${approval}${other}${field} = ${value}\n`);
      assert.equal(codexHookStatus(project, entries, env), 'project hook (trust state unknown)');
    }
  }
  fs.writeFileSync(config, `[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "${hash}"\nenabled = false\ntrusted_content_hash = "other"\n`);
  assert.equal(codexHookStatus(project, entries, env), 'project hook (trusted)');
  write(key + 'other', hash);
  assert.equal(codexHookStatus(project, entries, env), 'project hook (needs /hooks trust)');
  write(key, 'sha256:' + '0'.repeat(64));
  assert.equal(codexHookStatus(project, entries, env), 'project hook (needs /hooks trust)');
  fs.writeFileSync(config, `[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "unrecognized"\n`);
  assert.equal(codexHookStatus(project, entries, env), 'project hook (trust state unknown)');
  fs.rmSync(config);
  fs.mkdirSync(config);
  assert.equal(codexHookStatus(project, entries, env), 'project hook (trust state unknown)');
  fs.rmdirSync(config);
  write(key, hash);
  const valid = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const alias of ['commandWindows', 'command_windows']) {
    const handler = { type: 'command', command, [alias]: 'windows command' };
    fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [handler] }] } }));
    assert.notEqual(codexHookStatus(project, entries, env), 'hook state unknown');
  }
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command, commandWindows: 'win', command_windows: 'win' }] }] } }));
  assert.equal(codexHookStatus(project, entries, env), 'hook state unknown');
  for (const invalid of ['invalid', [{ hooks: [{ type: 'command', command: 3 }] }]]) {
    fs.writeFileSync(file, JSON.stringify({ hooks: { ...valid.hooks, PostToolUse: invalid } }));
    assert.equal(codexHookStatus(project, entries, env), 'hook state unknown');
  }
  for (const [number, expected] of [['9223372036854775808', 'hook state unknown'], ['18446744073709551615', 'hook state unknown'], ['9223372036854775807', 'project hook (trusted)'], ['9223372036854775808.0', 'project hook (trusted)']]) {
    const hook = { hooks: { ...valid.hooks, PostToolUse: [{ hooks: [{ type: 'mcp_tool', server: 's', tool: 't', input: { nested: [{ n: 'NUMBER' }] } }] }] } };
    fs.writeFileSync(file, JSON.stringify(hook).replace('"NUMBER"', number));
    assert.equal(codexHookStatus(project, entries, env), expected);
  }
  const pre = JSON.stringify(valid.hooks.PreToolUse);
  for (const duplicate of [
    `{"hooks":{"PreToolUse":${pre},"PostToolUse":[],"PostToolUse":[]}}`,
    `{"hooks":{"PreToolUse":${pre},"PostToolUse":[],"Post\\u0054oolUse":[]}}`,
    `{"hooks":{"PreToolUse":[{"matcher":"Bash","matcher":"Bash","hooks":[{"type":"command","command":"rtk hook codex"}]}]}}`,
  ]) {
    fs.writeFileSync(file, duplicate);
    assert.equal(codexHookStatus(project, entries, env), 'hook state unknown');
  }
  fs.writeFileSync(file, JSON.stringify(valid));
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.equal(codexHookStatus(project, entries, env), 'hook state unknown');
  fs.rmdirSync(file);
  fs.writeFileSync(file, JSON.stringify(valid));
  fs.writeFileSync(config, '[invalid');
  assert.equal(codexHookStatus(project, entries, env), 'project hook (trust state unknown)');
});

test('doctor exposes the same hook status in text and JSON', () => {
  const project = path.join(TEST_TMP, 'report');
  const write = (name, data) => {
    const file = path.join(project, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  };
  write('.harness/active.json', { release: 'test' });
  write('.harness/releases/test/release.json', { id: 'test', components: { rtk: { kind: 'tool', version: '1' } }, tools: { rtk: { version: '1', bin: { 'linux-x64': 'rtk', 'darwin-arm64': 'rtk', 'win32-x64': 'rtk.exe' } } }, plugins: [], skills: {} });
  write('.harness/local.json', { entries: [{ kind: 'codex-hook', command: 'rtk hook codex' }], skipped: [] });
  write('.codex/hooks.json', { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook codex' }] }] } });
  const codexHome = path.join(TEST_TMP, 'report-codex');
  fs.mkdirSync(codexHome, { recursive: true });
  const key = `${path.join(project, '.codex/hooks.json')}:pre_tool_use:0:0`;
  const identity = '{"event_name":"pre_tool_use","hooks":[{"async":false,"command":"rtk hook codex","timeout":600,"type":"command"}],"matcher":"Bash"}';
  const hash = 'sha256:' + createHash('sha256').update(identity).digest('hex');
  fs.writeFileSync(path.join(codexHome, 'config.toml'), `[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "${hash}"\n`);
  const getReport = (home) => doctor(project, { home: TEST_TMP, env: { ...process.env, CODEX_HOME: home }, external: { auth: () => ({ claude: true, codex: true }), plugins: () => [], projects: () => [], spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 5, dayTokens: 1000 }) } });
  const check = (home, status) => {
    const report = getReport(home);
    assert.ok(JSON.stringify(report).includes(`codex: ${status}`));
    const output = [];
    const log = console.log;
    console.log = (...args) => output.push(args.join(' '));
    try { printDoctor(report); } finally { console.log = log; }
    assert.ok(output.join('\n').includes(`codex: ${status}`));
  };
  check(path.join(TEST_TMP, 'absent-home'), 'project hook (needs /hooks trust)');
  check(codexHome, 'project hook (trusted)');
  fs.writeFileSync(path.join(codexHome, 'config.toml'), '[invalid');
  check(codexHome, 'project hook (trust state unknown)');
  fs.writeFileSync(path.join(project, '.codex/hooks.json'), '{');
  check(codexHome, 'hook state unknown');
  fs.rmSync(path.join(project, '.codex/hooks.json'));
  check(codexHome, 'no hook');
});
