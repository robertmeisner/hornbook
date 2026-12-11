// DH-77: reads reuse a ledger fetch made in the last HB_FETCH_WINDOW seconds; writes and dry runs always fetch.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { ledgerTip, run, setup } from './backlog-helpers.mjs';

// The fetches of one program run, counted in this process: the same spawnSync the counter patches in a child.
function fetches(project, args, window, as) {
  let count = 0;
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, a, options) {
    if (command === 'git' && a[0] === 'fetch') count++;
    return original.call(this, command, a, options);
  };
  syncBuiltinESMExports();
  try {
    const res = run(project, args, { as, env: { HB_FETCH_WINDOW: window } });
    assert.equal(res.status, 0, res.stderr);
  } finally {
    cp.spawnSync = original;
    syncBuiltinESMExports();
  }
  return count;
}

describe('fetch window', () => {
  test('reads inside the window skip the fetch; writes, dry runs and HB_FETCH_WINDOW=0 fetch; --no-fetch never does', () => {
    const { project, remote } = setup(1);
    const lastFetch = path.join(commonDir(project), 'hb/last-fetch');
    // setup's last write fetched a moment ago.
    assert.ok(Date.now() - Number(fs.readFileSync(lastFetch, 'utf8')) < 30000);
    // A fresh fetch time before each read that should skip the fetch, so a slow setup on a busy machine cannot outlast the window.
    const fetchedNow = () => fs.writeFileSync(lastFetch, `${Date.now()}\n`);
    fetchedNow();
    assert.equal(fetches(project, ['list', '--json'], '30'), 0);
    fetchedNow();
    assert.equal(fetches(project, ['status', 'DH-1', '--json'], ''), 0);
    assert.equal(fetches(project, ['list', '--json'], '0'), 1);
    assert.equal(fetches(project, ['list', '--json', '--no-fetch'], '0'), 0);
    assert.equal(fetches(project, ['new', 'Task 2', '--dry-run', '--json'], '30', 'claude:coord'), 1);
    assert.equal(fetches(project, ['new', 'Task 2', '--dry-run', '--no-fetch', '--json'], '30', 'claude:coord'), 0);
    assert.equal(fetches(project, ['new', 'Task 2'], '30', 'claude:coord'), 1);
    // A fetch older than the window, or one recorded in the future, is not reused.
    for (const at of [Date.now() - 60000, Date.now() + 60000]) {
      fs.writeFileSync(lastFetch, `${at}\n`);
      assert.equal(fetches(project, ['list', '--json'], '30'), 1);
    }
    const tip = ledgerTip(remote);
    for (const [args, as] of [[['list', '--json']], [['new', 'Task 3'], 'claude:coord']]) {
      for (const bad of ['abc', '1.5', '-1']) {
        const res = run(project, args, { as, env: { HB_FETCH_WINDOW: bad } });
        assert.equal(res.status, 1);
        assert.match(res.stderr, /HB_FETCH_WINDOW must be a whole number of seconds/);
      }
    }
    assert.equal(ledgerTip(remote), tip);
  });
});
