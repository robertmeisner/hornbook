import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { buildRelease } from '../src/build.mjs';
import { statePath, workflowLayout } from '../src/names.mjs';
import { toolPath } from '../src/tools.mjs';
import { readJson, run, writeJson } from '../src/util.mjs';
import { validateRelease } from '../src/validate.mjs';
import { placeStandIn, requireShim } from './stand-in-binary.mjs';

const PLATFORM = `${process.platform}-${process.arch}`;
const EXE = path.basename(process.execPath);

const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
const GOLDEN = path.join(FIXTURE, 'golden');
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

const TMP_VARS = ['TEMP', 'TMP', 'TMPDIR'];

// validateRelease makes its disposable project in os.tmpdir(), so each call gets a fresh folder under TEST_TMP.
async function validate(releaseDir, runCommand, options) {
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'os-tmp-'));
  const previous = Object.fromEntries(TMP_VARS.map((v) => [v, process.env[v]]));
  try {
    for (const v of TMP_VARS) process.env[v] = tmp;
    assert.equal(os.tmpdir(), tmp);
    return await validateRelease(releaseDir, runCommand, options);
  } finally {
    for (const [v, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[v];
      else process.env[v] = value;
    }
    assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.startsWith('hb-validate-')), []);
  }
}

async function built() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  return (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
}

// A release whose default provider is codex and whose step mapping runs on claude. It names the mapped provider only in
// archon.models, not in archon.providers, as a release built from a model set or an older builder does.
async function builtWithMappedProvider() {
  const rel = await built();
  const file = path.join(rel, 'release.json');
  writeJson(file, {
    ...readJson(file),
    tools: { archon: { version: '0.14.0', bin: { [PLATFORM]: EXE } } },
    archon: { provider: 'codex', model: 'gpt-x', effort: 'high', models: { 'fixture-flow': { draft: { provider: 'claude', model: 'x' } } } },
  });
  return rel;
}

// A provider receipt and the executable it records, laid out as Archon installs them: the receipt under
// plugins/installed/coleam00/Archon/plugins and the verified executable beside the receipt tree at plugins/<name>.
function installProvider(base, id, version = '0.14.0') {
  const plugins = path.join(base, PROVIDER_RECEIPTS[0]);
  const exe = path.join(plugins, `archon-provider-${id}`);
  fs.mkdirSync(plugins, { recursive: true });
  fs.writeFileSync(exe, `provider ${id}\n`);
  const dir = path.join(base, ...PROVIDER_RECEIPTS, `provider-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'receipt.json'), {
    schemaVersion: 1, tag: `v${version}`,
    manifest: { schemaVersion: 1, name: `provider-${id}`, executable: `archon-provider-${id}`, kind: 'provider' },
    files: [{ path: `archon-provider-${id}`, sha256: createHash('sha256').update(fs.readFileSync(exe)).digest('hex') }],
    descriptor: { id, protocol: 3 },
  });
}

// A stand-in engine that answers as Archon does for providers it cannot find: it names each missing one and fails. It
// requires the receipt and each of its files, hash-checked in the throwaway home, and records what it found there.
const ENGINE = `const fs = require('fs'), path = require('path'), crypto = require('crypto');
const parts = process.execPath.split(path.sep);
if (parts.includes('tools') && parts.includes('archon')) {
  const home = process.env.ARCHON_HOME ?? '';
  const wanted = (process.env.VALIDATE_PROVIDERS ?? '').split(',').filter(Boolean);
  const problems = [], seeded = [];
  for (const id of wanted) {
    let receipt = null;
    try { receipt = JSON.parse(fs.readFileSync(path.join(home, ...${JSON.stringify(PROVIDER_RECEIPTS)}, 'provider-' + id, 'receipt.json'), 'utf8')); } catch {}
    const files = receipt?.files ?? [];
    const ok = files.length > 0 && files.every((f) => {
      try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(home, ${JSON.stringify(PROVIDER_RECEIPTS[0])}, f.path))).digest('hex') === f.sha256; } catch { return false; }
    });
    if (ok) seeded.push(id); else problems.push("Provider '" + id + "' is not installed. Add it with: archon provider add " + id);
  }
  if (process.env.VALIDATE_EVIDENCE) fs.appendFileSync(process.env.VALIDATE_EVIDENCE, JSON.stringify({ seeded, argv: process.argv.slice(2) }) + '\\n');
  if (problems.length) { fs.writeSync(2, problems.join('\\n') + '\\n'); process.exit(1); }
  if (process.argv.includes('--json')) {
    const dir = path.join(process.argv[process.argv.indexOf('--cwd') + 1], '.archon/workflows/hornbook');
    const names = fs.readdirSync(dir).filter((name) => fs.existsSync(path.join(dir, name, name + '.yaml')));
    fs.writeSync(1, JSON.stringify({ results: names.map((workflowName) => ({ workflowName, valid: true, issues: [] })) }));
  }
  process.exit(0);
}
`;

// The engine's own answer to a --json call for all workflows, copied from the pinned Archon 0.20.2: an error makes a
// workflow invalid and the exit status 1, a warning leaves it valid and the status 0. `issues` maps a name to its issues.
function engineAnswer(cwd, names, issues = {}) {
  const results = names.map((workflowName) => {
    const own = issues[workflowName] ?? [];
    return { workflowName, valid: !own.some((i) => i.level === 'error'), issues: own };
  });
  const invalid = results.filter((r) => !r.valid).length;
  const summary = { total: results.length, valid: results.length - invalid, errors: invalid, warnings: results.filter((r) => r.valid && r.issues.length).length };
  return { ok: !invalid, status: invalid ? 1 : 0, stdout: JSON.stringify({ source: cwd, results, summary }), stderr: '' };
}
const allArgs = (cwd) => ['validate', 'workflows', '--cwd', cwd, '--workflow-source', cwd, '--json'];
const oneArgs = (name, cwd) => ['validate', 'workflows', name, '--cwd', cwd, '--workflow-source', cwd];

// A release with one provider profile per id, and an engine tool that only the fake runner answers for.
async function builtWithProfiles(allowed, version) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'profiles-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  const manifest = path.join(dir, 'harness.json');
  const profiles = Object.fromEntries(allowed.map((id) => [id, {
    mapping: { default: `claude/${id} high` }, accounts: { claude: { claudeConfigDir: path.join(dir, id) } },
  }]));
  writeJson(manifest, { ...readJson(manifest), providerProfiles: { profiles, allowed } });
  const rel = (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  const tool = { version, bin: { [PLATFORM]: EXE } };
  const bin = toolPath('archon', tool);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, 'stand-in');
  const file = path.join(rel, 'release.json');
  const release = readJson(file);
  writeJson(file, { ...release, tools: { archon: tool } });
  const base = Object.keys(release.gates);
  const variants = release.providerProfiles.profiles.flatMap(({ id, variants }) => Object.keys(variants).map((name) => `${id}/${name}`));
  return { rel, bin, base, variants, names: ['install and verify', ...[...base, ...variants].map((label) => `archon validate ${label}`)] };
}
const isCopy = (dir) => path.basename(dir).startsWith('hb-validate-variant-');

const before = Object.fromEntries(TMP_VARS.map((v) => [v, process.env[v]]));
const restored = () => assert.deepEqual(Object.fromEntries(TMP_VARS.map((v) => [v, process.env[v]])), before);

test('a release that pins no Archon tool fails validation saying so', async () => {
  const { ok, results } = await validate(await built());
  restored();
  assert.equal(ok, false);
  assert.ok(results.some((r) => r.name === 'install and verify' && r.ok), JSON.stringify(results));
  assert.deepEqual(results.filter((r) => r.name === 'archon validate'), [
    { name: 'archon validate', ok: false, detail: 'the release pins no Archon tool; add an archon tool component to the manifest' },
  ]);
  assert.ok(!results.some((r) => r.name === 'validation' || r.detail.includes('Cannot read properties')), JSON.stringify(results));
});

test('a release that pins an Archon tool missing from the store reports it is not installed', async () => {
  const rel = await built();
  const file = path.join(rel, 'release.json');
  writeJson(file, { ...readJson(file), tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: 'archon' } } } });
  const { ok, results } = await validate(rel);
  restored();
  assert.equal(ok, false);
  assert.deepEqual(results.filter((r) => r.name.startsWith('archon validate')), [
    { name: 'archon validate', ok: false, detail: 'Archon is not installed; run hb tools' },
  ]);
});

// A runner that cannot start `claude`, as on a PATH without it; everything else runs for real.
const missing = (code, message) => (cmd, args, opts) => (cmd === 'claude'
  ? { ok: false, status: null, stdout: '', stderr: '', error: Object.assign(new Error(message), { code }) }
  : run(cmd, args, opts));

async function builtWithPlugin() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'plugin-project-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'plug', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: {
      sample: { kind: 'plugin', source: { type: 'local', path: 'plugin' } },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(import.meta.dirname, '../components/policy') } },
    },
  });
  writeJson(path.join(dir, 'plugin/.claude-plugin/plugin.json'), { name: 'sample', version: '1.0.0' });
  return (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
}

test('claude missing from the PATH fails every claude step with one named cause', async () => {
  const rel = await builtWithPlugin();
  const { results } = await validate(rel, missing('ENOENT', 'spawn claude ENOENT'));
  restored();
  const steps = results.filter((r) => r.name.startsWith('claude '));
  assert.deepEqual(steps.map((r) => r.name), ['claude plugin validate hb-sample', 'claude session loads plugins and hooks']);
  const cause = 'Claude Code CLI is not installed: claude was not found on the PATH; npm install -g @anthropic-ai/claude-code, or run hb from a shell that has claude on the PATH';
  for (const r of steps) assert.deepEqual([r.ok, r.detail, r.cause], [false, cause, cause]);
  assert.ok(results.filter((r) => !r.name.startsWith('claude ')).every((r) => !r.cause), JSON.stringify(results));
});

test('another start error names the system error and the same advice', async () => {
  const { results } = await validate(await builtWithPlugin(), missing('EACCES', 'spawn claude EACCES'));
  restored();
  const steps = results.filter((r) => r.name.startsWith('claude '));
  assert.equal(steps.length, 2);
  for (const r of steps) assert.equal(r.cause, 'Claude Code CLI is not installed: claude could not be started (spawn claude EACCES); npm install -g @anthropic-ai/claude-code, or run hb from a shell that has claude on the PATH');
});

// DH-1207: the engine offers receipts for the default provider and for the provider a step mapping names. Validation
// seeds both into its throwaway home; seeding only the default left every workflow unvalidatable on its mapped provider.
test('validation seeds the provider a step mapping names, not only the default provider', async () => {
  const base = fs.mkdtempSync(path.join(TEST_TMP, 'engine-home-'));
  for (const id of ['codex', 'claude']) installProvider(base, id);
  const engine = toolPath('archon', { version: '0.14.0', bin: { [PLATFORM]: EXE } });
  fs.mkdirSync(path.dirname(engine), { recursive: true });
  placeStandIn(engine);
  const shim = path.join(base, 'engine-shim.cjs');
  fs.writeFileSync(shim, ENGINE);
  const evidence = path.join(base, 'seeded.jsonl');
  const saved = Object.fromEntries(['ARCHON_HOME', 'NODE_OPTIONS', 'VALIDATE_PROVIDERS', 'VALIDATE_EVIDENCE'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, {
    ARCHON_HOME: base, NODE_OPTIONS: requireShim(shim), VALIDATE_PROVIDERS: 'codex,claude', VALIDATE_EVIDENCE: evidence,
  });
  let result;
  try {
    result = await validate(await builtWithMappedProvider());
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  restored();
  assert.equal(result.ok, true, JSON.stringify(result.results));
  assert.ok(result.results.filter((r) => r.name.startsWith('archon validate')).every((r) => r.ok), JSON.stringify(result.results));
  const seen = fs.readFileSync(evidence, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(seen.length, 1, 'one engine call answers for every workflow');
  for (const { seeded } of seen) assert.deepEqual(seeded, ['codex', 'claude'], JSON.stringify(seen));
});

// DH-1531: the independent checks run up to 4 at a time and report what a one-at-a-time runner reports.
test('plugin and workflow validations overlap, at most 4 at a time, with the sequential results', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'parallel-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  const manifest = readJson(path.join(dir, 'harness.json'));
  for (const name of ['alpha', 'beta', 'gamma']) {
    writeJson(path.join(dir, `plugins/${name}/.claude-plugin/plugin.json`), { name, version: '1.0.0' });
    manifest.components[name] = { kind: 'plugin', source: { type: 'local', path: `plugins/${name}` } };
  }
  writeJson(path.join(dir, 'harness.json'), manifest);
  const rel = (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  const tool = { version: 'dh-1531', bin: { [PLATFORM]: EXE } };
  fs.mkdirSync(path.dirname(toolPath('archon', tool)), { recursive: true });
  fs.writeFileSync(toolPath('archon', tool), 'stand-in: the fake runner never starts it\n');
  const file = path.join(rel, 'release.json');
  const release = readJson(file);
  writeJson(file, { ...release, tools: { archon: tool } });
  assert.ok(release.plugins.length >= 2 && Object.keys(release.gates).length >= 2, JSON.stringify([release.plugins, release.gates]));

  // The engine gives no JSON here, so each workflow is checked alone, after the one call for all.
  // One answer per call, the same for both runners: hb-beta and fixture-flow fail, so failures keep their place too.
  const answer = (cmd, args) => {
    if (args.includes('stream-json')) return { ok: true, status: 0, stdout: JSON.stringify({ subtype: 'init', plugins: [{ source: 'hb-alpha@skills-dir' }] }), stderr: '' };
    const bad = args.some((a) => a.endsWith('hb-beta') || a === 'fixture-flow');
    return { ok: !bad, status: bad ? 1 : 0, stdout: bad ? `rejected ${path.basename(args[2])}` : '', stderr: '' };
  };
  const sequential = await validate(rel, (cmd, args) => answer(cmd, args));

  const events = [];
  let inFlight = 0, most = 0;
  const kind = (cmd, args) => (cmd === 'claude' ? (args[0] === 'plugin' ? 'plugin' : 'session') : 'workflow');
  const concurrent = await validate(rel, async (cmd, args) => {
    const call = { kind: kind(cmd, args), start: events.length };
    events.push(call);
    most = Math.max(most, ++inFlight);
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
    inFlight--;
    call.end = events.length;
    events.push({ ended: call });
    return answer(cmd, args);
  });
  restored();
  const calls = events.filter((e) => e.kind);
  const overlap = (k) => calls.filter((c) => c.kind === k).some((a, i, all) => all.some((b, j) => j !== i && a.start < b.end && b.start < a.end));
  assert.ok(overlap('plugin'), `two plugin validations overlap: ${JSON.stringify(calls)}`);
  assert.ok(overlap('workflow'), `two workflow validations overlap: ${JSON.stringify(calls)}`);
  assert.ok(most <= 4, `at most 4 calls in flight, saw ${most}`);
  assert.deepEqual(concurrent, sequential);
  assert.equal(sequential.ok, false);
});

test('one engine call answers for the release and one for each model choice, and every workflow keeps its result', async (t) => {
  const { rel, bin, base, variants, names } = await builtWithProfiles(['one', 'two'], 'dh-2641');
  assert.deepEqual([base, variants], [['fixture-bash', 'fixture-flow'], ['one/fixture-bash', 'one/fixture-flow', 'two/fixture-bash', 'two/fixture-flow']]);
  const [bash, flow] = base;
  // Runs validation on an engine that answers a call for all workflows with `all` and a single check with `one`.
  // `calls` holds each call as the profile its copy carries ('' for the release) and the workflow asked for, if one.
  const check = async (all, one = () => assert.fail('no single check is expected')) => {
    const calls = [];
    const { ok, results } = await validate(rel, (cmd, args) => {
      assert.equal(cmd, bin);
      const single = !args.includes('--json');
      const cwd = args[args.indexOf('--cwd') + 1];
      assert.deepEqual(args, single ? oneArgs(args[2], cwd) : allArgs(cwd));
      const text = fs.readFileSync(path.join(cwd, workflowLayout(cwd).installed, single ? args[2] : flow, `${single ? args[2] : flow}.yaml`));
      const profile = isCopy(cwd) ? ['one', 'two'].find((id) => fs.readFileSync(path.join(rel, 'provider-profiles', id, `${single ? args[2] : flow}.yaml`)).equals(text)) : '';
      calls.push(single ? `${profile}/${args[2]}` : profile);
      return single ? one(profile, args[2]) : all(profile, cwd);
    });
    restored();
    assert.deepEqual(results.map((r) => r.name), names);
    return { ok, calls, failed: results.filter((r) => !r.ok) };
  };
  const healthy = (cwd, issues) => engineAnswer(cwd, base, issues);
  const pass = { ok: true, status: 0, stdout: '', stderr: '' };

  await t.test('a healthy release takes one call each', async () => {
    assert.deepEqual(await check((_, cwd) => healthy(cwd)), { ok: true, calls: ['', 'one', 'two'], failed: [] });
  });

  const error = { level: 'error', field: 'validation_error', message: "Node 'planted' depends_on unknown node 'nosuchnode'" };
  const warning = { level: 'warning', field: 'parse_warning', message: "Node 'planted': 'maxBudgetUsd' is not supported on this node type (loop)" };
  for (const issue of [error, warning]) {
    await t.test(`a workflow with an ${issue.level} is refused under its own name`, async () => {
      const { ok, calls, failed } = await check((profile, cwd) => healthy(cwd, profile === 'two' ? { [flow]: [issue] } : {}));
      assert.deepEqual([ok, calls], [false, ['', 'one', 'two']]);
      assert.deepEqual(failed, [{ name: `archon validate two/${flow}`, ok: false, detail: `${issue.level.toUpperCase()} [${issue.field}] ${issue.message}` }]);
    });
  }

  // Each answer says too little about profile one, so its workflows are checked alone; the single check of `flow` fails.
  const entry = (more) => JSON.stringify({ results: [{ workflowName: bash, valid: true, issues: [] }, { workflowName: flow, valid: true, issues: [], ...more }] });
  const unusable = {
    'no output': pass,
    'text that is no JSON': { ...pass, stdout: 'all workflows are valid' },
    'JSON without results': { ...pass, stdout: '{"ok":false,"error":"no source"}' },
    'a report without its issues': { ...pass, stdout: entry({ issues: undefined }) },
    'a failure no report explains': { ok: false, status: 1, stdout: entry(), stderr: 'crashed' },
    'a warning no report explains': { ...pass, stdout: entry(), stderr: 'WARN: provider not registered' },
  };
  for (const [name, answer] of Object.entries(unusable)) {
    await t.test(`${name} never passes for a check`, async () => {
      const { ok, calls, failed } = await check((profile, cwd) => (profile === 'one' ? answer : healthy(cwd)),
        (_, workflow) => (workflow === flow ? { ok: false, status: 1, stdout: '', stderr: 'refused alone' } : pass));
      assert.deepEqual([ok, calls], [false, ['', 'one', 'two', `one/${bash}`, `one/${flow}`]]);
      assert.deepEqual(failed, [{ name: `archon validate one/${flow}`, ok: false, detail: 'refused alone' }]);
    });
  }

  await t.test('only the workflow an answer leaves out is checked alone', async () => {
    for (const profile of ['', 'one']) {
      const { ok, calls, failed } = await check((p, cwd) => (p === profile ? engineAnswer(cwd, [bash]) : healthy(cwd)),
        () => ({ ...pass, stdout: 'WARNING [parse_warning] ignored' }));
      assert.deepEqual([ok, calls], [false, ['', 'one', 'two', `${profile}/${flow}`]]);
      assert.deepEqual(failed, [{ name: `archon validate ${profile && `${profile}/`}${flow}`, ok: false, detail: 'WARNING [parse_warning] ignored' }]);
    }
  });
});

// DH-2718: the domain check allows a missing provider hb installs itself; hb upgrade and hb validate <release-dir> never do.
test('a missing provider passes only for a caller that allows it', async () => {
  const { rel, base: [bash, flow] } = await builtWithProfiles(['one'], 'dh-2718');
  const absent = (id) => ({ level: 'warning', field: 'provider', nodeId: 'plan', message: `Provider '${id}' is not installed. Add it with: archon provider add ${id}`, hint: 'Install the provider.' });
  const check = async (issues, options) => {
    const { ok, results } = await validate(rel, (cmd, args) => { const cwd = args[args.indexOf('--cwd') + 1]; return engineAnswer(cwd, [bash, flow], { [flow]: issues }); }, options);
    restored();
    return { ok, detail: results.find((r) => r.name === `archon validate ${flow}`).detail };
  };
  const allow = { allowMissingProvider: true };
  const text = (i) => `${i.level.toUpperCase()} [${i.field}] ${i.message}`;

  assert.deepEqual(await check([absent('codex')]), { ok: false, detail: text(absent('codex')) });
  // The engine warns once for each step, and the result names each provider once.
  const allowed = await check([absent('codex'), absent('codex'), absent('claude')], allow);
  assert.equal(allowed.ok, true, allowed.detail);
  assert.equal(allowed.detail.match(/codex/g).length, 1, allowed.detail);
  assert.match(allowed.detail, /claude.*not checked/);

  const other = { level: 'warning', field: 'parse_warning', message: "Node 'plan': 'maxBudgetUsd' is not supported on this node type (loop)" };
  const elsewhere = { ...absent('codex'), field: 'parse_warning' };
  const refused = { ...absent('codex'), level: 'error' };
  for (const issues of [[absent('codx')], [other], [absent('codex'), other], [elsewhere], [refused]]) {
    for (const options of [undefined, allow]) assert.deepEqual(await check(issues, options), { ok: false, detail: issues.map(text).join('\n') });
  }
});

test('profile validation keeps only active installations and reports each variant', async (t) => {
  const allowed = ['one', 'two', 'three', 'four', 'five', 'six'];
  const { rel, bin, base, variants, names } = await builtWithProfiles(allowed, 'dh-2535');
  const schedule = ['', ...allowed];
  const pass = { ok: true, status: 0, stdout: '', stderr: '' };

  await t.test('out-of-order handoffs preserve private bytes and submission order', async (t) => {
    const held = [], samples = [], calls = [];
    let source, original;
    const run = validate(rel, async (cmd, args, opts) => {
      const cwd = args[3];
      const id = schedule[calls.length];
      calls.push(cwd);
      assert.equal(cmd, bin);
      assert.deepEqual(args, allArgs(cwd));
      assert.equal(opts.allowFail, true);
      assert.equal(path.dirname(opts.env.ARCHON_HOME), os.tmpdir());
      const answer = engineAnswer(cwd, base);
      if (!isCopy(cwd)) {
        source = statePath(cwd, 'ledger.json');
        original = fs.readFileSync(source);
        return answer;
      }
      for (const name of base) {
        const target = path.join(cwd, workflowLayout(cwd).installed, name, name + '.yaml');
        assert.deepEqual(fs.readFileSync(target), fs.readFileSync(path.join(rel, 'provider-profiles', id, name + '.yaml')));
      }
      assert.deepEqual(fs.readFileSync(statePath(cwd, 'ledger.json')), original);
      if (id === allowed[0]) fs.writeFileSync(statePath(cwd, 'ledger.json'), 'private');
      await new Promise((resolve) => held.push({ cwd, resolve }));
      assert.deepEqual(fs.readFileSync(source), original);
      return answer;
    });
    try {
      // Let workers fill every free slot, then finish the newest call first.
      for (let i = 0; i < allowed.length; i++) {
        await new Promise((resolve) => setImmediate(resolve));
        if (!held.length) break;
        const live = fs.readdirSync(os.tmpdir()).filter(isCopy);
        samples.push({ live, active: held.map(({ cwd }) => path.basename(cwd)).sort() });
        held.pop().resolve();
      }
    } finally {
      for (const call of held) call.resolve();
    }
    const { ok, results } = await run;
    const peak = Math.max(...samples.map(({ live }) => live.length));
    t.diagnostic(`peak folders ${peak}, calls ${calls.length}, variants ${variants.length}`);
    assert.equal(ok, true, JSON.stringify(results));
    assert.equal(new Set(calls).size, schedule.length, 'one call for the release and one for each profile, each in its own folder');
    assert.deepEqual(results.map((r) => r.name), names);
    assert.deepEqual(samples.map(({ active }) => active.length), allowed.map((_, i) => Math.min(4, allowed.length - i)));
    assert.equal(peak, 4);
    for (const { live, active } of samples) assert.deepEqual(live.sort(), active);
  });

  // The first profile gets no answer for all its workflows, and then its first workflow fails its single check too.
  for (const failure of ['partial copy', 'exit', 'throw']) {
    await t.test(failure, async (t) => {
      let failures = 0;
      const copy = fs.cpSync;
      if (failure === 'partial copy') t.mock.method(fs, 'cpSync', (src, dest, options) => {
        // The first copy is the first profile's, and the first after the six calls for all is its first workflow's.
        if (isCopy(dest) && [1, allowed.length + 1].includes(++failures)) {
          fs.copyFileSync(path.join(src, 'package.json'), path.join(dest, 'package.json'));
          throw new Error(failure);
        }
        return copy(src, dest, options);
      });
      let seen = 0;
      const { ok, results } = await validate(rel, (cmd, args) => {
        assert.equal(cmd, bin);
        const all = args.includes('--json');
        const cwd = args[args.indexOf('--cwd') + 1];
        assert.deepEqual(args, all ? allArgs(cwd) : oneArgs(args[2], cwd));
        if (failure !== 'partial copy' && isCopy(cwd) && [1, allowed.length + 1].includes(++seen)) {
          if (failure === 'throw') throw new Error(failure);
          return { ok: false, status: 1, stdout: '', stderr: failure };
        }
        return all ? engineAnswer(cwd, base) : pass;
      });
      assert.equal(ok, false);
      assert.deepEqual(results.map((r) => r.name), names);
      assert.deepEqual(results.filter((r) => !r.ok), [{ name: `archon validate ${variants[0]}`, ok: false, detail: failure }]);
    });
  }
});
