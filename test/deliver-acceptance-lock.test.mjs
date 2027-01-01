// DH-1541: the acceptance packet's checks run without the project-wide delivery lock, so a launch or an activation is
// never held up by them; the task's own lock stays held, so the task is still not delivered twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { deliver } from '../src/deliver.mjs';
import { releasePath } from '../src/project.mjs';
import { sharedWorkflowFile, statePath } from '../src/names.mjs';
import { acquireDeliveryLock, lockProcess, lockRecord } from '../src/task-launch.mjs';
import { writeJson } from '../src/util.mjs';
import { sealRelease } from './release-fixture.mjs';

const ACTOR = 'codex:worker';
const VERIFY = 'receipts/DH-1/verify/01.json';
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test('while the acceptance checks run, the project delivery lock is free and the task lock is held', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'acceptance-lock-'));
  git(project, 'init', '-q');
  fs.mkdirSync(path.join(project, 'test'));
  fs.writeFileSync(path.join(project, 'test/x.test.mjs'), '');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'head');
  const head = git(project, 'rev-parse', 'HEAD');
  writeJson(statePath(project, 'active.json'), { release: 'r1' });
  writeJson(sharedWorkflowFile(releasePath(project, 'r1'), 'check-tiers.json'), { full: { test: 'npm test' } });
  writeJson(sharedWorkflowFile(releasePath(project, 'r1'), 'checks.json'), { test: 'npm test' });
  sealRelease(releasePath(project, 'r1'));
  const hb = path.join(project, '.git/hb');
  const during = [];
  const result = await deliver(project, 'DH-1', ACTOR, {
    recordAdmission: () => {}, sayAdmission: () => {}, now: () => '2026-01-01T00:00:00.000Z', refreshRefs: () => ({ ok: true }),
    task: (_p, args) => {
      if (args[0] === 'show') return { ledger: 'l', version: 'v', meta: { coordinator: ACTOR, po: 'human:po', owner: ACTOR }, sections: { acceptance: [{ checked: false, text: '`node --test test/x.test.mjs`: green.' }] } };
      if (args[0] === 'history') return { ledger: 'l', history: args[args.indexOf('--task') + 1] === '*' ? [] : [{ task: 'DH-1', type: 'verify', receipt: VERIFY }] };
      if (args[0] === 'status') return { ledger: 'l', version: 'v', stage: 'ACCEPTANCE', claim: { actor: { id: ACTOR } }, open: { task: [], code: [] }, children: [] };
      throw new Error(`unexpected task call ${args.join(' ')}`);
    },
    readReceipt: () => ({ task: 'DH-1', type: 'verify', run: 'source-1', integration: 'main', integrated: head, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }] }),
    runs: () => ({ runs: [], total: 0 }), readJournals: () => [], deliveryRuns: () => [],
    launch: async () => { throw new Error('no launch at acceptance'); }, resume: async () => { throw new Error('no resume at acceptance'); },
    acceptanceRunner: () => {
      // A launch or an activation of another task takes the project lock now.
      const other = lockRecord(path.join(hb, 'delivery.lock'), 'DH-2', ACTOR);
      const second = acquireDeliveryLock(path.join(hb, 'delivery.lock'), 'DH-2', ACTOR, other.body, { current: other.current, readProcess: lockProcess });
      during.push({ second, files: fs.readdirSync(hb).sort() });
      other.release(path.join(hb, 'delivery.lock'));
      return { exitCode: 0, timedOut: false, output: '' };
    },
  });
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.equal(during.length, 1, 'the injected acceptance runner ran once');
  assert.equal(during[0].second.blocked, undefined, JSON.stringify(during[0].second.blocked));
  assert.deepEqual(during[0].files, ['delivery-DH-1.lock', 'delivery.lock']);
  assert.deepEqual(fs.readdirSync(hb), []);
});
