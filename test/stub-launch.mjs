// A launch of one stub task with a stand-in Archon, for tests of what a build is told and prints before it starts.
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { writeDeliveryLine } from '../src/verdict-recording.mjs';
import { git } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { sealRelease } from './release-fixture.mjs';

const ACTOR = 'claude:tester';
export const ID = `T-${process.pid}${randomBytes(4).readUInt32BE()}`;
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
sealRelease(path.join(project, '.harness/releases/rel-B'));
const shared = path.join(project, '.archon/workflows/hornbook/.shared');
fs.mkdirSync(shared, { recursive: true });
fs.mkdirSync(path.join(project, '.archon/workflows/hornbook/hornbook-task'), { recursive: true });
fs.writeFileSync(path.join(shared, 'identity.json'), JSON.stringify({ release: 'rel-B' }));
fs.writeFileSync(path.join(project, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), 'workflow');
fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `import fs from 'node:fs';
const stub = JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'));
process.stdout.write(JSON.stringify(stub[process.argv[2]]));
`);

// Starts a build of the stub task with the stand-in Archon: `fastLane` is its derived lane, `aims` what `hb task show`
// says of its size, `buildModels` the active release's record of the model that builds. Returns the run message and what
// the launch printed before the start.
export function startBuild({ fastLane = null, aims, buildModels } = {}) {
  const claim = { actor: { id: ACTOR }, baseline: head };
  const releaseFile = path.join(project, '.harness/releases/rel-B/release.json');
  const { buildModels: _, ...release } = JSON.parse(fs.readFileSync(releaseFile, 'utf8'));
  fs.writeFileSync(releaseFile, JSON.stringify({ ...release, ...(buildModels && { buildModels }) }));
  fs.writeFileSync(path.join(project, '.harness/stub.json'), JSON.stringify({
    show: { id: ID, version: 'f'.repeat(64), derived: { version: 'f'.repeat(64), claim, batchBaseline: head, gates: [{ into: 'IMPLEMENTING', ok: true }], fastLane },
      meta: { title: 'Limit note fixture', integration: '' }, ...(aims && { aims }),
      sections: { description: 'd', scope: 's', excluded: 'e', acceptance: [{ text: 'a' }], dod: [{ text: 'd' }], plan: 'p' } },
  }));
  const saved = { ARCHON_HOME: process.env.ARCHON_HOME, HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, error: console.error };
  const said = [];
  process.env.ARCHON_HOME = path.join(archonRoot, 'archon');
  process.env.HB_HOME = home;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  console.error = (line) => said.push(String(line));
  try {
    const workflow = 'hornbook-task';
    const { message, deliveryLaunch } = prepareRun(project, workflow, '', { task: ID, actor: ACTOR });
    // Bind this intent as the launcher would before the fixture prepares another build.
    writeDeliveryLine(project, { workflow, deliveryLaunch, run: randomUUID() });
    return { message, said };
  } finally {
    console.error = saved.error;
    for (const k of ['ARCHON_HOME', 'HB_HOME', 'NODE_OPTIONS']) { const v = saved[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
