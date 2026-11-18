import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { storeDir } from '../src/util.mjs';
import { projectsFile } from '../src/changes.mjs';
import { markOriented, readSession } from '../src/session.mjs';
import { acquireHeavyCheckSync, storeDir as heavyStore } from '../components/workflows/.shared/heavy-checks.mjs';
import { assertStoreSeparate } from '../src/names.mjs';

test('store selection follows the presence of the two names', () => {
  for (const [name, current, old, selected] of [
    ['neither', false, false, '.hornbook'],
    ['current', true, false, '.hornbook'],
    ['old', false, true, '.dev-harness'],
    ['both', true, true, '.hornbook'],
  ]) {
    const home = path.join(TEST_TMP, name);
    fs.mkdirSync(home);
    if (current) fs.mkdirSync(path.join(home, '.hornbook'));
    if (old) fs.mkdirSync(path.join(home, '.dev-harness'));
    const expected = path.join(home, selected);
    assert.equal(storeDir({ HB_HOME: home }), expected);
    assert.equal(heavyStore({ HB_HOME: home }), expected);
    assert.equal(projectsFile({ HB_HOME: home }), path.join(expected, 'projects.json'));
  }
});

test('OS home is used when HB_HOME is unset', () => {
  for (const name of ['neither', 'current', 'old', 'both']) {
    const home = path.join(TEST_TMP, `os-${name}`);
    fs.mkdirSync(home);
    if (name === 'current' || name === 'both') fs.mkdirSync(path.join(home, '.hornbook'));
    if (name === 'old' || name === 'both') fs.mkdirSync(path.join(home, '.dev-harness'));
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.HB_HOME;
    const util = new URL('../src/util.mjs', import.meta.url).href;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `import {storeDir} from ${JSON.stringify(util)}; console.log(storeDir())`], { env, encoding: 'utf8', windowsHide: true });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), path.join(home, name === 'old' ? '.dev-harness' : '.hornbook'));
  }
});

test('the session hook clears the selected store and leaves the other one untouched', () => {
  const proc = path.join(TEST_TMP, 'proc', '200');
  fs.mkdirSync(proc, { recursive: true });
  fs.writeFileSync(path.join(proc, 'cmdline'), 'claude\0');
  fs.writeFileSync(path.join(proc, 'stat'), `200 (claude) ${['S', '1', ...Array(17).fill('0'), '777'].join(' ')} 0 0`);
  const hook = path.resolve(import.meta.dirname, '../components/core/hooks/session-start.mjs');
  const project = path.join(TEST_TMP, 'hook-project');
  fs.mkdirSync(project);
  for (const [label, both] of [['hook-old', false], ['hook-both', true]]) {
    const home = path.join(TEST_TMP, label);
    const old = path.join(home, '.dev-harness', 'sessions', '200-777.json');
    fs.mkdirSync(path.dirname(old), { recursive: true });
    fs.writeFileSync(old, 'old');
    const current = path.join(home, '.hornbook', 'sessions', '200-777.json');
    if (both) { fs.mkdirSync(path.dirname(current), { recursive: true }); fs.writeFileSync(current, 'current'); }
    const env = { ...process.env, HB_HOME: home, CLAUDE_PROJECT_DIR: project, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: path.dirname(proc), HB_PROC_START: '200' };
    const run = spawnSync(process.execPath, [hook, '--forget'], { env, cwd: project, encoding: 'utf8', windowsHide: true });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    assert.equal(fs.existsSync(old), both);
    assert.equal(fs.existsSync(current), false);
    if (!both) assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
  }
});

test('heavy-check slots use the selected store and leave the other intact', () => {
  const project = path.join(TEST_TMP, 'slot-project');
  fs.mkdirSync(project);
  for (const both of [false, true]) {
    const home = path.join(TEST_TMP, both ? 'slot-both' : 'slot-old');
    const old = path.join(home, '.dev-harness');
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, 'keep'), 'old');
    if (both) fs.mkdirSync(path.join(home, '.hornbook'));
    const holder = acquireHeavyCheckSync({ project, run: 'r', env: { HB_HOME: home }, log: () => {} });
    assert.equal(holder.slot, 1);
    assert.ok(holder.file.startsWith(path.join(home, both ? '.hornbook' : '.dev-harness') + path.sep));
    assert.equal(holder.releaseSync(), true);
    assert.equal(fs.readFileSync(path.join(old, 'keep'), 'utf8'), 'old');
    if (!both) assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
    else assert.equal(fs.existsSync(path.join(old, 'locks')), false);
  }
});

test('orientation marks use only the selected store', () => {
  const project = path.join(TEST_TMP, 'mark-project');
  fs.mkdirSync(project);
  for (const both of [false, true]) {
    const home = path.join(TEST_TMP, both ? 'mark-both' : 'mark-old');
    const old = path.join(home, '.dev-harness');
    fs.mkdirSync(old, { recursive: true });
    if (both) fs.mkdirSync(path.join(home, '.hornbook'));
    const env = { HB_HOME: home };
    const session = { pseudo: true };
    const result = markOriented(session, { project, hb: 'h', release: 'r', env });
    assert.equal(result.error, null);
    assert.ok(Object.keys(readSession(session, project, env).projects).length);
    assert.equal(fs.existsSync(path.join(old, 'sessions')), !both);
    if (!both) assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
  }
});

test('legacy projects are listed without a store notice or a new store', () => {
  const home = path.join(TEST_TMP, 'legacy-cli-home');
  const project = path.join(TEST_TMP, 'legacy-cli-project');
  fs.mkdirSync(path.join(home, '.dev-harness'), { recursive: true });
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'hornbook.json'), '{}');
  const list = { projects: [{ path: project, identity: 'legacy', release: 'old' }] };
  fs.writeFileSync(path.join(home, '.dev-harness', 'projects.json'), JSON.stringify(list));
  const env = { ...process.env, HB_HOME: home };
  delete env.HB_OLD_NAMES_NOTICED;
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const run = spawnSync(process.execPath, [cli, 'projects', '--json'], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.equal(JSON.parse(run.stdout).projects[0].path, project);
  assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
});

test('selected paths remain selected even when they cannot be used', () => {
  const home = path.join(TEST_TMP, 'unusable');
  fs.mkdirSync(path.join(home, '.dev-harness'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hornbook'), 'not a directory');
  assert.equal(storeDir({ HB_HOME: home }), path.join(home, '.hornbook'));
  assert.throws(() => fs.mkdirSync(path.join(storeDir({ HB_HOME: home }), 'tools'), { recursive: true }));
});

test('shipped source has no hard-coded old store consumers', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const allowed = new Map([
    ['src/names.mjs', ["  const old = path.join(home, '.dev-harness');"]],
    ['components/backlog/lib/names.mjs', ["  const old = path.join(home, '.dev-harness');"]],
    ['components/workflows/.shared/names.mjs', ["  const old = path.join(home, '.dev-harness');"]],
    ['components/core/hooks/session-start.mjs', ["  const current = join(home, '.hornbook'), old = join(home, '.dev-harness');"]],
  ]);
  const visit = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { visit(file); continue; }
      if (!/\.(?:mjs|js|cjs|sh|ya?ml|json)$/.test(file)) continue;
      for (const line of fs.readFileSync(path.join(root, file), 'utf8').split('\n')) {
        if (!line.includes('.dev-harness')) continue;
        if (allowed.get(file)?.includes(line)) continue;
        if (file === 'src/doctor.mjs' && line.includes("'.dev-harness', 'test-tmp'")) continue;
        if (file === 'src/groom-proof-command.mjs' && (line.startsWith('const PREVIOUS_BOOTSTRAP =') || line.startsWith("  'const host=") || line.startsWith("  'const home="))) continue;
        assert.fail(`hard-coded legacy store: ${file}: ${line}`);
      }
    }
  };
  for (const dir of ['src', 'bin', 'components']) visit(dir);
});

test('overlap and a prospective store switch are refused before use', () => {
  const home = path.join(TEST_TMP, 'collision');
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(home, '.dev-harness'));
  assert.throws(() => assertStoreSeparate(home, home), /overlap/);

  const legacyStateHome = path.join(TEST_TMP, 'legacy-state-home');
  fs.mkdirSync(path.join(legacyStateHome, '.harness'), { recursive: true });
  assert.throws(() => assertStoreSeparate(legacyStateHome, legacyStateHome), /overlap/);
  assert.equal(fs.existsSync(path.join(legacyStateHome, '.hornbook')), false);
  fs.mkdirSync(path.join(legacyStateHome, '.dev-harness'));
  assert.doesNotThrow(() => assertStoreSeparate(legacyStateHome, legacyStateHome));

  const project = path.join(TEST_TMP, 'linked-project');
  fs.mkdirSync(project);
  fs.symlinkSync(path.join(home, '.dev-harness'), path.join(project, '.hornbook'), 'dir');
  assert.throws(() => assertStoreSeparate(project, home), /overlap/);
  const separate = path.join(TEST_TMP, 'separate');
  fs.mkdirSync(separate);
  assert.doesNotThrow(() => assertStoreSeparate(separate, home));

  const inverse = path.join(TEST_TMP, 'inverse-project');
  const inverseHome = path.join(TEST_TMP, 'inverse-home');
  fs.mkdirSync(path.join(inverse, '.hornbook'), { recursive: true });
  fs.mkdirSync(inverseHome);
  fs.symlinkSync(path.join(inverse, '.hornbook'), path.join(inverseHome, '.hornbook'), 'dir');
  assert.throws(() => assertStoreSeparate(inverse, inverseHome), /overlap/);
  assert.throws(() => acquireHeavyCheckSync({ project: inverse, env: { HB_HOME: inverseHome } }), /overlap/);
  assert.equal(fs.existsSync(path.join(inverse, '.hornbook', 'locks')), false);
});

test('hb refuses prospective state and linked store before build or record deletion', () => {
  const home = path.join(TEST_TMP, 'cli-home');
  fs.mkdirSync(path.join(home, '.dev-harness'), { recursive: true });
  const policy = path.resolve(import.meta.dirname, '../components/policy');
  fs.writeFileSync(path.join(home, 'hornbook.json'), JSON.stringify({ name: 'collision', version: '1.0.0', agents: [], components: { policy: { kind: 'policy', source: { type: 'local', path: policy } } } }));
  const env = { ...process.env, HB_HOME: home, HB_OLD_NAMES_NOTICED: '1' };
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const run = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8', windowsHide: true });
  const build = run(home, 'build');
  assert.notEqual(build.status, 0);
  assert.match(build.stderr, /overlap/);
  assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);

  const project = path.join(TEST_TMP, 'cli-project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(home, '.dev-harness', 'keep'), 'shared');
  fs.symlinkSync(path.join(home, '.dev-harness'), path.join(project, '.hornbook'), 'dir');
  const uninstall = run(project, 'uninstall', '--remove-records');
  assert.notEqual(uninstall.status, 0);
  assert.match(uninstall.stderr, /overlap/);
  assert.equal(fs.readFileSync(path.join(home, '.dev-harness', 'keep'), 'utf8'), 'shared');

  const task = path.resolve(import.meta.dirname, '../components/backlog/task.mjs');
  const taskResult = spawnSync(process.execPath, [task, 'list'], { cwd: project, env: { ...env, HB_PROJECT: project }, encoding: 'utf8', windowsHide: true });
  assert.notEqual(taskResult.status, 0);
  assert.match(taskResult.stderr, /overlap/);
  const gate = path.resolve(import.meta.dirname, '../components/workflows/.shared/gate.mjs');
  const gateResult = spawnSync(process.execPath, [gate, 'head'], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  assert.notEqual(gateResult.status, 0);
  assert.match(gateResult.stderr, /overlap/);
  assert.equal(fs.readFileSync(path.join(home, '.dev-harness', 'keep'), 'utf8'), 'shared');
});
