import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { before } from 'node:test';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { install } from '../src/project.mjs';
import runtimeFakes from './runtime-fakes.cjs';

const root = path.resolve(import.meta.dirname, '..');
const project = path.join(TEST_TMP, 'project');
const installed = '.claude/skills/hb-read-guard/skills/hb-delegate/delegate.mjs';
const key = 'synthetic-key';
const env = { HB_HOME: TEST_TMP, DEEPSEEK_API_KEY: key };
const posix = { skip: !['linux', 'darwin'].includes(process.platform) };
const read = ['bulk-read', '--question', 'what?', '--file', 'named', '--file', 'second'];
const write = ['code-write', '--spec', 'write it', '--reference', 'named', '--output', 'out'];
const approve = ['approve', '--spend-usd', '1', '--provider', 'deepseek'];
const current = path.join(project, 'hornbook.json');
const out = path.join(project, 'out');
const allowance = 'delegation-allowance.json';
const record = { provider: 'deepseek', spendUsd: 1, person: os.userInfo().username };
const manifest = { delegation: { provider: 'deepseek' } };
const workflowId = 'b34b8ba3-a450-4a88-b1af-2ea2d4a2e681';
const marked = {
  WORKFLOW_ID: workflowId,
  ARCHON_NODE_EXECUTION: JSON.stringify({ runId: workflowId, path: 'implement' }),
  ARTIFACTS_DIR: path.join(TEST_TMP, 'artifacts', 'runs', workflowId),
  HB_DELEGATE_DEEPSEEK_RUN_APPROVED: '1',
};
const markers = [marked, { WORKFLOW_ID: '' }, { ARCHON_NODE_EXECUTION: 'invalid' }];

const answer = {
  stop_reason: 'end_turn',
  content: [{ type: 'thinking', thinking: 'discarded thinking' }, { type: 'text', text: 'answer' }],
};
const success = async () => ({ ok: true, json: async () => answer });
const request = { cwd: project, env, fetcher: success };
const tty = `
Object.defineProperty(process.stdin, 'isTTY', { value: true });
Object.defineProperty(process.stdout, 'isTTY', { value: true });
`;

let stubs = 0;
function invoke(argv, { extraEnv = {}, setup = '', expectedContent, status = 200 } = {}) {
  const stub = `
    import assert from 'node:assert/strict';
    import { EventEmitter } from 'node:events';
    import https from 'node:https';
    import { Readable } from 'node:stream';
    ${setup}
    let calls = 0;
    https.request = (url, opts, respond) => {
      calls++;
      assert.equal(url, 'https://api.deepseek.com/anthropic/v1/messages');
      assert.equal(opts.method, 'POST');
      assert.ok(opts.signal instanceof AbortSignal);
      assert.deepEqual(opts.headers, {
        'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': ${JSON.stringify(key)},
      });
      assert.notEqual(${JSON.stringify(expectedContent)}, undefined);
      const request = new EventEmitter();
      request.end = body => {
        assert.deepEqual(JSON.parse(body), {
          model: 'deepseek-flash', max_tokens: 4096, messages: [{ role: 'user', content: ${JSON.stringify(expectedContent)} }],
        });
        const response = Readable.from([Buffer.from(${JSON.stringify(JSON.stringify(answer))})]);
        response.statusCode = calls === 1 ? ${status} : 200;
        respond(response);
      };
      return request;
    };
    globalThis.fetch = async () => { throw Error('unexpected fetch'); };
    process.on('exit', () => assert.equal(calls, ${expectedContent === undefined ? 0 : 1}));
  `;
  // A file, not a data: URL, so Bun's --preload loads it as Node's --import does.
  const preload = path.join(TEST_TMP, `stub-${++stubs}.mjs`);
  writeFileSync(preload, stub);
  // USER: Bun's os.userInfo() takes the user name from it, Node's from the password database.
  return spawnSync(process.execPath, [...runtimeFakes.preloadArgs(preload), installed, ...argv], {
    cwd: project, env: { USER: os.userInfo().username, ...env, ...extraEnv }, encoding: 'utf8', windowsHide: true,
  });
}

let run;
before(async () => {
  const fixture = path.join(TEST_TMP, 'builder');
  const profile = JSON.parse(await fs.readFile(path.join(root, 'profiles/default/hornbook.json'), 'utf8'));
  await fs.mkdir(fixture);
  await fs.writeFile(path.join(fixture, 'hornbook.json'), JSON.stringify({
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      'read-guard': {
        ...profile.components['read-guard'],
        source: { type: 'local', path: path.join(root, 'components/hb-read-guard') },
      },
    },
  }));
  const { dir } = await buildRelease(fixture, { outDir: path.join(TEST_TMP, 'release') });
  await fs.mkdir(project);
  install(project, dir);
  await fs.writeFile(current, JSON.stringify(manifest));
  await fs.writeFile(path.join(project, 'named'), 'named content');
  await fs.writeFile(path.join(project, 'second'), 'second content');
  await fs.writeFile(path.join(project, 'unnamed'), 'unnamed sentinel');
  await fs.writeFile(path.join(TEST_TMP, allowance), JSON.stringify(record), { mode: 0o600 });
  ({ run } = await import(pathToFileURL(path.join(project, installed))));
});

const readContent = 'Answer the question: what?\nNamed inputs (JSON): [{"name":"named","content":"named content"},{"name":"second","content":"second content"}]';

test('installed Claude commands send the exact named files and print or write the completed answer', posix, async () => {
  await assert.rejects(fs.access(path.join(project, '.agents/skills/hb-delegate/delegate.mjs')), { code: 'ENOENT' });
  const readResult = invoke(read, { expectedContent: readContent });
  assert.equal(readResult.status, 0, readResult.stderr);
  assert.equal(readResult.stdout, 'answer\n');
  await fs.writeFile(out, 'existing');
  const writeResult = invoke(write, { expectedContent: 'Return only the requested code. Specification: write it\nNamed inputs (JSON): [{"name":"named","content":"named content"}]' });
  assert.equal(writeResult.status, 0, writeResult.stderr);
  assert.equal(writeResult.stdout, '');
  assert.equal(await fs.readFile(out, 'utf8'), 'answer');
});

test('code-write preserves the ordinary permissions of an existing executable', posix, async () => {
  await fs.writeFile(out, 'existing');
  await fs.chmod(out, 0o755);
  assert.equal(await run(write, request), 'answer');
  assert.equal(await fs.readFile(out, 'utf8'), 'answer');
  assert.equal((await fs.stat(out)).mode & 0o7777, 0o755);
});

test('named inputs and outputs cannot escape through files or directories', posix, async () => {
  const outside = path.join(TEST_TMP, 'outside');
  await fs.writeFile(outside, 'preserve');
  await fs.symlink(outside, path.join(project, 'escape'));
  await fs.symlink(TEST_TMP, path.join(project, 'escaped-dir'));
  await fs.mkdir(path.join(TEST_TMP, 'outside-subdir'));
  await fs.symlink(path.join(TEST_TMP, 'outside-subdir'), path.join(project, 'jump'));
  let calls = 0;
  const options = { ...request, fetcher: async () => { calls++; return success(); } };
  for (const input of ['escape', 'escaped-dir/outside', '../outside', 'escaped-dir', 'jump/../named']) {
    await assert.rejects(run(read.with(4, input), options), /named input inside the project/);
  }
  for (const output of ['escape', 'escaped-dir/new-output', '../outside', 'jump/../named']) {
    await assert.rejects(run(write.with(6, output), options), /output inside the project/);
  }
  assert.equal(calls, 0);
  assert.equal(await fs.readFile(path.join(project, 'named'), 'utf8'), 'named content');
  assert.equal(await fs.readFile(outside, 'utf8'), 'preserve');
  await assert.rejects(fs.access(path.join(TEST_TMP, 'new-output')), { code: 'ENOENT' });
});

test('the installed transport refuses redirects and HTTP 421 without resending the POST', posix, () => {
  for (const status of [302, 421]) {
    const result = invoke(read, { expectedContent: readContent, status });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'delegate: DeepSeek request failed\n');
  }
});

test('only a terminal can approve, and either workflow marker closes approval and transport', posix, async () => {
  const home = path.join(TEST_TMP, 'operator');
  await fs.mkdir(home);
  const file = path.join(home, allowance);
  const extraEnv = { HB_HOME: home };
  let calls = 0;
  const denied = { ...request, env: { ...env, ...extraEnv }, fetcher: async () => { calls++; return success(); } };
  await assert.rejects(run(read, denied), /record an allowance/);
  const unattended = invoke(approve, { extraEnv });
  assert.equal(unattended.status, 1);
  assert.match(unattended.stderr, /requires an interactive terminal/);
  await assert.rejects(fs.access(file), { code: 'ENOENT' });

  const approved = invoke(approve, { extraEnv, setup: tty + 'process.umask(0o777);' });
  assert.equal(approved.status, 0, approved.stderr);
  const saved = await fs.readFile(file, 'utf8');
  assert.deepEqual(JSON.parse(saved), record);
  const stat = await fs.stat(file);
  assert.equal(stat.mode & 0o7777, 0o600);
  assert.equal(stat.uid, os.userInfo().uid);
  const result = invoke(read, { extraEnv, expectedContent: readContent });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'answer\n');

  await fs.mkdir(marked.ARTIFACTS_DIR, { recursive: true });
  await fs.writeFile(path.join(marked.ARTIFACTS_DIR, 'delegation-approval.json'),
    JSON.stringify({ runId: workflowId, spendUsd: 1 }), { mode: 0o600 });
  for (const marker of markers) {
    const refused = invoke(approve.with(2, '2'), { extraEnv: { ...extraEnv, ...marker }, setup: tty });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /workflow.*bounded reads or search/);
    assert.equal(await fs.readFile(file, 'utf8'), saved);
    for (const argv of [read, write]) {
      await assert.rejects(run(argv, { ...denied, env: { ...denied.env, ...marker } }), /workflow.*bounded reads or search/);
    }
  }

  for (const [contents, mode, diagnostic] of [
    [JSON.stringify({ ...record, spendUsd: 0.30 }), 0o600, /exceeds the standing spend allowance/],
    [JSON.stringify({ ...record, provider: 'other' }), 0o600, /record an allowance/],
    [JSON.stringify({ ...record, person: record.person + '-other' }), 0o600, /record an allowance/],
    [JSON.stringify({ ...record, expiresAt: '2000-01-01' }), 0o600, /record an allowance/],
    [JSON.stringify({ ...record, runId: 'another-run' }), 0o600, /record an allowance/],
    ['invalid JSON', 0o600, /record an allowance/],
    [saved, 0o644, /record an allowance/],
  ]) {
    await fs.writeFile(file, contents);
    await fs.chmod(file, mode);
    await assert.rejects(run(read, denied), diagnostic);
  }
  await fs.unlink(file);
  await fs.symlink(path.join(TEST_TMP, allowance), file);
  await assert.rejects(run(read, denied), /record an allowance/);
  assert.equal(calls, 0);
});

test('approval refuses an unverifiable file before writing any allowance bytes', posix, async () => {
  const home = path.join(TEST_TMP, 'unprotected');
  await fs.mkdir(home);
  const setup = tty + `
    const { default: fs } = await import('node:fs/promises');
    const open = fs.open;
    let writes = 0;
    fs.open = async (...args) => {
      const file = await open(...args);
      const stat = file.stat.bind(file);
      file.stat = async () => {
        const info = await stat();
        info.mode |= 0o044;
        return info;
      };
      const writeFile = file.writeFile.bind(file);
      file.writeFile = (...args) => {
        writes++;
        return writeFile(...args);
      };
      return file;
    };
    process.on('exit', () => assert.equal(writes, 0, 'allowance bytes written before verifying permissions'));
  `;
  const result = invoke(approve, { extraEnv: { HB_HOME: home }, setup });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, 'delegate: cannot record delegation allowance\n');
  assert.deepEqual(await fs.readdir(home), []);
});

test('unsupported hosts refuse before writing an allowance or dispatching', async () => {
  const home = path.join(TEST_TMP, 'unsupported');
  await fs.mkdir(home);
  const setup = tty + "Object.defineProperty(process, 'platform', { value: 'win32' });";
  for (const argv of [approve, read, write]) {
    const result = invoke(argv, { extraEnv: { HB_HOME: argv === approve ? home : TEST_TMP }, setup });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /requires verifiable POSIX ownership and permissions/);
  }
  assert.deepEqual(await fs.readdir(home), []);
});

test('redirects and incomplete, refused or malformed replies preserve the existing output', posix, async () => {
  await fs.writeFile(out, 'existing');
  let calls = 0;
  const text = { type: 'text', text: 'partial' };
  const cases = [
    { ok: false, status: 302 },
    { ok: true, redirected: true },
    { ok: true, json: async () => ({ stop_reason: 'max_tokens', content: [text] }) },
    { ok: true, json: async () => ({ stop_reason: 'refusal', content: [text] }) },
    { ok: true, json: async () => ({ stop_reason: 'end_turn', content: [null, text] }) },
    { ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'thought' }] }) },
    { ok: true, json: async () => null },
    new Error('synthetic-key named content'),
  ];
  for (const response of cases) {
    await assert.rejects(run(write, { ...request, fetcher: async (_url, opts) => {
      calls++;
      assert.equal(opts.redirect, 'error');
      if (response instanceof Error) throw response;
      return response;
    } }), /^Error: DeepSeek request failed$/);
    assert.equal(await fs.readFile(out, 'utf8'), 'existing');
  }
  assert.equal(calls, cases.length);
});

test('requires explicit DeepSeek configuration and accepts only a sole legacy manifest', posix, async () => {
  const missingKey = invoke(read, { extraEnv: { DEEPSEEK_API_KEY: '' } });
  assert.equal(missingKey.status, 1);
  assert.match(missingKey.stderr, /credential is unavailable/);
  const legacy = path.join(project, 'harness.json');
  await fs.copyFile(current, legacy);
  try {
    await assert.rejects(run(read, request), /invalid delegation configuration/);
    await fs.unlink(current);
    const result = invoke(read, { expectedContent: readContent });
    assert.equal(result.status, 0, result.stderr);
    for (const contents of ['{', '{}', '{"delegation":null}', '{"delegation":{"provider":"codex"}}']) {
      await fs.writeFile(legacy, contents);
      await assert.rejects(run(read, request), /invalid delegation configuration/);
    }
    await fs.writeFile(legacy, '{"delegation":{"provider":"deepseek","model":"unknown"}}');
    await assert.rejects(run(read, request), /no spend bound/);
    await assert.rejects(run(read.slice(0, 3), request), /missing required/);
  } finally {
    await fs.unlink(legacy);
    await fs.writeFile(current, JSON.stringify(manifest));
  }
});

test('the Claude guard offers the helper only outside workflow context', () => {
  const hook = path.join(root, 'components/hb-read-guard/hooks/guard.mjs');
  for (const marker of [{}, ...markers]) {
    const result = spawnSync(process.execPath, [hook], {
      cwd: project, env: { READ_GUARD_MIN_LINES: '1', ...marker },
      input: JSON.stringify({ tool_input: { file_path: installed } }), encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    const advice = JSON.parse(result.stdout).hookSpecificOutput;
    assert.equal(advice.permissionDecision, 'deny');
    assert.match(advice.permissionDecisionReason, /offset and limit.*Grep/);
    assert.equal(advice.permissionDecisionReason.includes(installed + ' bulk-read'), Object.keys(marker).length === 0);
  }
});
