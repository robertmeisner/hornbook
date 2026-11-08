import assert from 'node:assert/strict';
import fs from 'node:fs';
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
  const write = (matcher, command) => fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: 'command', command }] }] } }));
  write('Bash', 'old');
  assert.equal(codexHookStatus(project, entries), 'no hook');
  write('Other', entries[0].command);
  assert.equal(codexHookStatus(project, entries), 'no hook');
  write('Bash', entries[0].command);
  assert.equal(codexHookStatus(project, entries, { CODEX_HOME: path.join(TEST_TMP, 'missing') }), 'project hook (needs /hooks trust)');
});


test('approval is bound to the hook path, command, and Codex home', () => {
  const project = path.join(TEST_TMP, 'project "quoted"');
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
  assert.equal(codexHookStatus(project, entries, env), 'project hook (trusted)');
  write(key + 'other', hash);
  assert.equal(codexHookStatus(project, entries, env), 'project hook (needs /hooks trust)');
  write(key, 'sha256:' + '0'.repeat(64));
  assert.equal(codexHookStatus(project, entries, env), 'project hook (needs /hooks trust)');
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
  const report = doctor(project, { home: TEST_TMP, env: { ...process.env, CODEX_HOME: path.join(TEST_TMP, 'absent-home') }, external: { auth: () => ({ claude: true, codex: true }), plugins: () => [], projects: () => [], spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 5, dayTokens: 1000 }) } });
  const row = report.components.find((c) => c.id === 'rtk');
  assert.match(JSON.stringify(report), /codex: project hook \(needs \/hooks trust\)/);
  const output = [];
  const log = console.log;
  console.log = (...args) => output.push(args.join(' '));
  try { printDoctor(report); } finally { console.log = log; }
  assert.ok(output.join('\n').includes(row.active));
});
