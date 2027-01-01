import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { runEnv } from '../src/archon.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { buildRelease } from '../src/build.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { readModelSet, resolveModels } from '../src/models.mjs';
import { toolPath } from '../src/tools.mjs';
import { git, readJson, writeFile, writeJson } from '../src/util.mjs';
import { guideText } from './guide-text.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { saveSetup, sealRelease } from './release-fixture.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
const GOLDEN = path.join(FIXTURE, 'golden');
const HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));
process.env.HB_HOME = HOME;

const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const DS = { provider: 'claude', model: 'deepseek-flash', effort: 'high' };
const OPUS = { provider: 'claude', model: 'opus', effort: 'high' };
const FLOW_NODES = ['plan', 'build', 'review', 'review-security'];
const every = (pick) => ({ 'fixture-flow': Object.fromEntries(FLOW_NODES.map((n) => [n, pick])), 'fixture-bash': {} });
const KEY_MISSING = 'DEEPSEEK_API_KEY is not set; this release runs every AI step on DeepSeek. Set it in your environment, not in a file';
const MIXED = 'workflow-models.yaml: a release runs every AI step on DeepSeek or none, because hb run points the whole Archon process at DeepSeek;';
const MODEL_VARS = ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'];
const CREDENTIALS = ['ANTHROPIC_API_KEY', 'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];

// A copy of the fixture project; modelSet undefined leaves harness.json without the key.
function project({ modelSet, agents, models } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'deepseek-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  const m = readJson(path.join(dir, 'harness.json'));
  if (modelSet !== undefined) m.modelSet = modelSet;
  if (agents) m.agents = agents;
  writeJson(path.join(dir, 'harness.json'), m);
  if (models !== undefined) writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}

const build = (dir) => buildRelease(dir, { outDir: path.join(dir, 'out') });
const releaseOf = (rel) => readJson(path.join(rel, 'release.json'));
const flowOf = (rel) => read(path.join(rel, 'archon/hornbook/fixture-flow/fixture-flow.yaml'));

test("deepseek-only puts every AI step of this repository's workflows on claude/deepseek-flash", async () => {
  const manifest = loadManifest(REPO);
  const dir = path.join(REPO, 'components/workflows');
  const workflows = Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
  const models = resolveModels(readModelSet('deepseek-only'), workflows, manifest.archon, manifest.agents);
  // The set gives no effort, so every pick takes this repository's archon effort, except the groom synthesis, whose
  // workflow source hints medium (hb_effort).
  const expected = (step) => ({ ...DS, effort: step === 'hornbook-groom.synthesize' ? 'medium' : manifest.archon.effort });
  assert.ok(Object.keys(models['hornbook-groom']).includes('draft'));
  for (const [w, nodes] of Object.entries(models)) for (const [n, got] of Object.entries(nodes)) assert.deepEqual(got, expected(`${w}.${n}`), `${w}.${n}`);
  await build(project({ modelSet: 'deepseek-only', agents: ['claude'] }));
});

test('a deepseek-only build maps every fixture step to claude/deepseek-flash, renders no step cap and changes only the model', async () => {
  const ds = await build(project({ modelSet: 'deepseek-only' }));
  const rel = releaseOf(ds.dir);
  assert.deepEqual(rel.archon.models, every(DS));
  assert.deepEqual(rel.archon.providers, ['claude']);
  assert.equal(rel.archon.modelSource, 'set:deepseek-only');
  const claude = await build(project({ modelSet: 'claude-only' }));
  const expected = flowOf(claude.dir)
    .replaceAll('model: "opus"', 'model: "deepseek-flash"')
    .replace(/^ *maxBudgetUsd: .*\n/gm, '');
  assert.notEqual(expected, flowOf(claude.dir));
  assert.equal(flowOf(ds.dir), expected);
});

test('a release that mixes DeepSeek with other steps is refused naming both groups', async () => {
  await assert.rejects(build(project({ models: 'default: claude/opus\nreview: claude/deepseek-flash\n' })), {
    message: `${MIXED} on DeepSeek: fixture-flow.review; not on DeepSeek: fixture-flow.plan, fixture-flow.build, fixture-flow.review-security`,
  });
  await assert.rejects(build(project({ models: 'default: claude/deepseek-flash\nreview: codex/gpt-6.1-sol\n' })), {
    message: `${MIXED} on DeepSeek: fixture-flow.plan, fixture-flow.build, fixture-flow.review-security; not on DeepSeek: fixture-flow.review`,
  });
  await build(project({ models: 'default: claude/deepseek-v4-pro\nreview: claude/deepseek-flash\n' }));
});

const dsRelease = { archon: { provider: 'claude', models: { 'hornbook-groom': { draft: DS, synthesize: DS } } } };
const opusRelease = { archon: { provider: 'claude', models: { 'hornbook-groom': { draft: OPUS, synthesize: OPUS } } } };

test('runEnv points a DeepSeek release at DeepSeek with the trimmed key and no Anthropic credential', () => {
  const env = {
    PATH: '/bin', DEEPSEEK_API_KEY: '  ds-made-up  ', ANTHROPIC_BASE_URL: 'https://example.invalid', ANTHROPIC_AUTH_TOKEN: 'other',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'opus', CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet',
    ANTHROPIC_API_KEY: 'a', CLAUDE_API_KEY: 'b', CLAUDE_CODE_OAUTH_TOKEN: 'c',
  };
  const before = structuredClone(env);
  const got = runEnv(dsRelease, env);
  assert.notEqual(got, env);
  assert.deepEqual(env, before);
  assert.deepEqual(got, {
    PATH: '/bin', DEEPSEEK_API_KEY: '  ds-made-up  ', ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: 'ds-made-up',
    ...Object.fromEntries(MODEL_VARS.map((k) => [k, 'deepseek-flash'])),
  });
});

test('runEnv refuses a DeepSeek release without the key and leaves other releases alone', () => {
  const env = { ANTHROPIC_API_KEY: 'anthropic-made-up', OTHER: 'other-made-up' };
  for (const key of [undefined, '', '   ']) {
    const e = key === undefined ? env : { ...env, DEEPSEEK_API_KEY: key };
    assert.throws(() => runEnv(dsRelease, e), (err) => {
      assert.equal(err.message, KEY_MISSING);
      for (const v of Object.values(e)) if (v.trim()) assert.ok(!err.message.includes(v), v);
      return true;
    }, JSON.stringify(key));
  }
  assert.equal(runEnv(opusRelease, env), env);
  assert.equal(runEnv({ archon: { provider: 'claude' } }, env), env);
});

// A project with one active release, a git repository without origin, and a fake Archon under a temporary HB_HOME.
const platform = `${process.platform}-${process.arch}`;
const archonTool = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
function setup(archon) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'deepseek-run-'));
  process.env.HB_HOME = path.join(root, 'home');
  const p = path.join(root, 'p');
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/releases/test/release.json'), { id: 'test', gates: {}, tools: { archon: archonTool }, archon });
  sealRelease(path.join(p, '.harness/releases/test'));
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  git(p, 'init', '-q');
  saveSetup(p);
  const tool = toolPath('archon', archonTool);
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  placeStandIn(tool);
  return { root, p };
}

// The linked node binary runs this before its "script": argv[1] is the resolved path of `workflow`, argv[2] its subcommand.
// It never writes a credential value; the token is reported only as two booleans.
const SHIM = `const fs = require('fs'), path = require('path');
const dir = __dirname, [cmd, sub] = [path.basename(process.argv[1] ?? ''), process.argv[2]];
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify([cmd, sub]) + '\\n');
if (cmd === 'workflow' && sub === 'runs') process.stdout.write('{"runs":[]}');
if (cmd === 'workflow' && sub === 'run') {
  const e = process.env, keys = ${JSON.stringify(['ANTHROPIC_BASE_URL', ...MODEL_VARS, ...CREDENTIALS, 'HB_READONLY'])};
  const out = Object.fromEntries(keys.map((k) => [k, e[k]]));
  out.tokenSet = Boolean(e.ANTHROPIC_AUTH_TOKEN);
  out.tokenMatches = e.ANTHROPIC_AUTH_TOKEN === (e.DEEPSEEK_API_KEY ?? '').trim();
  fs.writeFileSync(path.join(dir, 'env.json'), JSON.stringify(out));
}
process.exit(0);
`;

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? filesUnder(path.join(dir, d.name)) : [path.join(dir, d.name)]));
}

test('hb run gives the fake Archon the DeepSeek environment, stops without the key, and writes no copy of it', async () => {
  const vars = ['NODE_OPTIONS', 'HB_HOME', 'DEEPSEEK_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'HB_CLAUDE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', ...MODEL_VARS, ...CREDENTIALS];
  const previous = Object.fromEntries(vars.map((k) => [k, process.env[k]]));
  const sentinel = `  sk-dh95-sentinel-${process.pid}  `;
  const run = async (archon) => {
    const s = setup(archon);
    writeFile(path.join(s.root, 'shim.cjs'), SHIM);
    process.env.NODE_OPTIONS = `--require="${path.join(s.root, 'shim.cjs').replaceAll('\\', '/')}"`;
    const calls = path.join(s.root, 'calls.jsonl');
    const envFile = path.join(s.root, 'env.json');
    let error = null;
    await runWorkflow(s.p, 'hornbook-groom', 'x', {}).catch((e) => { error = e; });
    return { ...s, error, calls: fs.existsSync(calls) ? read(calls).trim().split('\n').map((l) => JSON.parse(l)) : null, env: fs.existsSync(envFile) ? readJson(envFile) : null };
  };
  try {
    for (const k of ['HB_CLAUDE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', ...MODEL_VARS, 'ANTHROPIC_AUTH_TOKEN']) delete process.env[k];
    Object.assign(process.env, { ANTHROPIC_API_KEY: 'anthropic-made-up', CLAUDE_API_KEY: 'claude-made-up', CLAUDE_CODE_OAUTH_TOKEN: 'oauth-made-up', ANTHROPIC_BASE_URL: 'https://example.invalid' });

    delete process.env.DEEPSEEK_API_KEY;
    const missing = await run(dsRelease.archon);
    assert.equal(missing.error?.message, KEY_MISSING);
    assert.equal(missing.calls, null);

    process.env.DEEPSEEK_API_KEY = sentinel;
    const ds = await run(dsRelease.archon);
    assert.match(ds.error?.message ?? '', /cannot tell which run this was/);
    assert.deepEqual(ds.calls, [['workflow', 'status'], ['workflow', 'runs'], ['workflow', 'run'], ['workflow', 'runs']]);
    assert.ok(ds.env, 'the fake Archon wrote env.json');
    assert.deepEqual(ds.env, {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ...Object.fromEntries(MODEL_VARS.map((k) => [k, 'deepseek-flash'])),
      HB_READONLY: '1', tokenSet: true, tokenMatches: true,
    });

    const opus = await run(opusRelease.archon);
    assert.match(opus.error?.message ?? '', /cannot tell which run this was/);
    assert.deepEqual(opus.env, {
      ANTHROPIC_BASE_URL: 'https://example.invalid', ANTHROPIC_API_KEY: 'anthropic-made-up', CLAUDE_API_KEY: 'claude-made-up', CLAUDE_CODE_OAUTH_TOKEN: 'oauth-made-up',
      HB_READONLY: '1', tokenSet: false, tokenMatches: false,
    });

    for (const r of [ds, opus]) {
      const files = [...filesUnder(r.p), ...['calls.jsonl', 'env.json'].map((f) => path.join(r.root, f))];
      assert.ok(files.some((f) => path.basename(f).startsWith('last-run-')), 'the run log is scanned');
      for (const f of files) {
        const text = fs.readFileSync(f, 'latin1');
        assert.ok(!text.includes(sentinel) && !text.includes(sentinel.trim()), f);
      }
    }
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('the guide and README document deepseek-only', () => {
  const text = (f) => read(path.join(REPO, f)).replace(/\s+/g, ' ');
  const guide = guideText().replace(/\s+/g, ' ');
  for (const [f, t] of [['docs/guide.md', guide], ['docs/readme-reference.md', text('docs/readme-reference.md')]]) {
    for (const phrase of [/`deepseek-only`/, /`claude\/deepseek-flash`/, /`DEEPSEEK_API_KEY`/, /in your environment, not in a file/, /`hb run` stops/,
      /`hb run` points the whole Archon process at `https:\/\/api\.deepseek\.com\/anthropic`/, /cannot mix DeepSeek with other steps/,
      /[Rr]uns started from `hb serve` are not covered/, /Claude plugins, hooks and skills still load/]) {
      assert.match(t, phrase, `${f}: ${phrase}`);
    }
  }
  assert.match(guide, /The `mix` set \(`model-sets\/mix\.yaml`\):/);
  assert.doesNotMatch(guide, /This project's file/);
});
