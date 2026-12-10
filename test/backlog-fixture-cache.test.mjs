// The shared fixture cache (test/backlog-helpers.mjs) removes expired templates when it builds one, so it stays small.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { sharedSnapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const cache = path.join(path.dirname(TEST_TMP), 'backlog-fixtures');
const tag = `cache-test-${process.pid}`;

// A published template as a build leaves it: its root, its map with the build time, and a mark per process using it.
function template(name, built, users = []) {
  const dir = path.join(cache, `${tag}-${name}`);
  fs.mkdirSync(path.join(dir, 'root'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify({ built, map: {} }));
  if (users.length) fs.mkdirSync(path.join(dir, 'users'));
  for (const pid of users) fs.writeFileSync(path.join(dir, 'users', String(pid)), '');
  return dir;
}

test('building a template removes expired ones no running test uses, and keeps the new one and one in use', (t) => {
  // A day old: past the two-hour template age and its margin, short of the two-day prune by folder time.
  const built = Date.now() - 86400000;
  const exited = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
  const unused = template('unused', built);
  const abandoned = template('abandoned', built, [exited]);
  const used = template('used', built, [process.pid]);
  const created = () => fs.readdirSync(cache).filter((e) => e.endsWith(`-${tag}-new`)).map((e) => path.join(cache, e));
  t.after(() => { for (const dir of [unused, abandoned, used, ...created()]) fs.rmSync(dir, { recursive: true, force: true }); });
  const source = path.join(TEST_TMP, 'source');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'f.txt'), 'state');

  const copy = sharedSnapshot(`${tag} new`, () => ({ root: source }));

  assert.equal(fs.readFileSync(path.join(copy.root, 'f.txt'), 'utf8'), 'state');
  const fresh = created();
  assert.equal(fresh.length, 1);
  assert.ok(fs.existsSync(path.join(fresh[0], 'map.json')), 'the new template is published');
  assert.ok(fs.existsSync(used), 'a template a live process marked stays');
  assert.equal(fs.existsSync(unused), false, 'an expired template with no user is removed');
  assert.equal(fs.existsSync(abandoned), false, 'an expired template whose only user exited is removed');
});
