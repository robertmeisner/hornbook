// DH-77: reads reuse a ledger fetch made in the last HB_FETCH_WINDOW seconds; writes and dry runs always fetch.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { ledgerTip, run, setup, tmp } from './backlog-helpers.mjs';

const COUNTER = ['--import', pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'count-git.mjs')).href];

// A process: the counter counts the fetches of one program run.
function fetches(project, args, window, as) {
  const log = path.join(tmp(), 'git.log');
  const res = run(project, args, { as, nodeArgs: COUNTER, env: { HB_FETCH_WINDOW: window, HB_TEST_GIT_LOG: log } });
  assert.equal(res.status, 0, res.stderr);
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l && JSON.parse(l).args[0] === 'fetch').length : 0;
}

describe('fetch window', () => {
  test('reads inside the window skip the fetch; writes, dry runs and HB_FETCH_WINDOW=0 fetch; --no-fetch never does', () => {
    const { project, remote } = setup(1);
    const lastFetch = path.join(commonDir(project), 'hb/last-fetch');
    // setup's last write fetched a moment ago.
    assert.ok(Date.now() - Number(fs.readFileSync(lastFetch, 'utf8')) < 30000);
    assert.equal(fetches(project, ['list', '--json'], '30'), 0);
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
