// Every script pushes with Git through pushWorkflowRefs in components/backlog/lib/remotes.mjs, which checks where the push goes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('all project Git pushes use the workflow push guard', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const guarded = [];
  const unguarded = [];
  const disposable = new Set(['scripts/ci-smoke.mjs', 'scripts/try-public-copy.mjs', 'src/bench.mjs', 'src/trial-sandbox.mjs']);
  for (const directory of ['bin', 'components', 'scripts', 'src']) {
    for (const entry of fs.readdirSync(path.join(root, directory), { recursive: true })) {
      const file = `${directory}/${entry.split(path.sep).join('/')}`;
      if (!file.endsWith('.mjs') || disposable.has(file) || file === 'components/backlog/lib/remotes.mjs') continue;
      const source = fs.readFileSync(path.join(root, file), 'utf8')
        .replace(/\bstep\(['"]push['"],/g, '') // Release progress labels
        .replace(/\bsub === ['"]push['"]/g, '') // Shell guard command recognition
        .replace(/const NETWORK = \['fetch', 'ls-remote', 'push'\];/g, ''); // Backlog profile counters
      for (const call of source.matchAll(/\bpushWorkflowRefs\(/g)) guarded.push(file);
      if (/(['"`])push\1/.test(source)) unguarded.push(file);
    }
  }
  assert.deepEqual(unguarded, []);
  assert.deepEqual(guarded.sort(), [
    'components/backlog/commands/delivery.mjs', 'components/backlog/commands/setup.mjs', 'components/backlog/lib/ledger.mjs', 'scripts/sync-legacy-integration.mjs',
    'src/clean.mjs', 'src/edit.mjs', 'src/integrate.mjs', 'src/release.mjs', 'src/task-branch.mjs', 'src/uninstall-all.mjs', 'src/upgrade.mjs',
  ]);
});
