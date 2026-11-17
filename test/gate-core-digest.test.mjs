import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { install } from '../src/project.mjs';
import { writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const GATE = '.archon/workflows/harness/.shared/gate.mjs';
const SELFTEST = '.archon/workflows/harness/harness-selftest/harness-selftest.yaml';

// The default profile with the components that need the network removed, installed into a temporary git project, once as
// it ships and once with authoring enabled, which adds the own-folder skill .claude/skills/hb-archon beside the plugins.
const installed = {};
test.before(async () => {
  const standIns = skillsComponent(fs.mkdtempSync(path.join(TEST_TMP, 'gate-digest-skills-')), ['ponytail']);
  for (const [name, extra] of [['default', {}], ['authoring', { authoring: { enabled: true } }]]) {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, `gate-digest-${name}-`));
    writeJson(path.join(dir, 'harness.json'), {
      name: 'fixture', version: '1.0.0', extends: 'hb:default',
      components: { archon: null, rtk: null, ponytail: null, egm: null, ds: null, shunt: null, workflows: { shared: {} }, 'skill-stand-ins': standIns, ...extra },
    });
    const release = await buildRelease(dir, { outDir: path.join(dir, 'out') });
    const project = path.join(TEST_TMP, name);
    fs.mkdirSync(project);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: project, stdio: 'pipe', windowsHide: true });
    install(project, release.dir);
    const call = fs.readFileSync(path.join(project, SELFTEST), 'utf8').match(/gate\.mjs verify (\S+) ([0-9a-f]{64})/);
    assert.ok(call, `${name}: the workflow embeds a verify call`);
    installed[name] = { project, release: call[1], digest: call[2] };
  }
});

const verify = ({ project, release }, digest) => spawnSync(process.execPath, [GATE, 'verify', release, digest], { cwd: project, encoding: 'utf8', windowsHide: true });

test('AC1: with authoring enabled, hb-archon sits beside the plugins and verify passes with the digest the build embedded', () => {
  const p = installed.authoring;
  assert.ok(fs.existsSync(path.join(p.project, '.claude/skills/hb-archon/SKILL.md')), 'the own-folder skill is installed');
  assert.ok(!fs.existsSync(path.join(p.project, '.claude/skills/hb-archon/.claude-plugin')), 'and it is no plugin');
  const gate = verify(p, p.digest);
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.match(gate.stdout, new RegExp(`harness ${p.release} verified`));
});

test('AC2: in a project from the default profile, with hb-guide and no hb-archon, verify passes with the embedded digest and only with it', () => {
  const p = installed.default;
  assert.ok(fs.existsSync(path.join(p.project, '.claude/skills/hb-guide/SKILL.md')));
  assert.equal(fs.existsSync(path.join(p.project, '.claude/skills/hb-archon')), false);
  const gate = verify(p, p.digest);
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /verified/);
  // The embedded digest is what the gate computes: any other is refused at the digest check, in both projects. The builder
  // leaves own-folder skills out, so both builds embed the same digest.
  assert.equal(installed.authoring.digest, p.digest);
  for (const q of Object.values(installed)) {
    const wrong = verify(q, '0'.repeat(64));
    assert.notEqual(wrong.status, 0);
    assert.match(wrong.stderr, /core digest differs/);
  }
});

test('AC3: one byte changed in an installed plugin file makes verify fail, with and without authoring', () => {
  for (const p of Object.values(installed)) {
    const file = path.join(p.project, '.claude/skills/hb-core/policy.md');
    const original = fs.readFileSync(file);
    try {
      fs.appendFileSync(file, 'x');
      const gate = verify(p, p.digest);
      assert.notEqual(gate.status, 0, gate.stdout);
      assert.match(gate.stderr, /GATE FAILED/);
    } finally {
      fs.writeFileSync(file, original);
    }
    assert.equal(verify(p, p.digest).status, 0, 'restored, it passes again');
  }
});
