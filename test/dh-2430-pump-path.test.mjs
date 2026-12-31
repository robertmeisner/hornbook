// DH-2430: a pump started from systemd gets systemd's PATH and can lose the person's tools. The pump records the commands
// its checks and lanes need that its own PATH lacks (missingCommands), and hb doctor warns about a live pump that lists any.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { doctor } from '../src/doctor.mjs';
import { observePump } from '../src/pump-status.mjs';
import { git } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

process.env.HB_FETCH_WINDOW = '0';

const ACTOR = 'claude:coordinator';
const NOW = '2000-01-01T00:00:00.000Z';
// Loaded apart so a build without src/pump-path.mjs fails the assertion on it, not the whole file's import.
const { missingCommands, neededCommands } = await import('../src/pump-path.mjs').catch(() => ({}));
const posix = process.platform !== 'win32';
let n = 0;
// A scratch git project; `lfs` puts one Git LFS tracked file in its index, `checks` writes a manifest.
function project({ lfs = false, checks = null } = {}) {
  const dir = path.join(TEST_TMP, `project-${n++}`);
  assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
  if (checks) fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ name: 'scratch', version: '1.0.0', checks }));
  if (lfs) {
    fs.writeFileSync(path.join(dir, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
    fs.writeFileSync(path.join(dir, 'a.bin'), 'x');
    assert.ok(git(dir, 'add', '.gitattributes', 'a.bin').ok);
  }
  return dir;
}
// A folder of stub executables, one file per name.
function bin(...names) {
  const dir = path.join(TEST_TMP, `bin-${n++}`);
  fs.mkdirSync(dir);
  for (const name of names) fs.writeFileSync(path.join(dir, name), '#!/bin/sh\n', { mode: 0o755 });
  return dir;
}
const io = { max: () => 14, runs: () => [], recorded: () => new Map(), refining: () => [], launches: () => ({ tasks: [], unnamed: [] }),
  brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
  propose: () => ({ ids: [], free: 0 }), verifying: () => [], holds: () => [], start: () => ({ noWork: 'nothing' }),
  roles: () => ({ coordinator: ACTOR, po: ACTOR, version: 'a'.repeat(64), material: 0 }), claim() { throw new Error('nothing is claimed here'); },
  poolWaiting: () => [], fastLane: () => false };
// The status the pump wrote when it took its lock, for a pump whose PATH is `PATH`.
async function recorded(dir, PATH) {
  const file = path.join(dir, '.hornbook', 'monitor', 'pump-status.json');
  let atStart;
  await observePump(dir, ACTOR, { env: { PATH }, say: () => {}, sleep: async () => {}, drift: () => { atStart ??= JSON.parse(fs.readFileSync(file, 'utf8')); return { release: 'hornbook-0.0.1', fingerprint: 'x' }; },
    lock: async () => async () => {}, io, once: true });
  return atStart;
}

test('the pump records the commands it cannot find on its PATH', { skip: !posix }, async () => {
  const dir = project({ lfs: true });
  assert.deepEqual((await recorded(dir, bin('git', 'node'))).missingCommands, ['git-lfs']);
  assert.deepEqual((await recorded(dir, bin('git', 'node', 'git-lfs'))).missingCommands, []);
  // A file that is not executable is not a command.
  const plain = bin('git', 'node');
  fs.writeFileSync(path.join(plain, 'git-lfs'), 'x', { mode: 0o644 });
  assert.deepEqual((await recorded(dir, plain)).missingCommands, ['git-lfs']);
  // DH-3141: a program given with its folder is looked for there, from the project folder, and named whole.
  const tools = path.join(bin(), 'my tools'), PATH = bin('git', 'node');
  fs.mkdirSync(tools);
  fs.writeFileSync(path.join(tools, 'run'), '#!/bin/sh\n', { mode: 0o755 });
  const missing = async (...commands) => {
    const own = project({ checks: Object.fromEntries(commands.map((command, i) => [`c${i}`, command])) });
    fs.cpSync(tools, path.join(own, 'my tools'), { recursive: true });
    return (await recorded(own, PATH)).missingCommands;
  };
  assert.deepEqual(await missing(`"${tools}/absent" --all`, "'./my tools/absent'"), ['./my tools/absent', `${tools}/absent`]);
  assert.deepEqual(await missing(`"${tools}/run" --all`, `'${tools}/run'`, `"${tools}"/run`, '"./my tools/run" --all', '"git" status'), []);
  // DH-3160: a program that is not there is left out when Git ignores its path below the project folder. An absolute path, one
  // under ~/, one outside the project and an ignored file that is there but not executable are named as before.
  const own = project();
  fs.writeFileSync(path.join(own, '.gitignore'), 'node_modules/\nout/\n');
  fs.mkdirSync(path.join(own, 'out'));
  fs.writeFileSync(path.join(own, 'out', 'plain'), 'x', { mode: 0o644 });
  const named = ['../absent/run', './out/plain', './tools/absent', `${own}/node_modules/absent`, '~/node_modules/absent'];
  fs.writeFileSync(path.join(own, 'hornbook.json'), JSON.stringify({ name: 'scratch', version: '1.0.0',
    checks: Object.fromEntries(['./node_modules/.bin/vitest run', ...named.map((name) => `"${name}"`)].map((command, i) => [`c${i}`, command])) }));
  assert.deepEqual((await recorded(own, PATH)).missingCommands, named);
  // Of a project in a folder of a repository, Git can ignore a path outside the project too.
  assert.deepEqual(missingCommands(['../node_modules/absent', './absent'], PATH, path.join(own, 'out')), ['../node_modules/absent']);
});

test('the command list follows the project', () => {
  assert.equal(typeof neededCommands, 'function', 'src/pump-path.mjs exports neededCommands');
  const plain = project({ checks: { test: 'npm test', lint: 'pnpm lint' } });
  assert.deepEqual(neededCommands(plain), ['git', 'node', 'npm', 'pnpm']);
  assert.deepEqual(neededCommands(project({ lfs: true, checks: { test: 'npm test' } })), ['git', 'git-lfs', 'node', 'npm']);
  // No manifest, or checks declared none: git and node only.
  assert.deepEqual(neededCommands(project()), ['git', 'node']);
  assert.deepEqual(neededCommands(project({ checks: 'none' })), ['git', 'node']);
  // DH-3155: variables set in front are skipped, and a command whose program hb cannot read adds nothing.
  const named = (command) => neededCommands(project({ checks: { c: command } })).filter((name) => !['git', 'node'].includes(name));
  for (const [command, program] of [
    ['CI=1 npm test', 'npm'], ['A= B="x y" C=\'$z w\' D="$HOME/a:${B}" npm test', 'npm'], ['absent-tool --all', 'absent-tool'], ['./a=b/run', './a=b/run'], ['"./my tools/run" --all', './my tools/run'],
  ]) assert.deepEqual(named(command), [program], command);
  for (const command of ['cd tools && ./run', '(npm test)', './my\\ tools/run', 'CI=1', 'CI=1;npm test', 'A=$(git rev-parse HEAD) npm test', 'A=x\\ y npm test',
    'PATH=./bin:$PATH run', 'if true; then npm test; fi', '! npm test', '{ npm test; }', '[ -f a ] && npm test', '$TOOLS/run', '"$TOOLS/my run"', '>out npm test', 'npm;true', '~zoe/run', "'unclosed run", '# npm test'])
    assert.deepEqual(named(command), [], command);
});

test('doctor warns about a live pump that lists missing commands', () => {
  const dir = path.join(TEST_TMP, 'doctor');
  fs.mkdirSync(dir);
  const status = (over) => ({ schema: 1, pid: process.pid, phase: 'sleeping', lastCycleAt: NOW, phaseAt: NOW, builds: 14, grooms: 2, land: true, held: [], ...over });
  const lines = (pumpStatus, pumpHolder) => doctor(dir, {
    external: { projects: () => [], spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 5, dayTokens: 1000 }), load: () => ({ load15: 0, cores: 20 }), running: () => 0, pumpStatus: () => pumpStatus, pumpHolder },
  }).warnings.filter((w) => w.startsWith('pump:'));
  const found = lines(status({ missingCommands: ['git-lfs', 'pnpm'] }));
  assert.equal(found.length, 1, String(found));
  assert.ok(found[0].includes('git-lfs') && found[0].includes('pnpm'), found[0]);
  assert.ok(found[0].includes('(see hb guide pump-detach#a-pump-restarted-from-systemd-keeps-the-persons-path-and-keys)'), found[0]);
  assert.match(found[0], /cannot find git-lfs, pnpm on its PATH, .*restart the pump with your own PATH/);
  // DH-3155: a program given with its folder is not looked for on the PATH, so the PATH is not blamed for it.
  const [folder] = lines(status({ missingCommands: ['./my tools/run'] }));
  assert.match(folder, /\.\/my tools\/run.* is not there/);
  assert.doesNotMatch(folder, /PATH/);
  const [both] = lines(status({ missingCommands: ['./run', 'git-lfs'] }));
  assert.match(both, /cannot find git-lfs on its PATH, .*\.\/run.* is not there/);
  assert.deepEqual(lines(status({ missingCommands: [] })), []);
  assert.deepEqual(lines(status({})), []);
  assert.deepEqual(lines(status({ missingCommands: ['git-lfs'], phase: 'ended' })), []);
  assert.deepEqual(lines(status({ missingCommands: ['git-lfs'] }), null), []);
  assert.deepEqual(lines(status({ missingCommands: ['git-lfs'], pid: 2 ** 22 + 7 })), []);
});
