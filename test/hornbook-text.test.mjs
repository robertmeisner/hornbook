import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { lockPath } from '../src/names.mjs';
import { appendHistory } from '../src/probe.mjs';
import { install, verify } from '../src/project.mjs';
import { toolPath } from '../src/tools.mjs';
import { copyFile, readJson, walk, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const root = path.resolve(import.meta.dirname, '..');
const legacy = /(?<![\w.-])(?:harness(?:\.lock)?\.json|\.harness|\.dev-harness)(?![\w-]|\.[\w.-])/g;
const docFiles = ['guide', 'agent-guide', 'readme-reference', 'workflows', 'testing', 'capabilities', 'findings',
  ...'checks customising getting-started landing maintainers models overview parallel roles runs tasks uninstall updating'
    .split(' ').map((topic) => `guide/${topic}`)].map((doc) => `docs/${doc}.md`);

const storeSelection = /^The user store holds shared tools, caches and records, separate from a project’s `\.hornbook\/` \(or legacy `\.harness\/`\) state\.|if only `\.dev-harness` exists it is reused,/g;
const storeSections = {
  'docs/readme-reference.md': 'Shared prerequisites',
  'docs/guide/overview.md': 'User store',
};
const legacyRecordRemoval = /`hb uninstall --remove-records` (?:also )?removes the kept records under `\.hornbook\/` or legacy `\.harness\/`/;
const legacyNestedWorkspace = /the later records sweep can still delete a workspace nested inside `\.hornbook\/` or legacy `\.harness\/`,/;
const allowances = {
  'docs/readme-reference.md': [
    /`hb uninstall` removes harness-owned content and the state files under `\.hornbook\/` \(or legacy `\.harness\/`\),/,
    legacyRecordRemoval,
    legacyNestedWorkspace,
  ],
  'docs/guide/overview.md': [
    /^Test scratch does not follow the user store: .*?otherwise on disk at `~\/\.dev-harness\/test-tmp`, even when the user store is `\.hornbook`\./,
  ],
  'docs/guide/getting-started.md': [
    /(?<=^\*\*Legacy setup transcript\.\*\* .*?the extra five being )`harness\.json`, `harness\.lock\.json`, `\.harness\/\.gitignore`, `\.harness\/active\.json` and `\.harness\/ledger\.json`,/,
    /^- Lock fingerprint \(`lockFingerprint` in `\.harness\/active\.json`\): `[0-9a-f]{64}`, the same in every copy and repository G\.$/,
  ],
  'docs/guide/uninstall.md': [
    /^Under `\.hornbook\/` \(or legacy `\.harness\/`\) it removes `ledger\.json`/,
    legacyRecordRemoval,
    legacyNestedWorkspace,
  ],
  'docs/testing.md': [
    /(?<=^- \*\*test\/test-root\.mjs\*\* .*?In every other case, and always on Windows and macOS, the root is on disk, )`~\/\.dev-harness\/test-tmp`\./,
    /(?<=^- \*\*test\/test-root\.mjs\*\* .*?)The disk root sits inside `~\/\.dev-harness`,/,
    /^- \*\*The count:\*\* each `npm test` run keeps an entry in the `running-suites` folder under the test root \(`HB_TEST_TMP`, else `\/dev\/shm\/hb-test-tmp-<uid>` on Linux where that is safe, else `~\/\.dev-harness\/test-tmp`; see Helpers\)\./,
    /(?<=^- \*\*Where dumps go\.\*\* .*?the helper uses `stall-dumps` under the test root \(`\/dev\/shm\/hb-test-tmp-<uid>\/stall-dumps` on Linux where that is safe, else )`~\/\.dev-harness\/test-tmp\/stall-dumps`, see Helpers\)/,
    /(?<=^Measured with DH-68, .*?Defender exclusion of )`~\/\.dev-harness`/,
  ],
  'components/authoring/hb-archon/SKILL.md': [
    /^`<store>` is selected under `HB_HOME` or the OS home: `\.hornbook` wins when present or neither name exists, and `\.dev-harness` is used only when it alone exists\./,
  ],
  'components/delivery/skills/hb-delivery/coordinator-playbook.md': [
    /^`<store>` is the selected user store: under `HB_HOME` or the OS home, `\.hornbook` wins when present or neither name exists; `\.dev-harness` is used only when it alone exists\./,
  ],
  'components/workflows/hornbook-task/hornbook-task.yaml': [
    /where the state folder is \.hornbook, or \.harness in a project that still has that\./,
  ],
};

const legacySections = {
  'docs/readme-reference.md': ['Moving from legacy names'],
  'docs/guide.md': ['Moving from legacy names'],
  'docs/guide/getting-started.md': ['Legacy refusal transcripts'],
  'docs/guide/uninstall.md': ['Legacy uninstall transcript'],
};

test('shipped names use the current project and store layout', () => {
  const files = ['README.md', ...docFiles, ...['components', 'profiles'].flatMap((dir) =>
    walk(path.join(root, dir)).filter((file) => /\.(md|ya?ml|json)$/i.test(file)).map((file) => `${dir}/${file}`))];
  const unexpected = [];
  for (const file of files) {
    let block, section;
    for (const match of file.matchAll(legacy)) unexpected.push(`${file}: ${match[0]}`);
    fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/).forEach((line, index) => {
      const heading = /^(#{1,6}) (.+)$/.exec(line);
      if (heading) section = heading[2];
      if (heading && block && heading[1].length <= block) block = undefined;
      if (heading && legacySections[file]?.includes(heading[2])) block = heading[1].length;
      if (block) return;
      if (section && section === storeSections[file]) line = line.replace(storeSelection, '');
      if (file === 'docs/testing.md' && section === 'Helpers') {
        line = line.replace(/^  - `clone\(root, remote, name\)` clones the remote, sets a test identity and copies the task script into `\.harness\/bin`\.$/, '');
      }
      for (const allowed of allowances[file] ?? []) line = line.replace(allowed, '');
      for (const match of line.matchAll(legacy)) unexpected.push(`${file}:${index + 1}: ${match[0]}`);
    });
  }
  assert.deepEqual(unexpected, []);
});

test('old-layout upgrade validates and activates a new release after the notice’s moves', async (t) => {
  const project = path.join(TEST_TMP, 'legacy-project');
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  git('init', '-q', '-b', 'main');

  const platform = `${process.platform}-${process.arch}`;
  const cachedBin = process.platform === 'win32' ? 'archon.exe' : 'archon';
  const pin = readJson(lockPath(root)).components.archon;
  const asset = Object.values(pin.assets)[0];
  const archon = { kind: 'tool', source: pin.source, assets: { [platform]: asset.name }, bin: { [platform]: cachedBin } };
  writeJson(path.join(project, 'harness.lock.json'), { components: { archon: { ...pin, assets: { [platform]: asset } } } });
  const policy = path.join(project, 'policy/policy.md');
  copyFile(path.join(root, 'components/policy/policy.md'), policy);
  writeJson(path.join(project, 'harness.json'), {
    name: 'legacy-smoke', version: '1.0.0', checks: 'none',
    components: { archon, policy: { kind: 'policy', source: { type: 'local', path: 'policy' } } },
  });

  // The validator and installer are real. The cached Archon only answers read-only queries for this tool-only fixture.
  placeStandIn(toolPath('archon', { version: pin.version, bin: archon.bin }));
  const shim = path.join(TEST_TMP, 'offline.mjs');
  fs.writeFileSync(shim, `
    import path from 'node:path';
    if (path.basename(process.execPath) === ${JSON.stringify(cachedBin)}) {
      const [group, verb] = process.argv.slice(1).map((arg) => path.basename(arg));
      if (group === 'workflow' && verb === 'runs') console.log('{"runs":[],"total":0}');
      else if (group === 'project' && verb === 'list') console.log('{"projects":[]}');
      else process.exit(2);
      process.exit(0);
    }
    globalThis.fetch = () => { throw new Error('unexpected network request'); };
  `);
  const { HB_OLD_NAMES_NOTICED: _noticed, HB_ACTOR: _actor, ...env } = process.env;
  env.NODE_OPTIONS = `--import=${pathToFileURL(shim).href}`;
  env.GIT_ALLOW_PROTOCOL = 'file';
  env.TMPDIR = env.TMP = env.TEMP = TEST_TMP;
  function hb(...args) {
    const result = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), ...args, '--project', project], {
      cwd: root, env, encoding: 'utf8', windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result;
  }

  const built = await buildRelease(project, { locked: true });
  install(project, built.dir);
  appendHistory(project, { service: 'archon', version: pin.version, result: 'unchanged' });
  git('add', '-A');
  git('add', '-f', '--', `.harness/releases/${built.id}`);
  git('commit', '-qm', 'install under legacy names');

  const notice = hb('version').stderr;
  for (const [source, dest] of [['harness.json', 'hornbook.json'], ['harness.lock.json', 'hornbook.lock.json'], ['.harness', '.hornbook']]) {
    assert.ok(notice.includes(`git mv -- ${source} ${dest}`), notice);
    git('mv', '--', source, dest);
  }
  fs.appendFileSync(policy, '\nA local policy change requires a new release.\n');
  const upgrade = hb('upgrade', '--locked', '--bump', 'patch');
  const active = readJson(path.join(project, '.hornbook/active.json'));
  assert.equal(active.release, 'legacy-smoke-1.0.1');
  assert.equal(active.previous, built.id);
  assert.ok(upgrade.stdout.includes(`active release: ${active.release}`), upgrade.stdout);
  assert.deepEqual(verify(project), []);
  t.diagnostic(`node bin/hb.mjs upgrade --locked --bump patch --project <fixture> exited 0, active release ${active.release}`);
});
