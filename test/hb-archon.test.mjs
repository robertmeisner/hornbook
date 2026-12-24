import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { install } from '../src/project.mjs';
import { readJson, walk, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { guideText } from './guide-text.mjs';
import { OFFLINE_COMPONENTS } from './offline-components.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const authoring = path.join(repoRoot, 'components/authoring');
const source = path.join(authoring, 'hb-archon');
const ARCHON_ENTRY = { surfaces: ['claude', 'codex'], component: 'authoring', reuse: false };

function outsideCheckout(paths, root, dir) {
  const relative = paths.relative(root, dir);
  return paths.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + paths.sep);
}

test('Archon scratch may cross Windows drives and shares but must stay outside the checkout', () => {
  for (const root of ['C:/repo', '//server/share/repo']) {
    for (const dir of ['D:/temp', '//other/share/temp', '//server/other/temp', root + '/../temp', root + '/..']) {
      assert.equal(outsideCheckout(path.win32, root, dir), true, dir);
    }
    for (const dir of [root, root + '/temp', root + '/..hidden/temp']) {
      assert.equal(outsideCheckout(path.win32, root, dir), false, dir);
    }
  }
});

// The default profile, with every component that needs the network removed, so the build runs offline: once as
// it ships (authoring off) and once with authoring enabled.
let off;
let on;
test.before(async () => {
  const build = async (extra) => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-archon-'));
    assert.ok(outsideCheckout(path, repoRoot, dir), `${dir} is outside the repository`);
    // The skills the removed ponytail component would ship, as local stand-ins, for the rules the workflow inlines.
    const standIns = skillsComponent(path.join(dir, 'skill-stand-ins'), ['ponytail']);
    writeJson(path.join(dir, 'harness.json'), {
      name: 'fixture', version: '1.0.0', extends: 'hb:default',
      components: { ...OFFLINE_COMPONENTS, workflows: { shared: {} }, 'skill-stand-ins': standIns, ...extra },
    });
    return buildRelease(dir, { outDir: path.join(dir, 'out') });
  };
  off = await build({});
  on = await build({ authoring: { enabled: true } });
});

const claudePlugin = 'claude/hb-delivery/skills/hb-archon';
const hasFolder = (dir) => walk(dir).some((f) => /(^|\/)hb-archon(\/|$)/.test(f));

test('AC1: a default build ships no hb-archon, still ships hb-delivery and hb-testing, and lists authoring as disabled', () => {
  assert.equal(fs.existsSync(path.join(off.dir, claudePlugin)), false, 'Claude surface');
  assert.equal(fs.existsSync(path.join(off.dir, 'skills/hb-archon')), false, 'Codex surface');
  assert.equal(hasFolder(off.dir), false, 'no hb-archon folder anywhere in the release');
  const release = readJson(path.join(off.dir, 'release.json'));
  assert.equal(release.skills['hb-archon'], undefined);
  for (const s of ['hb-delivery', 'hb-testing']) {
    assert.deepEqual(release.skills[s], { surfaces: ['codex'], component: 'delivery', reuse: false }, s);
    for (const surface of [`claude/hb-delivery/skills/${s}`, `skills/${s}`]) assert.ok(fs.existsSync(path.join(off.dir, surface, 'SKILL.md')), `${surface}/SKILL.md`);
  }
  assert.equal(release.components.authoring.kind, 'skills');
  assert.equal(release.components.authoring.enabled, false);
});

test('AC2: a build that enables authoring ships hb-archon byte-identical on the skills surface, and lists it for Claude and Codex', () => {
  const files = walk(source).sort();
  assert.deepEqual(files, ['SKILL.md', 'examples.md'], 'authoring holds the skill and its examples only');
  for (const f of files) {
    assert.ok(fs.readFileSync(path.join(source, f)).equals(fs.readFileSync(path.join(on.dir, 'skills/hb-archon', f))), `skills/hb-archon/${f} matches the source`);
  }
  assert.equal(fs.existsSync(path.join(on.dir, claudePlugin)), false, 'it no longer rides inside the hb-delivery plugin');
  const release = readJson(path.join(on.dir, 'release.json'));
  assert.deepEqual(release.skills['hb-archon'], ARCHON_ENTRY);
  assert.equal(release.components.authoring.enabled, true);
  const head = fs.readFileSync(path.join(on.dir, 'skills/hb-archon/SKILL.md'), 'utf8').split('---')[1];
  assert.match(head, /^name: hb-archon$/m);
  assert.match(head, /^description: .*create, change or validate harness workflows/im);
});

test('the authoring component holds only hb-archon, and nothing of it stays under delivery', () => {
  // A skills component makes a skill of every top-level entry of its folder.
  assert.deepEqual(fs.readdirSync(authoring), ['hb-archon']);
  assert.equal(fs.existsSync(path.join(repoRoot, 'components/delivery/skills/hb-archon')), false);
});

// A temporary git project that installs and activates a built release; returns its path.
function installed(release, name) {
  const project = path.join(TEST_TMP, name);
  fs.mkdirSync(project, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: project, stdio: 'pipe', windowsHide: true });
  install(project, release.dir);
  return project;
}

test('AC3: installing the enabled release puts hb-archon in .claude/skills and .agents/skills', () => {
  const project = installed(on, 'enabled');
  for (const root of ['.claude/skills/hb-archon', '.agents/skills/hb-archon']) {
    for (const f of ['SKILL.md', 'examples.md']) {
      assert.ok(fs.readFileSync(path.join(source, f)).equals(fs.readFileSync(path.join(project, root, f))), `${root}/${f} matches the source`);
    }
  }
  assert.equal(fs.existsSync(path.join(project, '.claude/skills/hb-delivery/skills/hb-archon')), false, 'not inside the delivery plugin');
});

test('AC3: installing the default release puts hb-archon on neither surface, nor inside the delivery plugin', () => {
  const project = installed(off, 'default');
  for (const rel of ['.claude/skills/hb-archon', '.agents/skills/hb-archon', '.claude/skills/hb-delivery/skills/hb-archon']) {
    assert.equal(fs.existsSync(path.join(project, rel)), false, rel);
  }
  // The delivery skills are installed, so the absence above is not an empty install.
  assert.ok(fs.existsSync(path.join(project, '.claude/skills/hb-delivery/skills/hb-delivery/SKILL.md')));
  assert.ok(fs.existsSync(path.join(project, '.agents/skills/hb-delivery/SKILL.md')));
});

test('AC4: the default profile alone loads authoring disabled, and this repository enables it', () => {
  const profile = loadManifest(path.join(repoRoot, 'profiles/default'));
  assert.equal(profile.components.authoring.kind, 'skills');
  assert.equal(profile.components.authoring.enabled, false);
  assert.ok(!profile.components.delivery.codexSkills.includes('hb-archon'));
  assert.equal(loadManifest(repoRoot).components.authoring.enabled, true);
});

test('AC5: each guide names hb-archon only with the authoring component, who needs it and how to get it', () => {
  for (const file of ['docs/guide.md', 'docs/agent-guide.md', 'docs/readme-reference.md']) {
    const text = file === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(repoRoot, file), 'utf8');
    const lines = text.split('\n');
    assert.match(text, /hb-archon[^\n]*people who create or change harness workflows/, `${file} says who needs hb-archon`);
    const named = lines.filter((l) => l.includes('hb-archon'));
    assert.ok(named.length > 0, `${file} names hb-archon`);
    for (const l of named) assert.match(l, /authoring/, `${file}: a line names hb-archon without the authoring component: ${l.slice(0, 100)}`);
    const enable = lines.filter((l) => l.includes('`hb component enable authoring`'));
    assert.ok(enable.length > 0, `${file} says how to turn it on`);
    // The switch only edits harness.json; the skill arrives with the next build and apply.
    for (const l of enable) assert.match(l, /hb upgrade/, `${file}: the line that names the switch does not name the build and apply: ${l.slice(0, 100)}`);
  }
});

test('release.json lists hb-archon beside hb-delivery and hb-testing, and the workflows rendered', () => {
  const { skills } = readJson(path.join(on.dir, 'release.json'));
  for (const s of ['hb-delivery', 'hb-testing']) {
    assert.deepEqual(skills[s], { surfaces: ['codex'], component: 'delivery', reuse: false }, s);
  }
  assert.deepEqual(skills['hb-archon'], ARCHON_ENTRY);
  const task = fs.readFileSync(path.join(on.dir, 'archon/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
  assert.ok(!task.includes('{{'), 'hornbook-task is rendered');
});

test('project workflow guidance keeps shipped components and names the duplicate-path error', () => {
  const text = fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8');
  const section = text.split("## A project's own workflows component")[1].split('## Editing rules')[0];
  assert.match(section, /duplicate-path error; choose another path/);
  assert.match(section, /projects keep the shipped component and propose changes upstream/);
  assert.doesNotMatch(section, /hb component remove workflows|overriding its source|remove or override/);
});

test('default guidance replaces DS in the release and rendered workflows', () => {
  const release = readJson(path.join(on.dir, 'release.json'));
  assert.equal(release.components.ds, undefined);
  assert.ok(release.skills['hb-engineering']);
  assert.ok(Object.keys(release.skills).every((name) => !name.startsWith('ds-')));
  for (const name of ['hornbook-groom', 'hornbook-task']) {
    const text = fs.readFileSync(path.join(on.dir, `archon/hornbook/${name}/${name}.yaml`), 'utf8');
    assert.match(text, /Work toward the approved outcome with the smallest complete change/);
    assert.doesNotMatch(text, /ds-(?:blueprint|principles|blast-radius)|\{\{skill/);
  }
});

test('current groom authoring example matches the admitted workflow', () => {
  const examples = fs.readFileSync(path.join(source, 'examples.md'), 'utf8');
  const section = examples.split('## hb_rounds with hb_resume\n')[1].split('\n## ')[0];
  const excerpt = section.match(/```yaml\n([\s\S]*?)\n```/)[1];
  // The example leaves out the # hb:about and # hb:lane description comments (DH-1422).
  const groom = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/^[ \t]*(?:#hb-(?:no)?jev[ \t]+)?# hb:(?:about|lane) .*\n/gm, '');
  assert.match(section, /current/i);
  assert.ok(groom.includes(excerpt), 'groom excerpt matches source');
  assert.match(fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8'), /#hb-claude skills: \[my-skill\]/);
});

test('DH-1421: the skill tells authors to describe each step and the workflow with # hb:about and names the optional # hb:lane', () => {
  const text = fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8');
  const rule = text.split('\n').find((l) => l.includes('# hb:about'));
  assert.ok(rule, 'a line names # hb:about');
  assert.match(rule, /# hb:lane/);
  assert.match(rule, /every step/);
  assert.match(rule, /top of the file/);
});
