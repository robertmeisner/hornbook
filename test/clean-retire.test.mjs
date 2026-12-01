// DH-688: once hb records a run's verdict, the run gives back its own worktree and branch through hb clean's plan; a
// worktree with uncommitted work is kept and the line says why; another run's worktree is not touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { retireRun } from '../src/clean.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The fake Archon: a link to node under tools/archon. It prints this test's run list, and `complete <branch>` removes
// that branch's worktree and the branch, as Archon's own complete does.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const { execFileSync } = require('child_process');
  // Node reads the first argument as a script path, so the command is that path's last part.
  const [cmd, branch] = [require('path').basename(process.argv[1] ?? ''), process.argv[2]];
  if (cmd === 'complete') {
    const block = execFileSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8', windowsHide: true }).split('\\n\\n').find((b) => b.includes('branch refs/heads/' + branch + '\\n') || b.endsWith('branch refs/heads/' + branch));
    execFileSync('git', ['worktree', 'remove', block.split('\\n')[0].slice(9)], { windowsHide: true });
    execFileSync('git', ['branch', '-D', branch], { windowsHide: true });
  } else process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8'));
  process.exit(0);
}\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

test('a checked run retires its own worktree and branch; uncommitted work is kept with the reason', () => {
  const { project } = makeProject();
  fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  const registered = () => git(project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
  const worktree = (n) => {
    git(project, 'worktree', 'add', '-q', '-b', `hb/hornbook-groom-${n}`, path.join(TEST_TMP, `run-${n}`), 'main');
    return registered().at(-1);
  };
  const [one, two, three] = [1, 2, 3].map(worktree);
  fs.writeFileSync(path.join(three, 'left.txt'), 'uncommitted\n');
  fs.writeFileSync(RUNS, JSON.stringify({ runs: [[1, one], [2, two], [3, three]].map(([n, dir]) => ({ id: id(n), workflow_name: 'hornbook-groom', status: 'completed', working_path: dir })), total: 3, scopeFallback: false }));
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), [1, 2, 3].map((n) => JSON.stringify({ run: id(n), verdict: 'passed', at: '2026-11-11T10:00:00Z' })).join('\n') + '\n');

  assert.deepEqual(retireRun(project, id(1), one), [`retired worktree ${one}`]);
  assert.ok(!fs.existsSync(one));
  assert.equal(git(project, 'branch', '--list', 'hb/hornbook-groom-1'), '');
  // Another run's worktree waits for its own check or hb clean.
  assert.ok(registered().includes(two));
  assert.deepEqual(retireRun(project, id(3), three), [`kept worktree ${three}: has uncommitted changes`, `kept branch hb/hornbook-groom-3: checked out by worktree ${three}`]);
  assert.ok(fs.existsSync(path.join(three, 'left.txt')));
  // A run that left nothing registered says nothing.
  assert.deepEqual(retireRun(project, id(9), path.join(TEST_TMP, 'nowhere')), []);
  assert.deepEqual(retireRun(project, id(9), undefined), []);
});
