import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { before } from 'node:test';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { install } from '../src/project.mjs';
import { parseNodes } from '../src/models.mjs';

const root = path.resolve(import.meta.dirname, '..');
const project = path.join(TEST_TMP, 'project');
const installed = {
  claude: '.claude/skills/hb-read-guard/skills/hb-delegate/delegate.mjs',
  codex: '.agents/skills/hb-delegate/delegate.mjs',
};
const local = (dir, kind, extra) => ({ kind, source: { type: 'local', path: path.join(root, 'components', dir) }, ...extra });
const profile = JSON.parse(await fs.readFile(path.join(root, 'profiles/default/hornbook.json'), 'utf8'));
const env = { HB_HOME: TEST_TMP, DEEPSEEK_API_KEY: 'synthetic-key' };
const read = ['bulk-read', '--question', 'what?', '--file', 'named'];
const write = ['code-write', '--spec', 'write it', '--reference', 'named', '--output', 'out'];
const approval = provider => fs.writeFile(path.join(TEST_TMP, 'delegation-allowance.json'), JSON.stringify({
  provider, spendUsd: 1, person: os.userInfo().username,
}), { mode: 0o600 });
const workflowId = 'b34b8ba3-a450-4a88-b1af-2ea2d4a2e681';
const workflowEnv = {
  ...env, WORKFLOW_ID: workflowId,
  ARCHON_NODE_EXECUTION: JSON.stringify({ runId: workflowId, path: 'implement' }),
  ARTIFACTS_DIR: path.join(TEST_TMP, 'artifacts', 'runs', workflowId),
  HB_DELEGATE_DEEPSEEK_RUN_APPROVED: '1',
};

const stub = `
globalThis.fetch = async (url, opts) => {
  if (url !== 'https://api.deepseek.com/anthropic/v1/messages' || opts.redirect !== 'error' ||
      opts.headers['x-api-key'] !== 'synthetic-key') throw Error('unexpected transport');
  const payload = JSON.parse(opts.body);
  const content = payload.messages[0].content;
  if (payload.model !== 'deepseek-flash' || !content.includes('named content') ||
      !content.includes('"name":"named"') || content.includes('unnamed sentinel')) throw Error('unexpected payload');
  return { ok: true, json: async () => ({ stop_reason: 'end_turn', content: [
    { type: 'thinking', thinking: 'private deliberation' }, { type: 'text', text: 'answer' },
  ] }) };
};`;
const preload = 'data:text/javascript,' + encodeURIComponent(stub);
const invoke = (surface, argv, extra = {}) => spawnSync(process.execPath, ['--import', preload, installed[surface], ...argv],
  { cwd: project, env: { ...env, NODE_OPTIONS: '', ...extra }, encoding: 'utf8', windowsHide: true });
const manifest = delegation => fs.writeFile(path.join(project, 'hornbook.json'), JSON.stringify({ delegation }));
let built;

before(async () => {
  const fixture = path.join(TEST_TMP, 'builder');
  const skills = path.join(fixture, 'skills');
  await fs.mkdir(path.join(skills, 'ponytail'), { recursive: true });
  await fs.writeFile(path.join(skills, 'ponytail/SKILL.md'), '---\nname: ponytail\ndescription: fixture\n---\n\nKeep it small.\n');
  await fs.mkdir(project);
  built = {};
  for (const provider of ['claude', 'codex']) {
    await fs.writeFile(path.join(fixture, 'hornbook.json'), JSON.stringify({
      name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
      archon: { provider, model: 'fixture', effort: 'low', workflowSkills: ['ponytail', 'hb-engineering', 'hb-testing'], workflowPlugins: [] },
      components: {
        'read-guard': local('hb-read-guard', 'plugin', { codexSkills: profile.components['read-guard'].codexSkills }),
        delivery: local('delivery', 'plugin', { codexSkills: profile.components.delivery.codexSkills }),
        core: local('core', 'plugin'),
        policy: local('policy', 'policy'),
        workflows: local('workflows', 'workflows', { include: ['hornbook-task', '.shared'] }),
        skills: { kind: 'skills', source: { type: 'local', path: './skills' } },
      },
    }));
    built[provider] = (await buildRelease(fixture, { outDir: path.join(TEST_TMP, provider) })).dir;
  }
  install(project, built.codex);
  await manifest({ provider: 'deepseek' });
  await fs.writeFile(path.join(project, 'named'), 'named content');
  await fs.writeFile(path.join(project, 'unnamed'), 'unnamed sentinel');
});

test('both installed entry points send only named files and preserve outside paths', async () => {
  const missing = invoke('codex', read);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /approve --spend-usd <N> --provider deepseek/);
  await approval('deepseek');
  const outside = path.join(TEST_TMP, 'outside');
  await fs.writeFile(outside, 'preserve');
  await fs.symlink(outside, path.join(project, 'escape'), 'file');
  for (const surface of Object.keys(installed)) {
    const result = invoke(surface, read);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'answer\n');
    const written = invoke(surface, write);
    assert.equal(written.status, 0, written.stderr);
    assert.equal(await fs.readFile(path.join(project, 'out'), 'utf8'), 'answer');

    for (const [argv, error] of [[read.with(4, 'escape'), /named input inside the project/],
      [write.with(6, 'escape'), /output inside the project/]]) {
      const refused = invoke(surface, argv);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, error);
      assert.equal(await fs.readFile(outside, 'utf8'), 'preserve');
    }
  }
});

test('redirects and incomplete, refused or malformed DeepSeek responses preserve existing output', async () => {
  const { run } = await import(pathToFileURL(path.join(project, installed.codex)));
  const out = path.join(project, 'out');
  await fs.writeFile(out, 'existing');
  let calls = 0;
  const text = { type: 'text', text: 'partial' };
  const cases = [
    [302, null], [200, { stop_reason: 'max_tokens', content: [text] }],
    [200, { stop_reason: 'refusal', content: [text] }],
    [200, { stop_reason: 'end_turn', content: [null, text] }],
    [200, { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'thought' }] }],
    [200, null],
  ];
  for (const [status, data] of cases) {
    await assert.rejects(run(write, { cwd: project, env, fetcher: async (_url, opts) => {
      calls++;
      assert.equal(opts.redirect, 'error');
      return { ok: status === 200, json: async () => data };
    } }), /^Error: DeepSeek request failed$/);
    assert.equal(await fs.readFile(out, 'utf8'), 'existing');
  }
  assert.equal(calls, cases.length);
  await assert.rejects(run(write, { cwd: project, env, fetcher: async () => {
    throw Error('synthetic-key named content');
  } }), /^Error: DeepSeek request failed$/);
  await assert.rejects(run(read.slice(0, 3), { cwd: project, env }), /missing required/);
});

test('DeepSeek requires its key and accepts the legacy manifest only without the current name', async () => {
  const noKey = invoke('claude', read, { DEEPSEEK_API_KEY: '' });
  assert.equal(noKey.status, 1);
  assert.match(noKey.stderr, /credential is unavailable/);
  const current = path.join(project, 'hornbook.json');
  const legacy = path.join(project, 'harness.json');
  await fs.copyFile(current, legacy);
  try {
    const ambiguous = invoke('claude', read);
    assert.equal(ambiguous.status, 1);
    assert.match(ambiguous.stderr, /invalid delegation configuration/);
    await fs.unlink(current);
    const legacyResult = invoke('claude', read);
    assert.equal(legacyResult.status, 0, legacyResult.stderr);
    assert.equal(legacyResult.stdout, 'answer\n');
  } finally {
    await fs.rename(legacy, current);
  }
});

test('both built implement prompts name the installed route with plugins off', async () => {
  for (const [surface, dir] of Object.entries(built)) {
    const yaml = await fs.readFile(path.join(dir, 'archon/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
    const { lines, nodes } = parseNodes(yaml);
    const start = lines.findIndex(line => /^  - id: implement$/.test(line));
    const end = lines.findIndex((line, i) => i > start && /^  - id: /.test(line));
    const implement = lines.slice(start, end).join('\n');
    assert.ok(nodes.find(node => node.id === 'implement').loop);
    assert.match(implement, /with plugins off/);
    assert.ok(implement.includes(installed[surface]));
    assert.doesNotMatch(implement, /^\s+plugins:/m);
  }
});

test('workflow requests cannot use an interactive allowance or an environment opt-in', async () => {
  await approval('deepseek');
  await fs.mkdir(workflowEnv.ARTIFACTS_DIR, { recursive: true });
  await fs.writeFile(path.join(workflowEnv.ARTIFACTS_DIR, 'delegation-approval.json'),
    JSON.stringify({ runId: workflowId, spendUsd: 1 }), { mode: 0o600 });
  for (const surface of Object.keys(installed)) {
    const result = invoke(surface, read, workflowEnv);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /requires launcher approval/);
  }
  const partial = invoke('claude', read, { WORKFLOW_ID: workflowId });
  assert.equal(partial.status, 1);
  assert.match(partial.stderr, /invalid Archon workflow context/);

  await manifest({ provider: 'codex' });
  const workflow = invoke('codex', [...read, '--codex'], workflowEnv);
  assert.equal(workflow.status, 1);
  assert.match(workflow.stderr, /interactive only/);
  await manifest({});
  await approval('codex');
  const absent = invoke('codex', read);
  assert.equal(absent.status, 1);
  assert.match(absent.stderr, /requires explicit --codex/);
  const unattended = invoke('codex', [...read, '--codex']);
  assert.equal(unattended.status, 1);
  assert.match(unattended.stderr, /requires an interactive terminal/);
  const { run } = await import(pathToFileURL(path.join(project, installed.codex)));
  let calls = 0;
  const request = { cwd: project, env, interactive: true, codexRunner: async (_request, inputs, model) => {
    calls++;
    assert.equal(model, undefined);
    assert.deepEqual(inputs, [{ name: 'named', content: 'named content' }]);
    return 'answer';
  } };
  assert.equal(await run([...read, '--codex'], request), 'answer');
  assert.equal(calls, 1);
  await assert.rejects(run([...read, '--codex'], { cwd: project, env, interactive: true }),
    /requires a transport that refuses redirects/);
});

test('real Linux Codex profiles isolate staged inputs, transport credentials and a local listener', async t => {
  const { nativeCodex, withCodexSandbox } = await import(pathToFileURL(path.join(project, installed.codex, '../codex.mjs')));
  await assert.rejects(nativeCodex(path.join(TEST_TMP, 'no-bin')), /isolation is unavailable/);
  if (process.platform !== 'linux') return t.skip('Linux-only Codex profile');
  const binary = await nativeCodex(process.env.PATH).catch(() => null);
  if (!binary) return t.skip('native Codex CLI unavailable');
  let connections = 0;
  const server = net.createServer(socket => { connections++; socket.end('listener\n'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const listener = server.address().port;
  const connect = ['bash', '-c', 'IFS= read -r line < /dev/tcp/127.0.0.1/"$1" && printf "%s" "$line"', 'bash', String(listener)];
  const credential = 'synthetic auth fixture';
  try {
    await withCodexSandbox(binary, credential, [{ name: 'named', content: 'named content' }], async ({ launch, tools, files, authFile }) => {
      const shell = args => launch([binary, ...tools(args)]);
      const cat = '/usr/bin/cat';
      const unnamed = path.join(project, 'unnamed');
      assert.equal(await shell([cat, files[0].file]), 'named content');
      await assert.rejects(shell([cat, unnamed]), /isolation is unavailable/);
      await assert.rejects(launch([cat, unnamed]), /isolation is unavailable/);
      assert.equal(await launch([cat, authFile]), credential);
      await assert.rejects(shell([cat, authFile]), /isolation is unavailable/);
      assert.equal(await launch(connect), 'listener');
      await assert.rejects(shell(connect), /isolation is unavailable/);
      assert.equal(connections, 1);
    }, { scratch: TEST_TMP });
  } finally {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});
