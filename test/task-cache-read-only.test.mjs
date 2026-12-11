// DH-1906: with HB_TASK_CACHE=read the task script reads its stored disk cache but creates, touches and writes no cache file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject, run, task } from './backlog-helpers.mjs';

test('a read-only cache read writes no cache folder and prints the same tasks', () => {
  const { root, project } = makeProject();
  const md = path.join(root, 'backlog.md');
  fs.writeFileSync(md, [1, 2].map((i) => `## DH-${i}: Task ${i}\n\n- **Outcome:** ${i}.\n`).join('\n'));
  task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IDEA', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
  const cache = path.join(project, '.git/hb/cache');
  fs.rmSync(cache, { recursive: true, force: true });
  const ledger = git(project, 'rev-parse', 'origin/hb/backlog').trim();
  const args = ['list', '--all', '--json', '--ref', ledger];

  const read = run(project, args, { env: { HB_TASK_CACHE: 'read' } });
  assert.equal(read.status, 0, read.stderr);
  assert.ok(!fs.existsSync(cache), `${cache} exists`);

  const plain = run(project, args);
  assert.equal(plain.status, 0, plain.stderr);
  const stages = (r) => JSON.parse(r.stdout).tasks.map((t) => [t.id, t.stage]);
  assert.deepEqual(stages(read), [['DH-1', 'DONE'], ['DH-2', 'IDEA']]);
  assert.deepEqual(stages(read), stages(plain));
  assert.deepEqual(JSON.parse(read.stdout), JSON.parse(plain.stdout));
});
