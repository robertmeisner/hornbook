// The real-Archon historical recovery fixture shared by the files that check a failed task run recorded after a newer
// activation: the historical host built once per file, and a project whose task run failed on an older release.
import { historicalRevision, retainedHost } from './historical-revision.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runWorkflow } from '../src/run-start.mjs';
import { importHost } from '../src/host.mjs';
import { treeHash, walk } from '../src/util.mjs';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { engineAsset, engineFacts, enginePath, HISTORICAL_ENGINE, pinnedEngine, thawWorkflowSources } from './archon-fixtures.mjs';

export const platform = `${process.platform}-${process.arch}`;
// The two record contracts the verified reader supports: the retained engine and the current pin (DH-1153).
export const CASE = [HISTORICAL_ENGINE.version, pinnedEngine().version]
  .filter((version) => engineFacts(version).assets[platform])
  .map((version) => {
    const { name, sha256 } = engineAsset(version);
    return { version, files: [name, sha256] };
  });

// The historical host, its workflow and the record schema are the same for every engine case, and unpacking them from Git
// and importing the host cost seconds; build them once per file under `shared` and copy the host into each case
// (docs/testing.md, "The helpers", where a costly fixture is built once per file).
export function historicalHost(shared) {
  const revision = historicalRevision(process.cwd(), retainedHost);
  const historical = path.join(shared, 'historical');
  fs.mkdirSync(historical);
  const archive = spawnSync('git', ['archive', revision, 'bin', 'src', 'components/backlog/lib', 'package.json', '.harness/releases/hornbook-0.12.127/archon/harness/.shared'], { cwd: process.cwd(), maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  assert.equal(archive.status, 0, String(archive.stderr));
  const unpack = spawnSync('tar', ['-xf', '-'], { cwd: historical, input: archive.stdout, windowsHide: true });
  assert.equal(unpack.status, 0, String(unpack.stderr));
  const builder = { revision, fingerprint: treeHash(historical, walk(historical).filter((f) => /^(bin|src)\/|^package\.json$/.test(f))) };
  const hostHome = path.join(shared, 'host-home');
  // The store name is chosen from the folders present, so make the legacy one the cases use before importing there.
  fs.mkdirSync(path.join(hostHome, '.dev-harness'), { recursive: true });
  importHost(process.cwd(), builder, { HB_HOME: hostHome });
  const original = git(process.cwd(), 'show', `${revision}:.harness/releases/hornbook-0.12.127/archon/harness/harness-task/harness-task.yaml`);
  const reviewSchema = original.match(/^  - id: review-r1\n[\s\S]*?^(    output_format:\n[\s\S]*?)(?=^    prompt:)/m)?.[1];
  assert.ok(reviewSchema);
  const workflow = `name: harness-task\ndescription: model-free failed task fixture\nnodes:\n  - id: provenance # hb:gate\n    bash: |\n      node .archon/workflows/harness/.shared/gate.mjs provenance "$ARTIFACTS_DIR" "$WORKFLOW_ID" harness-task "$ARGUMENTS"\n      node .archon/workflows/harness/.shared/gate.mjs run-message "$ARTIFACTS_DIR" "$ARGUMENTS"\n  - id: implement\n    depends_on: [provenance]\n    bash: |\n      mkdir -p "$ARTIFACTS_DIR/suggestions"\n      echo '[{"kind":"harness","change":"Improve fixture guidance","evidence":"fixture"}]' > "$ARTIFACTS_DIR/suggestions/implement.json"\n      exit 1\n  - id: review-r1\n    depends_on: [implement]\n${reviewSchema}    bash: echo unused\n`;
  return { historical, builder, hostHome, workflow };
}

// A project whose harness-task run of DH-1 failed on release `genuine-old` with the real pinned Archon `version`, under
// HB_HOME and ARCHON_HOME set to folders in `root` (the caller restores both with `restore`). `install(id)` installs and
// activates another release on the same engine; docs/costs.md holds the marked placeholder `old`.
export async function failedTaskRun({ version, files }, host, root) {
  const installed = enginePath(version);
  assert.ok(installed && fs.existsSync(installed), `pinned Archon ${version} executable is required at ${installed ?? `an unsupported platform (${platform})`}`);
  assert.equal(createHash('sha256').update(fs.readFileSync(installed)).digest('hex'), files[1]);
  const { project } = setup(1);
  const home = path.join(root, 'home');
  fs.cpSync(host.hostHome, home, { recursive: true });
  const target = path.join(home, '.dev-harness/tools/archon', version, files[0]);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // Linked, not copied: the pinned Archon is only executed. A copy needs its own mode; a link shares the installed one.
  try { fs.linkSync(installed, target); } catch { fs.copyFileSync(installed, target); fs.chmodSync(target, 0o755); }
  const base = path.join(root, 'archon-home');
  const oldEnv = { HB_HOME: process.env.HB_HOME, ARCHON_HOME: process.env.ARCHON_HOME };
  const restore = () => {
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    thawWorkflowSources(base);
  };
  process.env.HB_HOME = home;
  process.env.ARCHON_HOME = base;
  try {
    const tools = { archon: { version, bin: { [platform]: files[0] }, assets: { [platform]: { name: files[0], sha256: files[1] } } } };
    const install = (id) => {
      const dir = path.join(project, '.harness/releases', id);
      fs.mkdirSync(path.join(dir, 'archon/harness'), { recursive: true });
      fs.cpSync(path.join(host.historical, '.harness/releases/hornbook-0.12.127/archon/harness/.shared'), path.join(dir, 'archon/harness/.shared'), { recursive: true });
      const lockFingerprint = writeLock(dir, tools);
      fs.writeFileSync(path.join(dir, 'archon/harness/.shared/identity.json'), JSON.stringify({ release: id, lockFingerprint, provider: 'fixture', model: 'none', effort: 'none' }));
      const facts = writeWorkflows(dir, { 'harness-task': ['provenance'] }, { 'harness-task': host.workflow });
      const content = releaseContent(dir);
      fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, content, lockFingerprint, builder: host.builder, skills: {}, ...facts, archon: {}, tools }));
      installWorkflows(project, dir);
      const active = { release: id, content, lockFingerprint, builder: host.builder };
      fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify(active));
      fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: id, files: ledgerFiles(dir), preexisting: {}, reused: {} }));
      return active;
    };
    const old = install('genuine-old');
    fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(project, 'docs/costs.md'), '<!-- hb:costs:begin -->\nold\n<!-- hb:costs:end -->\n');
    git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon/workflows/harness');
    git(project, 'commit', '-qm', 'old release');
    git(project, 'push', '-q', 'origin', 'main');
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    const interrupt = { on() {}, off() { throw new Error('fixture interrupted before recording'); } };
    await assert.rejects(runWorkflow(project, 'harness-task', '', { task: 'DH-1', actor: 'codex:w1', signals: interrupt }), /fixture interrupted before recording/);
    const lines = fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    const launch = lines.find((line) => line.run && line.deliveryLaunch);
    assert.ok(launch, `the real host wrote launch proof: ${fs.readdirSync(path.join(project, '.harness')).filter((f) => f.startsWith('last-run-')).map((f) => fs.readFileSync(path.join(project, '.harness', f), 'utf8')).join('\n')}`);
    return { project, home, base, target, install, old, launch, restore };
  } catch (e) {
    restore();
    throw e;
  }
}
