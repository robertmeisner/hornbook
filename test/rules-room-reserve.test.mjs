// DH-2911: a harness keeps room free for the rules of its projects (policy.reserveBytes), a project chooses whether rules that
// do not fit stop the build (policy.overflow) and how much of the start text the backlog summary keeps (policy.summary), and the
// build, hb validate --domain and hb doctor show who uses the room and where each left-out rule stands.
// Offline: a made-up policy and lines of exact sizes, built in process; only the hook case starts a program.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { POLICY_PARTS_FILE, buildRelease, dryRunBuild, policyCore } from '../src/build.mjs';
import { doctor } from '../src/doctor.mjs';
import { validateDomain } from '../src/domain-validate.mjs';
import { statePath } from '../src/names.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.HB_HOME = path.join(TEST_TMP, 'home');
const POLICY = '# Fixture policy\n\n- One: first.\n\n## Further rules\n\n- Two: second.\n';
const BASE = policyCore(POLICY).total;
const ROOM = 8500;
// A rule that takes exactly n bytes of the start text: its own bytes plus two.
const rule = (n, start = '') => start.padEnd(n - 2, 'x');

const components = {
  core: { kind: 'plugin', source: { type: 'local', path: path.join(ROOT, 'components/core') } },
  policy: { kind: 'policy', source: { type: 'local', path: 'policy' } },
};

let count = 0;
const folder = (manifest) => {
  const dir = path.join(TEST_TMP, `case${++count}`);
  // A local component lies inside the folder that declares it.
  fs.mkdirSync(path.join(dir, 'policy'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'policy/policy.md'), POLICY);
  fs.writeFileSync(path.join(dir, 'hornbook.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 2));
  return dir;
};
const harness = (policy, more) => folder({ name: 'shop', version: '1.2.0', agents: ['claude'], components, policy, ...more });
const project = (policy, base, more) => (base
  ? folder({ name: 'my-shop', version: '1.0.0', extends: `../${path.basename(base)}`, policy, ...more })
  : folder({ name: 'my-shop', version: '1.0.0', agents: ['claude'], components, policy, ...more }));

const checkDomain = async (dir) => {
  execFileSync('git', ['init', '-q', dir], { stdio: 'pipe', windowsHide: true });
  const { ok, results } = await validateDomain(dir, { checkRelease: async () => ({ ok: true }) });
  return { ok, build: results.find((r) => r.name === 'build'), rules: results.find((r) => r.name === 'startup rules') };
};
// The release where a project runs it, so hb doctor reads it.
const activate = (dir, built) => {
  fs.cpSync(built.dir, statePath(dir, 'releases', built.id), { recursive: true });
  writeJson(statePath(dir, 'active.json'), { release: built.id, history: [] });
};
// What the build printed on stderr since the last look.
const warnings = (t) => {
  const { mock } = t.mock.method(console, 'error', () => {});
  return () => { const said = mock.calls.map((c) => c.arguments[0]); mock.resetCalls(); return said; };
};
const planOf = (built) => readJson(path.join(built.dir, 'claude/hb-core', POLICY_PARTS_FILE));

test('criterion 1: a harness that leaves less than its reserve fails the domain check with the bytes too many', async () => {
  const leaving = (left) => harness({ reserveBytes: 800, append: [rule(ROOM - BASE - left)] });
  const short = await checkDomain(leaving(799));
  assert.deepEqual([short.ok, short.rules?.ok], [false, false], JSON.stringify(short));
  assert.match(short.rules.detail, /\b1 byte too many\b/);
  assert.match(short.rules.detail, /policy\.reserveBytes/);
  const enough = await checkDomain(leaving(800));
  assert.deepEqual([enough.ok, enough.rules.ok], [true, true], enough.rules.detail);
  // Only the domain check looks at the reserve: a project that fills the room of its harness still builds.
  const filled = await buildRelease(project({ append: [rule(700)] }, leaving(799)));
  assert.equal(filled.startupRules?.left, 99);
});

test('criterion 2: a setting that cannot work is refused by its name and its layer', async () => {
  const cases = [
    [{ reserveBytes: 8501 }, 'policy.reserveBytes'], [{ reserveBytes: -1 }, 'policy.reserveBytes'], [{ reserveBytes: 1.5 }, 'policy.reserveBytes'],
    [{ reserveBytes: '800' }, 'policy.reserveBytes'], [{ overflow: 'fail' }, 'policy.overflow'], [{ overflow: null }, 'policy.overflow'],
    [{ summary: 'none' }, 'policy.summary'], [{ reserveByte: 800 }, 'policy.reserveByte is not a setting'], ['stop', 'policy must be an object'],
  ];
  for (const [policy, named] of cases) {
    const own = project(policy);
    await assert.rejects(buildRelease(own), (e) => e.message.startsWith('hornbook.json: ') && e.message.includes(named), JSON.stringify(policy));
    const base = harness(policy);
    await assert.rejects(buildRelease(project({}, base)), (e) => e.message.includes(base) && e.message.includes(named), `inherited ${JSON.stringify(policy)}`);
  }
  const unreachable = await checkDomain(harness({ reserveBytes: 8500 }));
  assert.deepEqual([unreachable.ok, unreachable.rules.ok], [false, false]);
  assert.match(unreachable.rules.detail, /policy\.reserveBytes 8,500 cannot be reached: the base alone uses /);
});

test('criterion 3: overflow stop refuses a build that leaves a rule out, before a release is written', async (t) => {
  const said = warnings(t);
  const room = ROOM - BASE;
  const built = await buildRelease(project({ overflow: 'stop', append: [rule(room)] }));
  assert.deepEqual([built.startupRules?.used, built.startupRules?.leftOut, planOf(built).omitted], [ROOM, [], 0]);
  assert.deepEqual(said(), [], 'an exact fit prints nothing');

  const twoByte = 'é'.repeat(room - 100);
  assert.ok(BASE + twoByte.length + 2 < ROOM, 'too long only in bytes');
  const cases = [
    ['one byte', [rule(room + 1)], 1, 1],
    ['two-byte letters', [twoByte], room - 198, 1],
    ['several rules', [rule(room - 400), rule(300), rule(300)], 200, 2],
  ];
  for (const [name, append, over, out] of cases) {
    const dir = project({ overflow: 'stop', append });
    writeJson(statePath(dir, 'active.json'), { release: 'my-shop-0.9.0', history: [] });
    const active = fs.readFileSync(statePath(dir, 'active.json'), 'utf8');
    await assert.rejects(buildRelease(dir), (e) => {
      const tooMany = `${over.toLocaleString('en-US')} byte${over === 1 ? '' : 's'} too many`;
      for (const part of [tooMany, `last ${out} of ${append.length}`, 'policy.overflow', 'nothing was built', 'shorten policy.append', 'AGENTS.md']) assert.ok(e.message.includes(part), `${name}: ${part}: ${e.message}`);
      assert.doesNotMatch(e.message, /xxxx|éé/, 'no rule text');
      return true;
    });
    await assert.rejects(dryRunBuild(dir), /policy\.overflow/);
    const folders = fs.existsSync(statePath(dir, 'build')) ? fs.readdirSync(statePath(dir, 'build')) : [];
    assert.deepEqual(folders, [], `${name}: no release folder`);
    assert.equal(fs.readFileSync(statePath(dir, 'active.json'), 'utf8'), active);

    const recovered = await buildRelease(dir, { recovery: true, outDir: path.join(TEST_TMP, `recovered${count}`) });
    assert.equal(planOf(recovered).omitted, out, 'a recovery rebuild never stops');
    const codex = await buildRelease(project({ overflow: 'stop', append }, null, { agents: ['codex'] }));
    assert.equal(codex.startupRules, undefined, 'a build for Codex alone has no start text and never stops');
    assert.deepEqual(said(), []);

    const warned = await buildRelease(project({ overflow: 'warn', append }));
    assert.equal(planOf(warned).omitted, out);
    assert.equal(said().length, 1, `${name}: one warning`);
  }
});

test('criterion 4: the build, hb doctor and the domain check show the same shares', async () => {
  const shop = harness({ append: [rule(300), rule(200)] });
  const top = folder({ name: 'shop-top', version: '2.0.0', extends: `../${path.basename(shop)}`, policy: { append: [rule(100)] } });
  const dir = project({ append: [rule(1000)] }, top, { designReferences: ['art'] });
  const built = await buildRelease(dir);
  const core = fs.statSync(path.join(built.dir, 'claude/hb-core/policy-core.md')).size;
  const { base, ...shares } = built.startupRules ?? {};
  assert.deepEqual(shares, { room: ROOM, used: core, harness: 600, project: 1000, left: ROOM - core, over: 0, summary: 1500, leftOut: [] });
  assert.ok(base > BASE, 'the line hb adds for designReferences counts for the base');
  assert.equal(base + shares.harness + shares.project, core, 'the shares add up to the bytes used');
  activate(dir, built);
  assert.deepEqual(doctor(dir).startupRules, built.startupRules);

  const { rules } = await checkDomain(top);
  const n = (x) => x.toLocaleString('en-US');
  assert.ok(rules.detail.includes(`base ${n(BASE)}, harness 600, project 0`), rules.detail);
  assert.ok(rules.detail.includes('1,500 bytes kept for the backlog summary'), rules.detail);

  // A release built before the shares were recorded is shown as before.
  const record = statePath(dir, 'releases', built.id, 'release.json');
  const { startupRules, ...older } = readJson(record);
  assert.deepEqual(startupRules, built.startupRules);
  writeJson(record, older);
  assert.equal(doctor(dir).startupRules, undefined);
});

test('criterion 5: each left-out rule is named by its file and line, two rules with the same text apart', async (t) => {
  const said = warnings(t);
  const twin = rule(400, '- Twin "rule" [one], {two}: ');
  const line = JSON.stringify(twin);
  // Written by hand, so the expected line numbers are plain: the escapes, brackets and the other "append" must not mislead the count.
  const shop = folder(['{', '  "name": "shop", "version": "1.2.0", "agents": ["claude"],', '  "notes": { "append": ["not a rule"], "policy": { "append": ["nor this"] } },',
    `  "components": ${JSON.stringify(components)},`, '  "policy": { "append": [', `    ${JSON.stringify(rule(ROOM - BASE - 300))},`, '', `    ${line}`, '  ] }', '}'].join('\n'));
  const dir = folder(['{', '  "name": "my-shop",', '  "version": "1.0.0",', `  "extends": "../${path.basename(shop)}",`, '  "designReferences": ["art"],',
    '  "policy": {', '    "overflow": "warn",', `    "append": [${line},`, `      "short", ${line}]`, '  }', '}'].join('\r\n'));
  const expected = ['hornbook.json of shop 1.2.0 line 8', 'hornbook.json line 8', 'hornbook.json line 9', 'hornbook.json line 9', 'the setting designReferences'];
  const built = await buildRelease(dir);
  assert.deepEqual(built.startupRules?.leftOut, expected);
  activate(dir, built);
  const warning = doctor(dir).warnings.find((w) => w.includes('appended policy line'));
  const [printed, ...more] = said();
  assert.deepEqual(more, []);
  for (const text of [printed, warning]) {
    assert.ok(text.includes(expected.join(', ')), text);
    assert.ok(!text.includes(TEST_TMP) && !text.includes('Twin') && !text.includes('short"'), text);
  }

  // DH-2937: the line about Git LFS pointers is named by the setting the project has.
  for (const [lfs, setting] of [[{ needs: ['clips/*.mp4'] }, 'lfs.needs'], [{ runs: 'pointers' }, 'lfs.runs']]) {
    const { startupRules: full } = await buildRelease(project({ append: [rule(ROOM - BASE - 300)] }, null, { lfs }));
    assert.deepEqual(full.leftOut, [`the setting ${setting}`]);
  }

  const nameless = folder({ agents: ['claude'], components, policy: { append: [rule(ROOM)] } });
  const { startupRules } = await buildRelease(project({}, nameless));
  assert.match(startupRules.leftOut.join(), /^hornbook\.json of the shared harness line \d+$/);
});

test('criterion 6: with the short summary the hook prints the whole plan of 9,500 bytes and the closing line of the summary', async () => {
  const append = [rule(1000), rule(9500 - BASE - 1000)];
  const run = async (policy) => {
    const built = await buildRelease(project(policy));
    const dir = path.join(TEST_TMP, `session${++count}`);
    const backlog = Array.from({ length: 40 }, (_, i) => `${i} ${'t'.repeat(100)}`).join('\n');
    fs.mkdirSync(path.join(dir, '.hornbook/bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.hornbook/bin/task.mjs'), `process.stdout.write(${JSON.stringify(`${backlog}\n`)});\n`);
    const { HB_READONLY: ignored, ...env } = process.env;
    const res = spawnSync(process.execPath, [path.join(built.dir, 'claude/hb-core/hooks/session-start.mjs')], { encoding: 'utf8', windowsHide: true, env: { ...env, CLAUDE_PROJECT_DIR: dir } });
    assert.equal(res.status, 0, res.stderr);
    return { built, plan: planOf(built), out: JSON.parse(res.stdout).hookSpecificOutput.additionalContext };
  };
  const short = await run({ summary: 'short', append });
  assert.deepEqual([short.plan.omitted, Buffer.byteLength(short.plan.text), short.built.startupRules?.room, short.built.startupRules?.summary], [0, 9500, 9500, 500]);
  assert.ok(short.out.startsWith(short.plan.text) && append.every((line) => short.out.includes(line)));
  assert.match(short.out, /Backlog summary only; run hb brief[^\n]*$/);
  assert.ok(Buffer.byteLength(short.out) <= 10000, `${Buffer.byteLength(short.out)} bytes`);
  const full = await run({ append });
  assert.equal(full.plan.omitted, 1);
  assert.ok(!full.out.includes(append[1]));
});

test('criterion 7: a project takes over the overflow choice of its harness and can change it', async () => {
  const shop = harness({ overflow: 'stop', summary: 'short', append: [rule(100)] });
  const append = [rule(9500 - BASE)];
  await assert.rejects(buildRelease(project({ append }, shop)), (e) => {
    for (const part of ['hornbook.json of shop 1.2.0 sets policy.overflow to stop', '"overflow": "warn"', 'hornbook.json line ']) assert.ok(e.message.includes(part), `${part}: ${e.message}`);
    assert.ok(!e.message.includes(TEST_TMP), e.message);
    return true;
  });
  const built = await buildRelease(project({ overflow: 'warn', append }, shop));
  assert.deepEqual([built.startupRules.room, built.startupRules.over, built.startupRules.leftOut.length], [9500, 100, 1], 'the other setting is still inherited');
});
