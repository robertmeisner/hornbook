import { historicalRevision, legacy as legacyBaseline } from './historical-revision.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { placeStandIn } from './stand-in-binary.mjs';
process.env.HB_TEST_TMP ||= path.join(os.tmpdir(), 'hb-test-tmp');
const { TEST_TMP } = await import('./temp-root.mjs');
import { verifyRun } from '../src/run-verify.mjs';
import { activate, install, readActive, releasePath, rollback, syncLocal, uninstall, verify } from '../src/project.mjs';
import { lockPath, manifestPath, statePath } from '../src/names.mjs';
import { readJson, storeDir, writeFile, writeJson } from '../src/util.mjs';

test('mixed marker blocks preserve user lines and consolidate on sync', () => {
  const p = path.join(TEST_TMP, 'project');
  fs.mkdirSync(p);
  execFileSync('git', ['init', '-q', p], { windowsHide: true });
  const dir = path.join(p, '.harness/releases/hornbook-1');
  writeJson(path.join(p, '.harness/active.json'), { release: 'hornbook-1', history: [] });
  writeJson(path.join(dir, 'release.json'), { agents: ['codex'], tools: {} });
  writeFile(path.join(dir, 'policy.md'), 'policy');
  const config = path.join(p, '.codex/config.toml');
  writeFile(config, '# outside\n# >>> dev-harness (managed, regenerated on activation)\n# inside old\ndeveloper_instructions = "old"\n# <<< dev-harness\n# >>> hornbook (managed, regenerated on activation)\n# inside new\ndeveloper_instructions = "new"\n# <<< hornbook\n');
  const exclude = path.join(p, '.git/info/exclude');
  writeFile(exclude, '# user\n# >>> dev-harness excludes\nold-entry\n# <<< dev-harness excludes\n# >>> hornbook excludes\nnew-entry\n# <<< hornbook excludes\n');
  syncLocal(p);
  const result = fs.readFileSync(config, 'utf8');
  for (const line of ['# outside', '# inside old', '# inside new']) assert.ok(result.includes(line));
  assert.equal((result.match(/developer_instructions/g) || []).length, 1);
  assert.equal((result.match(/# >>> hornbook /g) || []).length, 1);
  const excludes = fs.readFileSync(exclude, 'utf8');
  for (const line of ['# user', 'old-entry', 'new-entry']) assert.ok(excludes.includes(line));
  assert.equal((excludes.match(/# >>> hornbook excludes/g) || []).length, 1);
  uninstall(p);
  const afterUninstall = fs.readFileSync(exclude, 'utf8');
  for (const line of ['# user', 'old-entry', 'new-entry']) assert.ok(afterUninstall.includes(line));
  assert.ok(!afterUninstall.includes('.codex/config.toml'));
  assert.ok(!afterUninstall.includes('**/.harness/local.json'));
});

test('uninstall removes duplicate managed excludes and the empty block', () => {
  const p = path.join(TEST_TMP, 'duplicates');
  fs.mkdirSync(p);
  execFileSync('git', ['init', '-q', p], { windowsHide: true });
  const dir = path.join(p, '.harness/releases/hornbook-1');
  writeJson(path.join(p, '.harness/active.json'), { release: 'hornbook-1', history: [] });
  writeJson(path.join(dir, 'release.json'), { agents: [], tools: {} });
  const exclude = path.join(p, '.git/info/exclude');
  const user = '# user line\n';
  writeFile(exclude, `${user}# >>> dev-harness excludes\n**/.harness/local.json\n# <<< dev-harness excludes\n# >>> hornbook excludes\n**/.harness/local.json\n# <<< hornbook excludes\n`);
  syncLocal(p);
  assert.equal(fs.readFileSync(exclude, 'utf8').split('**/.harness/local.json').length - 1, 2);
  uninstall(p);
  assert.equal(fs.readFileSync(exclude, 'utf8'), user);
});

test('user-owned instructions and tracked config stay unchanged and report the skip', () => {
  const p = path.join(TEST_TMP, 'owned');
  fs.mkdirSync(p);
  execFileSync('git', ['init', '-q', p], { windowsHide: true });
  const dir = path.join(p, '.harness/releases/hornbook-1');
  writeJson(path.join(p, '.harness/active.json'), { release: 'hornbook-1', history: [] });
  writeJson(path.join(dir, 'release.json'), { agents: ['codex'], tools: {} });
  writeFile(path.join(dir, 'policy.md'), 'policy');
  const file = path.join(p, '.codex/config.toml');
  const original = '# >>> dev-harness (managed, regenerated on activation)\ndeveloper_instructions = "managed"\n# <<< dev-harness\ndeveloper_instructions = "mine"\n';
  writeFile(file, original);
  writeJson(path.join(p, '.harness/local.json'), { entries: [{ file: '.codex/config.toml', kind: 'toml-block', created: false }] });
  assert.match(syncLocal(p).skipped.join(), /already sets developer_instructions/);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  writeFile(file, 'model = "mine"\n');
  execFileSync('git', ['-C', p, 'add', '-f', '.codex/config.toml'], { windowsHide: true });
  assert.match(syncLocal(p).skipped.join(), /tracked/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'model = "mine"\n');
});

test('storeDir defaults to the new folder in an empty home', () => {
  assert.equal(storeDir({ HB_HOME: TEST_TMP }), path.join(TEST_TMP, '.hornbook'));
});

test('baseline release remains installed, activates, rolls back and verifies run provenance', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const clone = path.join(TEST_TMP, 'baseline');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
  git(TEST_TMP, 'clone', '-q', '--shared', root, clone);
  const baseline = historicalRevision(clone, legacyBaseline);
  git(clone, 'checkout', '-q', '--detach', baseline);
  const manifest = readJson(path.join(clone, 'harness.json'));
  const lock = readJson(path.join(clone, 'harness.lock.json'));
  const cache = path.join(process.env.HB_HOME, '.dev-harness/cache/git');
  assert.equal(git(clone, 'diff', '--', 'harness.json', 'profiles/default/harness.json'), '');
  for (const id of ['ponytail', 'egm']) {
    const snapshot = path.join(cache, lock.components[id].commit);
    fs.cpSync(path.join(clone, '.claude/skills', `hb-${id}`), snapshot, { recursive: true });
    writeFile(path.join(snapshot, '.hb-complete'), '');
  }
  // The installed Ponytail manifest has an overlay; restore the pinned upstream bytes before the hash check.
  writeFile(path.join(cache, lock.components.ponytail.commit, '.claude-plugin/plugin.json'), `{
  "name": "ponytail",
  "version": "5.3.3",
  "description": "Lazy senior dev mode. Forces the simplest, shortest solution that actually works: YAGNI, stdlib first, no unrequested abstractions.",
  "author": {
    "name": "Dietrich Gebert",
    "url": "https://github.com/DietrichGebert"
  },
  "hooks": [
    "./hooks/claude-codex-hooks.json",
    "./hooks/claude-band.json"
  ],
  "types": "./hooks/band/types.d.ts",
  "userConfig": {
    "ledger": {
      "type": "boolean",
      "title": "Task board",
      "description": "After every turn, write this task's row (cost, turns, agent time, tokens, reuse, tests) to ~/.config/ponytail/band/<project>.csv for the board.",
      "default": true
    },
    "webhookUrl": {
      "type": "string",
      "title": "Webhook URL",
      "description": "Optional: an https address that gets this task's row as JSON after every turn (a team board, n8n, a sheet script). Empty: nothing leaves this machine.",
      "default": ""
    },
    "webhookToken": {
      "type": "string",
      "title": "Webhook token",
      "sensitive": true,
      "description": "Optional: sent to the webhook as a Bearer token. Kept in the system keychain, never in a settings file or a repo."
    },
    "sendNames": {
      "type": "boolean",
      "title": "Send task names",
      "default": true,
      "description": "Send each task's name (its name in the Claude Code sidebar, or its first prompt) to the webhook. Off: the board shows the task without a name."
    }
  }
}
`);
  const ds = path.join(cache, lock.components.ds.commit);
  for (const skill of lock.components.ds.include) {
    fs.cpSync(path.join(clone, '.agents/skills', skill), path.join(ds, 'skills', skill), { recursive: true });
  }
  // The ds licence sits at the repository root, outside the pinned skills path; the baseline install does not carry it, and the build now refuses a copied component without one.
  writeFile(path.join(ds, 'LICENSE'), 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software.\n');
  writeFile(path.join(ds, '.hb-complete'), '');
  // Only this scratch build omits the historical disabled pin whose tree is unavailable offline.
  for (const file of ['harness.json', 'profiles/default/harness.json']) {
    const settings = readJson(path.join(clone, file));
    delete settings.components.shunt;
    writeJson(path.join(clone, file), settings);
  }
  execFileSync(process.execPath, ['bin/hb.mjs', 'build'], { cwd: clone, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  const builtLock = readJson(path.join(clone, 'harness.lock.json'));
  for (const id of ['ponytail', 'egm', 'ds']) {
    assert.equal(builtLock.components[id].treeSha256, lock.components[id].treeSha256);
  }
  const legacy = `dev-harness-${manifest.version}`;
  const oldDir = path.join(clone, '.harness/build', legacy);
  const oldRelease = readJson(path.join(oldDir, 'release.json'));
  assert.equal(oldRelease.name, 'dev-harness');
  for (const id of ['ponytail', 'egm', 'core', 'read-guard', 'delivery']) {
    assert.ok(oldRelease.plugins.some((plugin) => plugin.id === id), `missing plugin ${id}`);
  }
  assert.ok(fs.existsSync(path.join(oldDir, 'archon/harness/harness-task')));
  const candidate = path.join(TEST_TMP, 'candidate');
  git(TEST_TMP, 'clone', '-q', '--shared', root, candidate);
  // Its Git components come from the copies this repository tracks, so the build downloads nothing (DH-2811).
  const settings = readJson(manifestPath(candidate));
  const pinned = readJson(lockPath(candidate)).components;
  for (const [id, c] of Object.entries(readJson(path.join(candidate, 'profiles/default/hornbook.json')).components)) {
    if (c.source.type === 'git') settings.components[id] = { ...settings.components[id], source: { type: 'local', path: `.claude/skills/hb-${id}` } };
    // A tool's pin comes from the lock: the shipped one may be a step ahead of it until the next activation (DH-3108).
    if (c.kind === 'tool') settings.components[id] = { ...settings.components[id], source: pinned[id].source };
  }
  writeJson(manifestPath(candidate), settings);
  // The historical same-ID payload may have a stale guide; the source route refuses to rewrite it.
  execFileSync(process.execPath, ['bin/hb.mjs', 'build', '--bump', 'patch'], { cwd: candidate, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  assert.equal(readJson(lockPath(candidate)).components.shunt, undefined);
  const newManifest = readJson(manifestPath(candidate));
  const current = `hornbook-${newManifest.version}`;
  const { install: installNew, activate: activateNew } = await import(pathToFileURL(path.join(candidate, 'src/project.mjs')).href);
  const newDir = statePath(candidate, 'build', current);
  assert.equal(readJson(path.join(newDir, 'release.json')).name, 'hornbook');
  const project = path.join(TEST_TMP, 'release-project');
  fs.mkdirSync(project);
  git(project, 'init', '-q', '-b', 'main');
  const config = path.join(project, '.codex/config.toml');
  const exclude = path.join(project, '.git/info/exclude');
  writeFile(config, '# outside\n# >>> dev-harness (managed, regenerated on activation)\n# old user\ndeveloper_instructions = "old"\n# <<< dev-harness\n# >>> hornbook (managed, regenerated on activation)\n# new user\ndeveloper_instructions = "new"\n# <<< hornbook\n');
  writeFile(exclude, '# outside exclude\n# >>> dev-harness excludes\nold-entry\n# <<< dev-harness excludes\n# >>> hornbook excludes\nnew-entry\n# <<< hornbook excludes\n');
  install(project, oldDir);
  assert.deepEqual(verify(project), []);
  const configText = fs.readFileSync(config, 'utf8');
  for (const line of ['# outside', '# old user', '# new user']) assert.ok(configText.includes(line));
  assert.equal((configText.match(/developer_instructions/g) ?? []).length, 1);
  assert.equal((configText.match(/# >>> hornbook /g) ?? []).length, 1);
  const excludeText = fs.readFileSync(exclude, 'utf8');
  for (const line of ['# outside exclude', 'old-entry', 'new-entry']) assert.ok(excludeText.includes(line));
  assert.equal((excludeText.match(/# >>> hornbook excludes/g) ?? []).length, 1);
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'legacy baseline');
  const commit = git(project, 'rev-parse', 'HEAD');
  assert.equal(JSON.parse(git(project, 'show', `${commit}:.hornbook/ledger.json`)).release, legacy);
  installNew(project, newDir);
  assert.deepEqual(verify(project), []);
  assert.equal(readActive(project).previous, legacy);
  assert.ok(readActive(project).history.some((entry) => entry.release === legacy));
  assert.ok(fs.existsSync(releasePath(project, legacy)) && fs.existsSync(releasePath(project, current)));
  rollback(project);
  assert.equal(readActive(project).release, legacy);
  assert.deepEqual(verify(project), []);
  activateNew(project, current);
  assert.deepEqual(verify(project), []);
  const wt = path.join(TEST_TMP, 'legacy-worktree');
  git(project, 'worktree', 'add', '-q', '--detach', wt, commit);
  const runId = 'legacy-run';
  const artifacts = path.join(TEST_TMP, 'record/artifacts/runs', runId);
  writeJson(path.join(artifacts, 'provenance.json'), { release: legacy });
  const detail = path.join(TEST_TMP, 'record/detail.json');
  writeJson(detail, { working_path: wt, transcript_path: path.join(TEST_TMP, 'record/logs/run.jsonl'), checkout_baseline: { commit }, status: 'completed', completed_at: 'now', nodes: [] });
  const shim = path.join(TEST_TMP, 'fake-archon.cjs');
  writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detail)}, 'utf8')); process.exit(0);`);
  const tool = readJson(path.join(newDir, 'release.json')).tools.archon;
  const binary = path.join(storeDir(), 'tools/archon', tool.version, tool.bin[`${process.platform}-${process.arch}`]);
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  placeStandIn(binary);
  const previous = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  try {
    const result = verifyRun(project, runId, 'fixture');
    assert.ok(!result.problems.some((problem) => /release|ledger/.test(problem)), result.problems.join('\n'));
  } finally {
    if (previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = previous;
  }
});
