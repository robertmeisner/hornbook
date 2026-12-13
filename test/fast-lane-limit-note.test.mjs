// DH-2003: the builder of a fast-lane task reads the size limits in force before it starts. The task's derived fastLane
// holds the four limits, and a hornbook-task run of it carries one run-input note naming them; a task on the full route
// gets no such note.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { prepareRun, readRunInput, writeDeliveryLine } from '../src/archon.mjs';
import { fixtures, git, task } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ACTOR = 'claude:tester';
const ID = `T-${process.pid}${randomBytes(4).readUInt32BE()}`;
const PLATFORM = `${process.platform}-${process.arch}`;

// A linked node binary under tools/archon/ is the stand-in Archon; a --require shim answers its run list.
const archonRoot = fs.mkdtempSync(path.join(TEST_TMP, 'hb-limit-note-archon-'));
const home = path.join(archonRoot, 'home');
const bin = path.join(home, `.dev-harness/tools/archon/test/${path.basename(process.execPath)}`);
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const shim = path.join(archonRoot, 'shim.cjs');
fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const [sub] = process.argv.slice(2);
  if (sub === 'runs' || sub === 'status') require('fs').writeSync(1, JSON.stringify({ runs: [] }));
  process.exit(0);
}`);

const commit = (dir, message) => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', message);
  return git(dir, 'rev-parse', 'HEAD');
};

// A project whose active release names the stand-in Archon and whose task script answers `show` from stub.json: a claimed
// task, built once for the file, with the derived fastLane each case gives it.
const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-limit-note-'));
const remote = path.join(root, 'remote.git');
git(root, 'init', '-q', '--bare', '-b', 'main', remote);
const project = path.join(root, 'p');
git(root, 'clone', '-q', remote, project);
git(project, 'config', 'user.name', 'tester');
git(project, 'config', 'user.email', 'tester@example.com');
fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
fs.writeFileSync(path.join(project, '.git/info/exclude'), '.harness/bin/\n.harness/stub.json\n.harness/active.json\n.archon/\n');
fs.writeFileSync(path.join(project, '.harness/.gitignore'), 'releases/\n');
fs.writeFileSync(path.join(project, 'README.md'), 'readme\n');
fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'rel-B', files: {} }));
const head = commit(project, 'release B');
git(project, 'push', '-q', 'origin', 'main', `main:refs/heads/hb/task/${ID}`);
fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'rel-B', history: [] }));
fs.mkdirSync(path.join(project, '.harness/releases/rel-B'), { recursive: true });
fs.writeFileSync(path.join(project, '.harness/releases/rel-B/release.json'), JSON.stringify({
  id: 'rel-B', archon: { effort: 'max' }, tools: { archon: { version: 'test', bin: { [PLATFORM]: path.basename(process.execPath) } } },
}));
const shared = path.join(project, '.archon/workflows/hornbook/.shared');
fs.mkdirSync(shared, { recursive: true });
fs.mkdirSync(path.join(project, '.archon/workflows/hornbook/hornbook-task'), { recursive: true });
fs.writeFileSync(path.join(shared, 'identity.json'), JSON.stringify({ release: 'rel-B' }));
fs.writeFileSync(path.join(project, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), 'workflow');
fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `import fs from 'node:fs';
const stub = JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'));
process.stdout.write(JSON.stringify(stub[process.argv[2]]));
`);

// Starts a build of the stub task whose derived fastLane is `fastLane`, with the stand-in Archon, and returns its run input.
function startRunInput(fastLane) {
  const claim = { actor: { id: ACTOR }, baseline: head };
  fs.writeFileSync(path.join(project, '.harness/stub.json'), JSON.stringify({
    show: { id: ID, version: 'f'.repeat(64), derived: { version: 'f'.repeat(64), claim, batchBaseline: head, gates: [{ into: 'IMPLEMENTING', ok: true }], fastLane },
      meta: { title: 'Limit note fixture', integration: '' },
      sections: { description: 'd', scope: 's', excluded: 'e', acceptance: [{ text: 'a' }], dod: [{ text: 'd' }], plan: 'p' } },
  }));
  const saved = { ARCHON_HOME: process.env.ARCHON_HOME, HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, error: console.error };
  process.env.ARCHON_HOME = path.join(archonRoot, 'archon');
  process.env.HB_HOME = home;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  console.error = () => {};
  try {
    const workflow = 'hornbook-task';
    const { message, deliveryLaunch } = prepareRun(project, workflow, '', { task: ID, actor: ACTOR });
    // Bind this intent as the launcher would before the fixture prepares another build.
    writeDeliveryLine(project, { workflow, deliveryLaunch, run: randomUUID() });
    return readRunInput(message);
  } finally {
    console.error = saved.error;
    for (const k of ['ARCHON_HOME', 'HB_HOME', 'NODE_OPTIONS']) { const v = saved[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

const derivedFastLane = (dir) => task(dir, ['show', 'DH-1', '--json']).derived.fastLane;

// A real ledger task put on the short route under a project limit of 2 source files, claimed for its build.
const short = fixtures.tasks(1).project;
task(short, ['set', 'fastLane', '{"enabled":true,"maxFiles":2}'], { as: 'human:robert' });
task(short, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
task(short, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
task(short, ['claim', 'DH-1'], { as: 'codex:w1' });

test('a fast-lane task holds the limits in force, with the project\'s own lower maxFiles', () => {
  assert.deepEqual(derivedFastLane(short).limits, { maxFiles: 2, maxLines: 300, maxSupportFiles: 6, maxSupportLines: 600 });
});

test('a build of a fast-lane task carries one note naming its limits, the support files and the step when it cannot fit', () => {
  const notes = startRunInput(derivedFastLane(short));
  assert.equal(notes.length, 1, JSON.stringify(notes));
  const [note] = notes;
  assert.match(note, /at most 2 source files and 300 source lines/);
  assert.match(note, /at most 6 support files and 600 support lines/);
  for (const part of ['test/', 'tests/', 'docs/', 'changelog.d/', '.changeset/', '.test.', 'README.md', 'CHANGELOG']) assert.ok(note.includes(part), part);
  assert.match(note, /harness-managed files .* may not change/i);
  assert.match(note, /stop before the checks with a coordinator: item that names the files it needs/);
});

test('a build of a task on the full route gets no limit note', () => {
  // Never put on the short route.
  const plain = fixtures.claimed().project;
  assert.equal(derivedFastLane(plain), null);
  assert.deepEqual(startRunInput(derivedFastLane(plain)), []);
  // Put on the short route, then returned to the full route by its coordinator.
  const { project: returned } = fixtures.tasks(1);
  task(returned, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(returned, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  task(returned, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(returned, ['fast-lane', 'DH-1', '--full'], { as: 'claude:coord' });
  assert.equal(derivedFastLane(returned), null);
  assert.deepEqual(startRunInput(derivedFastLane(returned)), []);
});
