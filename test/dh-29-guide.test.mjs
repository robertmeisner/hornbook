import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, recoverRelease, workflowDescription } from '../src/build.mjs';
import { GUIDE_DIR, guideBody, readGuideSources, renderGuide } from '../src/guide.mjs';
import { install, ledgerProblems, readLedger, readRelease, verify } from '../src/project.mjs';
import { readJson, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { statePath } from '../src/names.mjs';
import { guideText } from './guide-text.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
// The guide's index as this hb builds it into a release: docs/guide.md with each link to a page as its command.
const builtIndex = () => Buffer.from(renderGuide(facts(), readGuideSources()).guide.replace(/\r\n/g, '\n'));
const hbBin = path.join(repoRoot, 'bin/hb.mjs');
let tmp;
let n = 0;
let base; // the default project and its build, made once; tests that install or recover copy it
let groom; // the project with hornbook-groom and its build, made on first use and shared by the tests that read it
const groomRelease = () => (groom ??= buildRelease(guideProject({ include: ['.shared', 'hornbook-selftest', 'hornbook-groom'], extra: (dir) => ({ skills: skillsComponent(path.join(dir, 'groom-skills')) }) })));
const savedTmp = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };

before(async () => {
  tmp = fs.mkdtempSync(path.join(TEST_TMP, 'dh29-'));
  process.env.HB_HOME = path.join(tmp, 'home');
  // recoverRelease builds in os.tmpdir(); its scratch folders stay under this file's temporary root.
  const scratch = path.join(tmp, 'scratch');
  fs.mkdirSync(scratch);
  Object.assign(process.env, { TMPDIR: scratch, TMP: scratch, TEMP: scratch });
  base = { dir: guideProject() };
  base.release = await buildRelease(base.dir);
});

after(() => {
  for (const [key, value] of Object.entries(savedTmp)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// A project whose components are all local, with no git component and no extends, modelled on builderProject. A local
// component must sit inside the project that declares it, so extra components and a workflows copy may be built there.
function guideProject({ include = ['.shared', 'hornbook-selftest'], workflowsPath, workflows = true, checks = {}, extra = {} } = {}) {
  const dir = path.join(tmp, `project-${++n}`);
  const flows = typeof workflowsPath === 'function' ? workflowsPath(dir) : workflowsPath;
  const extras = typeof extra === 'function' ? extra(dir) : extra;
  writeFile(path.join(dir, 'mine/my-skill/SKILL.md'), '---\nname: my-skill\ndescription: x\n---\nmine\n');
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'] },
    checks,
    components: {
      mine: { kind: 'skills', source: { type: 'local', path: 'mine' } },
      core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
      'read-guard': { kind: 'plugin', source: { type: 'local', path: components('hb-read-guard') } },
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      ...(workflows ? { workflows: { kind: 'workflows', source: { type: 'local', path: flows ?? components('workflows') }, include } } : {}),
      ...extras,
    },
  });
  return dir;
}

const skillOf = (release) => fs.readFileSync(path.join(release.dir, GUIDE_DIR, 'SKILL.md'), 'utf8');
const releaseOf = (release) => readJson(path.join(release.dir, 'release.json'));
// The workflow's bullet through its Gates and Run line; undefined when the skill has no bullet for it.
const entryOf = (skill, name) => {
  const start = skill.indexOf(`- \`${name}\`: `);
  if (start < 0) return undefined;
  const run = skill.indexOf(`Run: \`hb run ${name}\`.`, start);
  if (run < 0) return undefined;
  const end = skill.indexOf('\n', run);
  return skill.slice(start, end < 0 ? undefined : end);
};
const workflowYaml = (name) => fs.readFileSync(path.join(components('workflows'), name, `${name}.yaml`), 'utf8');
const yamlDescription = (name) => workflowYaml(name).match(/^description: (.*)$/m)[1];
const projectArchive = (dir) => statePath(dir, 'releases');
// A copy of a project folder, so a test that installs or recovers its release does not build it again.
const copyOf = (dir) => {
  const to = path.join(tmp, `copy-${++n}`);
  fs.cpSync(dir, to, { recursive: true });
  return to;
};
// The release the default project built, in the copy of it made by copyOf.
const buildOf = (dir) => ({ dir: statePath(dir, 'build', path.basename(base.release.dir)) });

// The release's own skill folder, not the builder's documents, is what hb guide prints.
const hb = (dir, ...args) => spawnSync(process.execPath, [hbBin, ...args, '--project', dir], { encoding: 'utf8', windowsHide: true });

test('AC1: an offline build carries the index of the guide, with the skill registered without a component', async () => {
  const dir = base.dir;
  const release = base.release;
  const guide = fs.readFileSync(path.join(release.dir, GUIDE_DIR, 'guide.md'));
  assert.equal(Buffer.compare(guide, builtIndex()), 0);
  assert.ok(fs.existsSync(path.join(release.dir, GUIDE_DIR, 'SKILL.md')));
  const rel = releaseOf(release);
  assert.deepEqual(rel.skills['hb-guide'], { surfaces: readJson(path.join(dir, 'harness.json')).agents, reuse: false });
  assert.equal('component' in rel.skills['hb-guide'], false);
});

test('generated guide gives the foreground coordinator route and exact-result handoff', () => {
  const skill = skillOf(base.release);
  for (const phrase of ['hb brief', 'hb deliver <id> --as <actor>', 'claims a READY task nobody holds first', 'positional', 'integration authority', 'path-ownership', 'not a reservation', 'acceptance-required', 'remote integration candidate', 'clean checkout', 'owner or existing authorized delegate', 'never retry a coordinator-blocked task unchanged', 'hb run --cancel <run-id>', 'builder-only', 'PO or recorded PO delegate changes scope']) assert.ok(skill.includes(phrase), phrase);
});

test('AC2: SKILL.md has front matter naming the skill, a load-when description and the body', async () => {
  const release = base.release;
  const skill = skillOf(release);
  const lines = skill.split('\n');
  assert.equal(lines[0], '---');
  const close = lines.indexOf('---', 1);
  assert.ok(close > 1, 'front matter closes with ---');
  assert.ok(lines.slice(1, close).includes('name: hb-guide'));
  assert.match(lines.slice(1, close).join('\n'), /^description: .*\b(load|Load)\b/m);
  assert.match(skill, /guide\.md/);
  assert.match(skill, /full user guide/);
  assert.match(skill, /source document/);
  assert.match(skill, /harness source repository/);
  assert.equal(guideBody(skill), skill.slice(skill.indexOf('\n---\n') + 5));
});

test('AC2: the guide with every shipped workflow stays under the size limit', async () => {
  // Every agent reads all of it before it works, so shorten a text, such as a workflow's description, before raising the limit.
  const shipped = fs.readdirSync(components('workflows')).filter((name) => !name.startsWith('.'));
  // hornbook-task inlines the skills its workflowSkills name, so the fixture ships stand-ins for them.
  const release = await buildRelease(guideProject({ include: ['.shared', ...shipped], extra: (dir) => ({ ds: skillsComponent(path.join(dir, 'skills')) }) }));
  const bytes = Buffer.byteLength(skillOf(release));
  assert.ok(bytes <= 24500, `SKILL.md is ${bytes} bytes with every shipped workflow`);
  assert.deepEqual(Object.keys(releaseOf(release).gates).sort(), shipped.sort());
});

test('AC3: the map names the release, lock fingerprint, builder version and every component, and no builder revision or path', async () => {
  const release = base.release;
  const skill = skillOf(release);
  const rel = releaseOf(release);
  assert.ok(skill.includes(rel.id) && skill.includes(rel.lockFingerprint) && skill.includes(rel.builder.version));
  assert.ok(skill.includes('`release.json`') && skill.includes('`builder`'));
  assert.ok(skill.includes('fingerprint and revision'));
  assert.equal(/\b[0-9a-f]{40}\b/.test(skill), false, 'no git revision hash');
  assert.equal(skill.includes(repoRoot), false, 'no checkout path');
  assert.equal(skill.includes(rel.builder.fingerprint), false, 'the builder fingerprint lives only in release.json');
  for (const [cid, c] of Object.entries(rel.components)) {
    assert.ok(skill.includes(`- \`${cid}\`: ${c.kind}, version ${c.version}, ${c.enabled ? 'enabled' : 'disabled'}.`), `component ${cid}`);
  }
  assert.ok(skill.includes('### Project checks\n\nNone.'), 'no checks gives none');
});

test('AC3: a configured check appears in the map', async () => {
  const release = await buildRelease(guideProject({ checks: { test: 'npm test' } }));
  assert.match(skillOf(release), /- `test`: `npm test`/);
});

test('AC4: each release workflow has one entry with its description verbatim, gate ids and hb run', async () => {
  const release = base.release;
  const skill = skillOf(release);
  const rel = releaseOf(release);
  assert.deepEqual(Object.keys(rel.gates), ['hornbook-selftest']);
  const entry = entryOf(skill, 'hornbook-selftest');
  assert.ok(entry, 'selftest entry');
  assert.ok(skill.includes(`- \`hornbook-selftest\`: ${yamlDescription('hornbook-selftest')}\n  Gates: `), 'selftest description verbatim, in its bullet');
  for (const g of rel.gates['hornbook-selftest']) assert.ok(entry.includes(`\`${g}\``), `gate ${g}`);
  assert.ok(entry.includes('`hb run hornbook-selftest`'));
  assert.equal(entryOf(skill, 'hornbook-groom'), undefined, 'no entry for a workflow the release does not hold');
});

test('AC4: a release holding hornbook-groom copies its description, DH-3 example included', async () => {
  const release = await groomRelease();
  const skill = skillOf(release);
  const rel = releaseOf(release);
  assert.deepEqual(Object.keys(rel.gates).sort(), ['hornbook-groom', 'hornbook-selftest']);
  const groom = entryOf(skill, 'hornbook-groom');
  assert.ok(groom.includes(`: ${yamlDescription('hornbook-groom')}\n  Gates: `), 'groom description verbatim');
  assert.ok(groom.includes('"DH-3"'), 'the task-id example is kept');
  assert.ok(groom.includes('`hb run hornbook-groom`'));
});

test('AC4: a workflow with no description gets a row saying so', async () => {
  const release = await buildRelease(guideProject({ workflowsPath: (dir) => {
    const copy = path.join(dir, 'workflows');
    fs.cpSync(components('workflows'), copy, { recursive: true });
    const file = path.join(copy, 'hornbook-selftest', 'hornbook-selftest.yaml');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^description:.*\n/m, ''));
    return copy;
  } }));
  assert.match(entryOf(skillOf(release), 'hornbook-selftest'), /No description is declared in its workflow file\./);
});

test('AC4: a release with no workflows component says so', async () => {
  const release = await buildRelease(guideProject({ workflows: false }));
  const skill = skillOf(release);
  assert.deepEqual(releaseOf(release).gates, {});
  assert.ok(skill.includes('No workflows are installed in this release.'));
  assert.equal(skill.split('\n').some((l) => /^- `hornbook-/.test(l)), false);
});

// The value a workflow file's description: reads as, or null when none is declared.
const described = (yaml) => workflowDescription(yaml, 'wf.yaml');
const AGENT = '---\nname: hb-guide\ndescription: d\n---\n{{map}}\n';
// The skill a one-workflow release builds from this description text.
const shownBy = (yaml) => renderGuide({ ...facts(), gates: { wf: ['g1'] }, descriptions: { wf: described(yaml) } }, { agent: AGENT, guide: 'g' }).skill;

// The forms the reader carries, each with the value it reads. The generated bullet must hold that value unchanged.
const ACCEPTED = [
  ['a one-line plain value', 'description: Plain text here.\n', 'Plain text here.'],
  ['a plain value with a comment', 'description: plain # a comment\n', 'plain'],
  ['a double-quoted value with its escapes and a comment', 'description: "Quoted # kept \\"x\\" and \\\\ too" # note\n', 'Quoted # kept "x" and \\ too'],
  ['a single-quoted value with a doubled quote', "description: 'it''s here'\n", "it's here"],
  ['a single-quoted value, where a backslash is text', "description: 'back\\slash'\n", 'back\\slash'],
  ['a quoted value keeps its spaces', 'description: " lead and trail "\n', ' lead and trail '],
  ['a quoted key', '"description": "Quoted key"\n', 'Quoted key'],
  ['a single-quoted key', "'description': Valid workflow description\n", 'Valid workflow description'],
  ['a literal block', 'description: |\n  line one\n  line two\nnext: x\n', 'line one\nline two'],
  ['a stripped literal block', 'description: |-\n  line one\n  line two\nnext: x\n', 'line one\nline two'],
  ['a literal block keeps the extra spaces of a deeper line', 'description: |\n  one\n    two\n', 'one\n  two'],
  ['a literal block with Windows line endings', 'description: |\r\n  first\r\n  second\r\nnext: x\r\n', 'first\nsecond'],
  ['an empty literal block is none', 'description: |\nnext: x\n', null],
  ['a null value is none', 'description: ~\n', null],
  ['an empty quoted value is none', 'description: ""\n', null],
  ['a key with no value is none', 'description:\nnext: x\n', null],
  ['no description key is none', 'name: x\n', null],
];

for (const [label, yaml, value] of ACCEPTED) {
  test(`accepted form, carried verbatim: ${label}`, () => {
    assert.equal(described(yaml), value);
    const text = value ?? 'No description is declared in its workflow file.';
    assert.ok(shownBy(yaml).includes(`- \`wf\`: ${text}\n  Gates: \`g1\`. Run: \`hb run wf\`.`), 'the skill holds the value unchanged');
  });
}

// The forms the reader refuses. Each is also refused through hb build, below, which names the workflow file.
const REFUSED = [
  ['a folded block', 'description: >\n  one\n  two\n'],
  ['a folded block, stripped', 'description: >-\n  one\n  two\n'],
  ['a keep-chomping block', 'description: |+\n  one\n\n'],
  ['an explicit indentation indicator', 'description: |2\n  one\n'],
  ['text after a block header', 'description: |x\n  one\n'],
  ['an empty line inside a literal block', 'description: |\n  one\n\n  two\n'],
  ['a space-only line inside a literal block', 'description: |\n  one\n   \n  two\n'],
  ['a tab-only line inside a literal block', 'description: |\n  one\n\t\n  two\n'],
  ['a space-only line after the text of a literal block', 'description: |-\n  one\n   \n'],
  ['a literal block line less indented than the first', 'description: |\n    one\n  two\n'],
  ['a tab in a block indentation', 'description: |\n\tone\n'],
  ['an anchor', 'description: &a text\n'],
  ['an alias', 'description: *a\n'],
  ['a tag', 'description: !!str text\n'],
  ['a flow sequence', 'description: [a, b]\n'],
  ['a flow mapping', 'description: {a: b}\n'],
  ['a value on the line after the key', 'description:\n  text\n'],
  ['a comment after the key, then a value below it', 'description: # note\n  text\n'],
  ['a plain value continued on the next line', 'description: first\n  second\n'],
  ['a plain value continued after an empty line', 'description: first\n\n  second\n'],
  ['a double-quoted value that spans lines', 'description: "one\n  two"\n'],
  ['a single-quoted value that spans lines', "description: 'one\n\n  two'\n"],
  ['an escaped line break', 'description: "first\\\n  second"\n'],
  ['an escape other than \\" and \\\\', 'description: "a\\nb"\n'],
  ['a hex escape', 'description: "\\x41"\n'],
  ['a unicode escape', 'description: "\\u00e9"\n'],
  ['text after the closing quote', 'description: "a" trailing\n'],
  ['two single-quoted values', "description: 'a' 'b'\n"],
  ['an unterminated quote', 'description: "unterminated\n'],
];

for (const [label, yaml] of REFUSED) {
  test(`refused form: ${label}`, () => {
    assert.throws(() => described(yaml), /wf\.yaml: the description: value is not a form the builder carries byte for byte; rewrite it/, label);
  });
}

// Each build gets its own copy of the workflows component inside its project, with one file rewritten.
for (const [label, yaml] of REFUSED) {
  test(`refused form, the build names its workflow file: ${label}`, async () => {
    await assert.rejects(buildRelease(guideProject({ workflowsPath: (dir) => {
      const copy = path.join(dir, 'workflows');
      fs.cpSync(components('workflows'), copy, { recursive: true });
      const file = path.join(copy, 'hornbook-selftest', 'hornbook-selftest.yaml');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^description: .*\n/m, () => yaml));
      return copy;
    } })), /hornbook-selftest\.yaml: the description: value is not a form the builder carries byte for byte; rewrite it as a one-line plain value, a one-line quoted value .*or a literal block \(\| or \|-\) with no empty line in it/);
  });
}

test('AC5: the map gives the task prefix location, how to read it, and the four roles', async () => {
  const skill = skillOf(base.release);
  for (const text of ['`backlog/config.yml`', '`hb/backlog`', '`git show hb/backlog:config.yml`', '`hb task init`']) assert.ok(skill.includes(text), text);
  assert.equal(/\b(DH|APP)-\d+/.test(skill.split('### Backlog and task roles')[1]?.split('### Commands')[0] ?? ''), false, 'the prefix value is not embedded');
  for (const role of ['po', 'owner', 'coordinator', 'implementer']) {
    assert.match(skill, new RegExp(`^  - \`${role}\`: \\S`, 'm'), `role ${role}`);
  }
});

test('AC6: the map sends the reader to hb help instead of copying the usage text, and the map follows the release', async () => {
  // The guide stops growing with the product: hb help <command> prints each command's usage and an example
  // (test/command-help.test.mjs checks that for every command).
  const usage = fs.readFileSync(hbBin, 'utf8').match(/const USAGE = `([\s\S]*?)`;/)[1];
  const first = skillOf(base.release);
  const commands = first.split('### Commands')[1];
  assert.ok(commands.includes('`hb help <command>`') && commands.includes('`hb task help`'), commands);
  assert.equal(first.includes(usage.split('\n').find((l) => l.startsWith('  upgrade '))), false, 'no usage line is copied');
  const second = skillOf(await buildRelease(guideProject({
    checks: { lint: 'npm run lint' },
    extra: { 'read-guard': { kind: 'plugin', source: { type: 'local', path: components('hb-read-guard') }, enabled: false } },
  })));
  assert.notEqual(second, first);
  assert.ok(second.includes('- `lint`: `npm run lint`'));
  assert.match(second, /- `read-guard`: plugin, version .*, disabled\./);
});

test('AC7: the working section gives the task commands, the branch, receipts, the ledger, artifacts and the skills', async () => {
  const body = fs.readFileSync(path.join(repoRoot, 'docs/agent-guide.md'), 'utf8').split('## Working in this project')[1].split('## Improving')[0];
  for (const text of ['hb task show', 'hb task status', 'hb task next', 'hb deliver', 'hb/task/<id>', 'worktree', 'receipts/', 'hb/backlog', 'artifacts/runs', 'hb-delivery', 'hb-testing', 'hb-archon']) {
    assert.ok(body.includes(text), text);
  }
  assert.match(body, /refuses|refused/);
  assert.match(body, /supply/i);
  assert.match(body, /Never work around/);
  assert.match(body, /^Load this skill before you start work/m);
});

test('AC8: the improvement section gives the local and upstream routes, the builder version and the public repository status', async () => {
  const body = fs.readFileSync(path.join(repoRoot, 'docs/agent-guide.md'), 'utf8').split('## Improving the harness')[1].split('## When something refuses')[0];
  for (const text of ['**Local route.**', 'hornbook.json', 'hb build --bump patch', 'hb validate', 'hb activate', '**Upstream route.**', 'issue', 'pull request', 'CONTRIBUTING', 'owner', 'release.json', 'builder', 'fingerprint', 'revision', 'not published yet', 'temporary', 'what happened', 'run id']) {
    assert.ok(body.includes(text), text);
  }
  assert.match(body, /builder version/);
  assert.match(body, /following its `CONTRIBUTING` file/);
  assert.match(body, /show the project's owner the exact text and patch before anything is published/i);
});

// Each case: its label, the words its entry holds, and the stale words it no longer holds.
const RECOVERY = [
  ['A refused gate', ['names the missing check', 'Do not work around it']],
  ['A blocked run', ['`problems`', 'run the workflow again']],
  ['A failing check your task did not cause', ['Record the command', 'report it to the coordinator and stop', 'do not repair it in this task', 'weaken the test'], ["outside the task's paths"]],
  ['An untrusted folder', ['trust this folder', '/hooks', 'not loaded']],
  ['A task branch built on an older release', ['hb task release', 'hb task ready', '--as <po>', 'claim it again', 'no commit of its own', 'merge the integration head']],
  ['An integration conflict', ['`hb run hornbook-conflict --task <id> --as <you>`', 'integration branch', 'Resolve only the files that conflict', 'independent code recheck']],
  ['A clean merge that still fails a check', ['no textual conflict', 'do not merge any further task']],
  ['Stopping a run', ['`hb run --wait <run-id>', 'Interrupting the launcher or wait does not cancel it', '`hb run --cancel <run-id>`', 'forced kill', 'prints the abandon command']],
  ['Abandoning a run left without an owner', ['workflow abandon <run-id>', 'owner process has gone', 'a paused old-version build it clears']],
  ['Activating a release while runs are in flight', ['each run is checked against the release it started on', 'landing run', '`--no-worktree`'], ['Still wait for the runs']],
  ['A task split into children', ['rounds/<last>/split/', 'hb task split <parent> --run <exact run id>', 'parent_task_id: <parent id>', 'real id', '`draft`', '`grill`', 'REFINING', 'hb task ready', 'refuses, writing nothing', 'completed, passed', 'run-record.json.outputs', 'names another task', 'last round holds no drafts', 'rounds/<last>/round.json.version', 'already has children', 'PO, coordinator or a delegate', 'Never claim the parent', 'its own `dependencies` do not move it', 'put each dependency on each child that needs it', 'waits on its children\'s dependencies']],
  ['A criterion quotes text that later changed', ['hb task scope-change', '--regrill', 'PO or recorded PO delegate changes scope']],
  ['Reading a failed run when the shell log is gone', ['the selected state folder lacks `last-run-<pid>.log`', 'hb ui', 'run-record.json', 'provenance.json', 'logs/<run-id>.jsonl', 'workflow get <run-id> --json', 'the node logs the nodes wrote there', '`checks.json`', '`check-<name>.log`']],
  ['A request for paid spend or a new data recipient', ['paid heavy run', 'data to a new service', 'Ask the person']],
];

test('AC9: the recovery section covers every case with its command or next actor, and states its baseline', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'docs/agent-guide.md'), 'utf8');
  const section = source.split('## When something refuses or blocks')[1].split('## Where to read more')[0];
  assert.match(section, /claim baseline/);
  assert.match(section, /no commit of its own/);
  assert.match(section, /A parent's stage is its earliest child's/);
  assert.match(section, /says which change it follows/);
  for (const [label, keys, stale = []] of RECOVERY) {
    const at = section.indexOf(`**${label}.**`);
    assert.ok(at >= 0, `case ${label}`);
    const next = section.indexOf('\n- **', at + 1);
    const text = section.slice(at, next < 0 ? undefined : next);
    assert.match(text, /Actor: /, `${label} names its actor`);
    for (const key of keys) assert.ok(text.includes(key), `${label} mentions ${key}`);
    for (const key of stale) assert.ok(!text.includes(key), `${label} no longer says ${key}`);
  }
});

test('AC10: the authored skill names no DH- or APP- task id and no concrete task branch, outside copied descriptions', async () => {
  const release = await groomRelease();
  // Each workflow entry is copied from the workflow file (its description may name a task), so the scan skips the entries.
  const authored = skillOf(release).replace(/^- `hornbook-[\s\S]*?Run: `hb run [^`]*`\.$/gm, '');
  assert.equal(/\b(DH|APP)-\d+\b/.test(authored), false);
  assert.equal(/hb\/task\/(?!<id>)[\w.-]/.test(authored), false);
});

test('AC11: the built policy holds the guide bullet first, and the other bullets are the repository policy', async () => {
  const release = base.release;
  const repo = fs.readFileSync(components('policy') + '/policy.md', 'utf8').split('\n').filter((l) => l.startsWith('- '));
  const guideBullets = repo.filter((l) => l.includes('`hb-guide`'));
  assert.equal(guideBullets.length, 1);
  assert.match(guideBullets[0], /before starting work/);
  assert.match(guideBullets[0], /starts no workflow/);
  assert.doesNotMatch(guideBullets[0], /outside|except/i, 'the bullet carves out no workflow node');
  for (const file of ['policy.md', 'archon/hornbook/.shared/policy.md']) {
    const built = fs.readFileSync(path.join(release.dir, file), 'utf8').split('\n').filter((l) => l.startsWith('- '));
    assert.equal(built[0], guideBullets[0], `${file} starts with the guide bullet`);
    assert.match(built[0], /project root/);
    assert.match(built[0], /Claude Code.*\.claude\/skills\/hb-guide\/SKILL\.md/);
    assert.match(built[0], /Codex.*\.agents\/skills\/hb-guide\/SKILL\.md/);
    assert.match(built[0], /discovery.*omits/);
    assert.match(built[0], /own surface's path applies.*does not configure that surface need not have it/);
    assert.doesNotMatch(built[0], /in a workflow step|cannot find its guide/i, 'it sends no step to the guide and stops none without it');
    assert.deepEqual(built.slice(1), repo.filter((l) => l !== guideBullets[0]), `${file} keeps every other bullet`);
  }
});

test('AC12: hb guide prints the active release skill, recovers a missing release, and names the missing step otherwise', async () => {
  const dir = copyOf(base.dir);
  const release = buildOf(dir);
  install(dir, release.dir);
  const rel = releaseOf(release);

  const printed = hb(dir, 'guide');
  assert.equal(printed.status, 0, printed.stderr);
  assert.ok(printed.stdout.includes(rel.id));
  assert.ok(printed.stdout.includes('hornbook-selftest'));
  assert.ok(printed.stdout.includes('## When something refuses or blocks'));
  assert.equal(printed.stdout.includes('name: hb-guide'), false, 'front matter is not printed');

  fs.rmSync(path.join(projectArchive(dir), rel.id), { recursive: true, force: true });
  const recovered = hb(dir, 'guide');
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.ok(recovered.stdout.includes('## When something refuses or blocks'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(projectArchive(dir), rel.id, 'release.json'), 'utf8')).estimate, undefined);

  fs.rmSync(path.join(projectArchive(dir), rel.id, GUIDE_DIR), { recursive: true, force: true });
  const missing = hb(dir, 'guide');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /has no hb-guide skill/);
});

test('AC12: hb guide with no active release exits 1 and names the missing step', () => {
  const dir = guideProject();
  const none = hb(dir, 'guide');
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no active release in this project; run hb apply first/);
});

test('DH-2873: hb guide prints one page or one section of it, from the hb that is called and not from the release', () => {
  const dir = copyOf(base.dir);
  const release = buildOf(dir);
  install(dir, release.dir);
  // DH-3173: an older release keeps its own copies of the pages and of the index.
  const old = path.join(projectArchive(dir), releaseOf(release).id, GUIDE_DIR);
  for (const f of ['guide.md', 'guide/soak.md']) writeFile(path.join(old, f), 'An older text.\n');
  const print = (page) => {
    const run = hb(dir, 'guide', page);
    assert.equal(run.status, 0, run.stderr);
    assert.doesNotMatch(run.stderr, /this page describes/, 'this hb built the release');
    return run.stdout;
  };
  const copy = fs.readFileSync(path.join(repoRoot, 'docs/guide/soak.md'), 'utf8');
  for (const page of ['soak', 'docs/guide/soak.md', 'docs\\guide\\soak.md']) assert.equal(print(page), copy, page);
  assert.equal(print('guide'), builtIndex().toString(), 'the index');
  // A link to another page is the command that prints it; a place on the same page stays a link.
  assert.ok(print('cloud-session').includes('one from that list (Landing privacy (`hb guide landing-privacy`)).'));
  assert.ok(print('cloud-session#from-an-empty-folder-to-a-landed-task').includes('`checkSetup` (`hb guide checks#check-setup`)'));

  const setup = print('checks#check-setup');
  assert.ok(setup.startsWith('## Check setup\n'), setup.slice(0, 80));
  assert.equal(setup.match(/^## /gm).length, 1, 'it ends before the next heading of its rank');
  const reset = print('docs/guide/models.md#subscription-reset');
  assert.ok(reset.startsWith('<a name="subscription-reset"></a>\n'), reset.slice(0, 80));
  assert.ok(reset.includes('**Subscription reset.**'));
  assert.equal(reset.match(/<a (?:name|id)=/g).length, 1, 'it ends before the next named place');
  // A place inside a paragraph starts there, not at the paragraph's first word.
  assert.ok(print('tasks#recovering-an-integration').startsWith('<a id="recovering-an-integration"></a>An interrupted unbound launch'));
  assert.equal(print('soak#no-such-section'), copy, 'a section the page lacks gives the whole page');
});

test('DH-2873: hb guide <page> needs no release and no release folder, and lists the pages for an unknown name', () => {
  const none = guideProject();
  const own = fs.readFileSync(path.join(repoRoot, 'docs/guide/soak.md'), 'utf8');
  const first = hb(none, 'guide', 'soak');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, own);
  for (const page of ['nosuch', '../../package', 'guide/', '']) {
    const refused = hb(none, 'guide', page);
    assert.equal(refused.status, 1, page);
    assert.equal(refused.stdout, '', page);
    assert.match(refused.stderr, /the guide has no page .*; its pages: .*\bgetting-started, .*\bguide, .*\bmodels, /, page);
  }

  const dir = copyOf(base.dir);
  const release = buildOf(dir);
  install(dir, release.dir);
  const stored = path.join(projectArchive(dir), releaseOf(release).id);
  fs.rmSync(stored, { recursive: true });
  assert.equal(hb(dir, 'guide', 'soak').stdout, own, 'a release whose folder is missing');
  assert.equal(fs.existsSync(stored), false, 'reading a page rebuilds nothing');
});

test('AC12: a damaged stored release is named with the step that rebuilds it, and that step restores it', async () => {
  const dir = copyOf(base.dir);
  const release = buildOf(dir);
  install(dir, release.dir);
  const rel = releaseOf(release);
  const stored = path.join(projectArchive(dir), rel.id);
  fs.appendFileSync(path.join(stored, 'policy.md'), '\ndamaged\n');

  const damaged = hb(dir, 'guide');
  assert.equal(damaged.status, 1);
  assert.match(damaged.stderr, /is not whole, and a file in it was changed or added/);
  assert.match(damaged.stderr, /next: move what you added out of \.hornbook\/releases\/\S+, then remove that folder; hb doctor then builds it again/);
  assert.ok(fs.existsSync(path.join(stored, 'policy.md')), 'the damaged folder stays until someone moves it');

  // hb sync installs the release's pinned tools; this fixture pins none, so the step runs offline.
  const kept = path.join(tmp, `damaged-${++n}`);
  fs.renameSync(stored, kept);
  const repaired = hb(dir, 'sync');
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.ok(readRelease(dir, rel.id).release, 'the rebuilt release verifies');
  const guide = hb(dir, 'guide');
  assert.equal(guide.status, 0, guide.stderr);
  assert.ok(guide.stdout.includes('## When something refuses or blocks'));
  assert.ok(fs.readFileSync(path.join(kept, 'policy.md'), 'utf8').endsWith('damaged\n'), 'the moved copy keeps its damage');
});

test('AC13: README and docs/guide.md name the generated hb-guide skill and hb guide', () => {
  for (const file of ['docs/readme-reference.md', 'docs/guide.md']) {
    const text = file === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(repoRoot, file), 'utf8');
    assert.ok(text.includes('hb-guide'), `${file} names hb-guide`);
    assert.ok(text.includes('hb guide'), `${file} names hb guide`);
  }
});

const NEWER = { agent: '---\nname: hb-guide\ndescription: newer\n---\n# Newer guide\n\n{{map}}\n', guide: 'newer guide\n' };

test('C1: a same-id rebuild with newer guide documents keeps the release folder and reports the difference', async () => {
  const dir = copyOf(base.dir);
  const again = await buildRelease(dir, { guideSources: NEWER });
  assert.equal(again.unchanged, true);
  assert.equal(again.guideDiffers, true);
  assert.equal(again.dir, buildOf(dir).dir);
  assert.equal(releaseOf(again).content, releaseOf(base.release).content);
  assert.equal(Buffer.compare(fs.readFileSync(path.join(again.dir, GUIDE_DIR, 'guide.md')), builtIndex()), 0, 'the stored guide is not rewritten');
  assert.equal(skillOf(again).includes('# Newer guide'), false);
});

test('C1: a same-id install with newer guide documents leaves the stored release and the active copies unchanged', async () => {
  const dir = copyOf(base.dir);
  install(dir, buildOf(dir).dir);
  const newer = await buildRelease(dir, { outDir: path.join(tmp, `newer-${++n}`), guideSources: NEWER });
  const id = releaseOf(newer).id;
  assert.equal(releaseOf(newer).content, releaseOf(base.release).content);
  assert.deepEqual(install(dir, newer.dir, { activateNow: false }), { id, activated: false });
  const again = install(dir, newer.dir);
  assert.equal(again.noop, true, 'the same release is not activated again');
  const builder = builtIndex();
  assert.equal(Buffer.compare(fs.readFileSync(path.join(projectArchive(dir), id, GUIDE_DIR, 'guide.md')), builder), 0);
  assert.equal(Buffer.compare(fs.readFileSync(path.join(dir, '.claude/skills/hb-guide/guide.md')), builder), 0);
  assert.deepEqual(verify(dir), []);
});

test('D1: an installed workflow gate verifies its digest with the hb-guide skill present in the project', async () => {
  const dir = copyOf(base.dir);
  const release = buildOf(dir);
  install(dir, release.dir);
  assert.ok(fs.existsSync(path.join(dir, '.claude/skills/hb-guide/SKILL.md')));
  const yaml = walk(path.join(dir, '.archon/workflows/hornbook')).find((f) => f.endsWith('hornbook-selftest.yaml'));
  const call = fs.readFileSync(path.join(dir, '.archon/workflows/hornbook', yaml), 'utf8').match(/gate\.mjs verify (\S+) ([0-9a-f]{64})/);
  assert.ok(call, 'the workflow embeds a verify call');
  const gate = spawnSync(process.execPath, ['.archon/workflows/hornbook/.shared/gate.mjs', 'verify', call[1], call[2]], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /verified/);
});

test('AC14: the content hash ignores the guide but still catches a changed policy', async () => {
  const dir = copyOf(base.dir);
  const release = buildOf(dir);
  install(dir, release.dir);
  const rel = releaseOf(release);
  const installed = path.join(projectArchive(dir), rel.id);
  const guideFile = path.join(installed, GUIDE_DIR, 'guide.md');
  const original = fs.readFileSync(guideFile);
  fs.appendFileSync(guideFile, '\nedited\n');
  assert.ok(readRelease(dir, rel.id).release, 'a guide edit still verifies');
  fs.writeFileSync(guideFile, original);

  const policyFile = path.join(installed, 'policy.md');
  fs.appendFileSync(policyFile, '\nedited\n');
  assert.equal(readRelease(dir, rel.id).mismatch, true);
});

test('AC14: a release built from seam sources has the same content, and recovery restores the builder documents', async () => {
  const dir = copyOf(base.dir);
  const seam = path.join(tmp, `seam-${++n}`);
  const seamed = await buildRelease(dir, { outDir: seam, guideSources: { agent: '---\nname: hb-guide\ndescription: seam\n---\n# Seam\n\n{{map}}\n', guide: 'seam guide\n' } });
  assert.equal(releaseOf(seamed).content, releaseOf(base.release).content);
  assert.equal(fs.readFileSync(path.join(seamed.dir, GUIDE_DIR, 'guide.md'), 'utf8'), 'seam guide\n');
  assert.ok(skillOf(seamed).startsWith('---\n'));
  assert.ok(skillOf(seamed).includes('# Seam'));
  assert.ok(skillOf(seamed).includes(releaseOf(seamed).id), 'the seam skill still gets the release map');
  assert.equal(path.dirname(seamed.dir), seam);
  install(dir, seamed.dir);
  fs.rmSync(path.join(projectArchive(dir), releaseOf(seamed).id), { recursive: true, force: true });
  assert.equal(await recoverRelease(dir), true);
  const restored = path.join(projectArchive(dir), releaseOf(seamed).id);
  assert.equal(Buffer.compare(fs.readFileSync(path.join(restored, GUIDE_DIR, 'guide.md')), builtIndex()), 0);
  assert.ok(skillOf({ dir: restored }).includes('## This release'));
});

test('AC14: recovery fails with a content mismatch when a component changed', async () => {
  const dir = copyOf(base.dir);
  const release = buildOf(dir);
  install(dir, release.dir);
  const rel = releaseOf(release);
  fs.rmSync(path.join(projectArchive(dir), rel.id), { recursive: true, force: true });
  assert.equal(await recoverRelease(dir), true, 'an unchanged project recovers first');
  // recoverRelease returns at once while the release folder exists, so the negative case removes it again.
  fs.rmSync(path.join(projectArchive(dir), rel.id), { recursive: true, force: true });
  writeFile(path.join(dir, 'mine/my-skill/SKILL.md'), '---\nname: my-skill\ndescription: x\n---\nchanged\n');
  await assert.rejects(recoverRelease(dir), /rebuilt release content or lock mismatch/);
});

test('DH29-01: a run whose baseline ledger recorded an older guide still passes after recovery rebuilds the guide', async () => {
  const dir = copyOf(base.dir);
  const release = buildOf(dir);
  install(dir, release.dir);
  const rel = releaseOf(release);
  // The ledger a run's baseline commit holds: its guide copies as they were installed then.
  const baseline = readLedger(dir);
  const guideKeys = Object.keys(baseline.files).filter((k) => k.includes('/hb-guide/'));
  assert.equal(guideKeys.length, 4, 'the ledger holds the short guide and the index on both surfaces');
  // A guide changed together with its own ledger is accepted as well: no release attests the guide's text, so the
  // run's baseline and the gate's drift check are its evidence (see ledgerProblems).
  const older = { ...baseline, files: { ...baseline.files, ...Object.fromEntries(guideKeys.map((k) => [k, 'f'.repeat(64)])) } };
  fs.rmSync(path.join(projectArchive(dir), rel.id), { recursive: true, force: true });
  assert.equal(await recoverRelease(dir), true);
  const found = readRelease(dir, rel.id);
  assert.deepEqual(ledgerProblems(found.release, found.dir, older), []);
  assert.deepEqual(ledgerProblems(found.release, found.dir, baseline), []);
  // DH-3173: an older hb installed the pages too, and the release rebuilt by this one holds none. Any other extra file still counts.
  const listing = (...rels) => ({ ...baseline, files: { ...baseline.files, ...Object.fromEntries(rels.map((rel) => [rel, 'f'.repeat(64)])) } });
  const old = ['checks', 'customising', 'findings', 'getting-started', 'landing', 'maintainers', 'models', 'overview', 'parallel', 'roles', 'runs', 'soak', 'tasks', 'uninstall', 'updating']
    .flatMap((page) => ['.claude', '.agents'].map((folder) => `${folder}/skills/hb-guide/guide/${page}.md`));
  assert.deepEqual(ledgerProblems(found.release, found.dir, listing(...old)), []);
  // A page beside a ledger without that old set was planted.
  assert.deepEqual(ledgerProblems(found.release, found.dir, listing('.claude/skills/hb-guide/guide/soak.md')), ['.claude/skills/hb-guide/guide/soak.md']);
  const extra = ['.claude/skills/hb-guide/guide/soak.sh', '.claude/skills/hb-guide/extra.md', '.claude/skills/my-skill/guide/soak.md'];
  assert.deepEqual(ledgerProblems(found.release, found.dir, listing(...old, ...extra)), extra);
  const changed = { ...baseline, files: { ...baseline.files, '.claude/skills/my-skill/SKILL.md': 'f'.repeat(64) } };
  assert.deepEqual(ledgerProblems(found.release, found.dir, changed), ['.claude/skills/my-skill/SKILL.md']);
});

test('DH29-01: a baseline ledger with no built-in guide copies is reported, and a component-provided hb-guide is compared in full', async () => {
  const dir = copyOf(base.dir);
  const release = buildOf(dir);
  install(dir, release.dir);
  const baseline = readLedger(dir);
  const guideKeys = Object.keys(baseline.files).filter((k) => k.includes('/hb-guide/'));
  const found = readRelease(dir, releaseOf(release).id);
  const without = { ...baseline, files: Object.fromEntries(Object.entries(baseline.files).filter(([k]) => !guideKeys.includes(k))) };
  assert.deepEqual(ledgerProblems(found.release, found.dir, without).sort(), [...guideKeys].sort());

  const legacy = path.join(tmp, `legacy-ledger-${++n}`);
  fs.cpSync(release.dir, legacy, { recursive: true });
  const rel = releaseOf({ dir: legacy });
  rel.skills['hb-guide'] = { surfaces: ['claude'], component: 'mine', reuse: false };
  fs.rmSync(path.join(legacy, 'LICENSES.md')); // a release built before the guide has no licence manifest
  rel.content = treeHash(legacy, walk(legacy).filter((f) => f !== 'release.json' && f !== 'harness.lock.json'));
  writeJson(path.join(legacy, 'release.json'), rel);
  const other = copyOf(base.dir);
  install(other, legacy);
  const ledger = readLedger(other);
  const legacyFound = readRelease(other, rel.id);
  assert.deepEqual(ledgerProblems(legacyFound.release, legacyFound.dir, ledger), []);
  const key = Object.keys(ledger.files).find((k) => k.startsWith('.claude/skills/hb-guide/'));
  assert.ok(key, 'the legacy guide is in the ledger');
  assert.deepEqual(ledgerProblems(legacyFound.release, legacyFound.dir, { ...ledger, files: { ...ledger.files, [key]: 'f'.repeat(64) } }), [key]);
});

test('DH29-04: a multi-line description is carried verbatim in its bullet, and the bullet appears once', async () => {
  const skill = skillOf(await buildRelease(guideProject({ workflowsPath: (dir) => {
    const copy = path.join(dir, 'workflows');
    fs.cpSync(components('workflows'), copy, { recursive: true });
    const file = path.join(copy, 'hornbook-selftest', 'hornbook-selftest.yaml');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^description: .*\n/m, 'description: |\n  Proves the gates.\n  A second line.\n'));
    return copy;
  } })));
  assert.ok(skill.includes('- `hornbook-selftest`: Proves the gates.\nA second line.\n  Gates: `'), 'the value is in the generated skill, exactly');
  assert.equal(skill.split('\n').filter((l) => l.startsWith('- `hornbook-selftest`')).length, 1, 'one bullet');
});

test('DH29-04: a quoted description key builds, and its value is the bullet text', async () => {
  const release = await buildRelease(guideProject({ workflowsPath: (dir) => {
    const copy = path.join(dir, 'workflows');
    fs.cpSync(components('workflows'), copy, { recursive: true });
    const file = path.join(copy, 'hornbook-selftest', 'hornbook-selftest.yaml');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^description: .*\n/m, "'description': Valid workflow description\n"));
    return copy;
  } }));
  assert.ok(entryOf(skillOf(release), 'hornbook-selftest').includes(': Valid workflow description\n  Gates: '));
});

test('DH29-04: renderGuide carries each description value verbatim in its bullet, as the skill holds it', () => {
  const agent = '---\nname: hb-guide\ndescription: d\n---\n{{map}}\n';
  const render = (text) => renderGuide({ ...facts(), gates: { wf: ['g1'] }, descriptions: { wf: text } }, { agent, guide: 'g' }).skill;
  for (const text of ['Plain value, with `code`.', ' lead and trail ', 'first\nsecond', 'a ``` fence and\n  an indented line', 'x\n````\ny']) {
    assert.ok(render(text).includes(`- \`wf\`: ${text}\n  Gates: \`g1\`. Run: \`hb run wf\`.`), JSON.stringify(text));
  }
});

test('DH29-01: a release folder without its built-in guide, with a ledger that omits the copies, is refused', async () => {
  const dir = copyOf(base.dir);
  const release = buildOf(dir);
  install(dir, release.dir);
  const rel = releaseOf(release);
  const guide = ['.claude', '.agents'].flatMap((root) => ['SKILL.md', 'guide.md'].map((f) => `${root}/skills/hb-guide/${f}`));
  const empty = path.join(tmp, `empty-release-${++n}`);
  fs.mkdirSync(empty);
  assert.deepEqual(ledgerProblems(rel, empty, { files: {}, preexisting: {}, reused: {} }).sort(), [...guide].sort());
  const bare = path.join(tmp, `bare-${++n}`);
  fs.cpSync(release.dir, bare, { recursive: true });
  fs.rmSync(path.join(bare, GUIDE_DIR), { recursive: true, force: true });
  const baseline = readLedger(dir);
  const without = { ...baseline, files: Object.fromEntries(Object.entries(baseline.files).filter(([k]) => !k.includes('/hb-guide/'))) };
  assert.deepEqual(ledgerProblems(rel, bare, without).sort(), [...guide].sort());
});

test('AC14: a release built before the built-in guide still hashes every file, including its guide folder', async () => {
  const dir = copyOf(base.dir);
  const legacy = path.join(tmp, `legacy-${++n}`);
  fs.cpSync(buildOf(dir).dir, legacy, { recursive: true });
  const rel = releaseOf({ dir: legacy });
  // Before the built-in guide, a component's own skill named hb-guide was part of the content hash.
  rel.skills['hb-guide'] = { surfaces: ['claude'], component: 'mine', reuse: false };
  fs.rmSync(path.join(legacy, 'LICENSES.md')); // a release built before the guide has no licence manifest
  rel.content = treeHash(legacy, walk(legacy).filter((f) => f !== 'release.json' && f !== 'harness.lock.json'));
  writeJson(path.join(legacy, 'release.json'), rel);
  install(dir, legacy, { activateNow: false });
  assert.ok(readRelease(dir, rel.id).release, 'the legacy release verifies with its whole tree');
  fs.appendFileSync(path.join(projectArchive(dir), rel.id, GUIDE_DIR, 'guide.md'), '\nedited\n');
  assert.equal(readRelease(dir, rel.id).mismatch, true, 'an edit to a guide file in a legacy release is caught');
});

const facts = () => ({ id: 'x-1.0.0', lockFingerprint: 'f'.repeat(64), builder: { version: '9.9.9' }, components: {}, gates: {}, descriptions: {}, checks: {}, usage: 'hb <command>' });

test('AC15: a missing guide source, an unknown token and a skills/hb-guide collision each fail clearly', async () => {
  const empty = path.join(tmp, `empty-${++n}`);
  fs.mkdirSync(empty);
  assert.throws(() => readGuideSources(empty), /missing guide source docs\/agent-guide\.md/);
  assert.throws(() => renderGuide(facts(), { agent: '---\nname: hb-guide\n---\n{{bogus}} {{map}}', guide: 'g' }), /unknown token \{\{bogus\}\}/);
  assert.throws(() => renderGuide(facts(), { agent: 'no map here', guide: 'g' }), /must hold \{\{map\}\}/);

  const dir = guideProject({ extra: (dir) => {
    const clashDir = path.join(dir, 'clash-src');
    writeFile(path.join(clashDir, 'hb-guide/SKILL.md'), '---\nname: hb-guide\ndescription: theirs\n---\ntheirs\n');
    return { clash: { kind: 'skills', source: { type: 'local', path: clashDir } } };
  } });
  await assert.rejects(buildRelease(dir), /already provides hb-guide/);
});

test('AC15: renderGuide with the seam returns the supplied guide text unchanged', () => {
  const guide = 'line one\r\n{{not a token here, only in agent text}}\n';
  const out = renderGuide(facts(), { agent: '---\nname: hb-guide\ndescription: d\n---\n{{map}}\n', guide });
  assert.equal(out.guide, guide);
});


test('installed surfaces expose the guide and coordinator update playbook', async () => {
  const dir = guideProject({ extra: {
    delivery: { kind: 'plugin', source: { type: 'local', path: components('delivery') }, codexSkills: ['hb-delivery'] },
  } });
  const release = await buildRelease(dir);
  install(dir, release.dir);
  for (const surface of ['.agents', '.claude']) {
    const guide = fs.readFileSync(path.join(dir, surface, 'skills/hb-guide/SKILL.md'), 'utf8');
    const playbookPath = surface === '.claude' ? 'skills/hb-delivery/skills/hb-delivery/coordinator-playbook.md' : 'skills/hb-delivery/coordinator-playbook.md';
    const playbook = fs.readFileSync(path.join(dir, surface, playbookPath), 'utf8');
    assert.match(guide, /update instructions/);
    assert.match(guide, /coordinator playbook/);
    assert.match(playbook, /hb diff/);
  }
  assert.match(hb(dir, 'guide').stdout, /update instructions/);
});

// DH-177: the owner asked for the update check in the installed guidance, with the existing authority boundaries kept.
test('DH-177: the generated and installed hb-guide and playbook carry the update rule and its boundaries', async () => {
  const dir = guideProject({ extra: {
    delivery: { kind: 'plugin', source: { type: 'local', path: components('delivery') }, codexSkills: ['hb-delivery'] },
  } });
  const release = await buildRelease(dir);
  install(dir, release.dir);
  const concepts = [
    [/at least once a week/i, 'weekly check'],
    [/`hb outdated`/, 'the command'],
    [/release notes/i, 'release notes'],
    [/tracked normal task/i, 'tracked normal task'],
    [/checks/i, 'checks'],
    [/activat\w* right after it lands, with runs in flight/i, 'activation right after landing, with runs in flight (DH-1710)'],
    [/update delta/i, 'update delta'],
    [/recorded spend/i, 'spend boundary'],
    [/publication or new-recipient/i, 'publication and new-recipient authority'],
    [/global host software/i, 'no automatic global update'],
  ];
  const assertCarries = (text, where) => {
    for (const [pattern, label] of concepts) assert.match(text, pattern, `${where} names the ${label}`);
  };
  const generated = skillOf(release);
  assertCarries(generated, 'the generated hb-guide SKILL.md');
  assertCarries(hb(dir, 'guide', 'updating').stdout, 'hb guide updating');
  for (const surface of ['.agents', '.claude']) {
    const skills = path.join(dir, surface, 'skills');
    assert.equal(fs.readFileSync(path.join(skills, 'hb-guide/SKILL.md'), 'utf8'), generated, `${surface}: the installed SKILL.md is the generated one`);
    assert.ok(fs.readFileSync(path.join(skills, 'hb-guide/guide.md'), 'utf8').includes('`hb guide updating`'), `${surface}: the index names the page`);
    const playbook = surface === '.claude' ? 'hb-delivery/skills/hb-delivery/coordinator-playbook.md' : 'hb-delivery/coordinator-playbook.md';
    assertCarries(fs.readFileSync(path.join(skills, playbook), 'utf8'), `${surface} coordinator playbook`);
    assert.match(fs.readFileSync(path.join(skills, playbook), 'utf8'), /Existing task roles and recorded owner or delegate authority continue to govern acceptance/, `${surface}: recorded acceptance authority is preserved`);
  }
});
