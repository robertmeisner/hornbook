// DH-2383: hb doctor warns when the address commits in the main checkout use is not one integration.commitEmails lists
// at origin/<integration>, as last fetched. Called in-process on a small repository whose origin ref is set by hand.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { commitIdentityWarning } from '../src/doctor.mjs';

const LISTED = 'dev@example.invalid';
const UNLISTED = 'qzjdoe' + '@' + 'mailbox-private.org';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

// A checkout whose origin/main holds `origin` as its manifest's integration settings and whose main holds `local`.
function checkout(origin, local = origin) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'doctor-identity-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'maintenance.auto', 'false');
  const save = (integration, message) => {
    fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ name: 'fixture', integration }));
    git(dir, 'add', 'hornbook.json');
    git(dir, 'commit', '-qm', message);
  };
  save(origin, 'origin');
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  if (local !== origin) save(local, 'local');
  return dir;
}

test('an unlisted or unset address gives one warning naming the folder and the setting, never the address', () => {
  const dir = checkout({ commitEmails: [LISTED] });
  for (const email of [UNLISTED, '', null, '\n']) {
    const warning = commitIdentityWarning(dir, 'main', email);
    assert.equal(typeof warning, 'string');
    assert.ok(warning.includes(dir) && warning.includes('integration.commitEmails') && warning.includes('origin/main'), warning);
    assert.ok(!warning.toLowerCase().includes('qzjdoe'), warning);
  }
});

test('a listed address, no setting at origin/<integration>, or no such ref gives no warning', () => {
  assert.equal(commitIdentityWarning(checkout({ commitEmails: [LISTED] }), 'main', `${LISTED.toUpperCase()}\n`), null);
  // The setting on the local branch alone does not count: origin's tip is what a landing reads.
  assert.equal(commitIdentityWarning(checkout({ allow: [] }, { commitEmails: [LISTED] }), 'main', UNLISTED), null);
  assert.equal(commitIdentityWarning(checkout({ commitEmails: [] }), 'main', UNLISTED), null);
  assert.equal(commitIdentityWarning(checkout({ commitEmails: [LISTED] }), 'trunk', UNLISTED), null);
  assert.equal(commitIdentityWarning(checkout({ commitEmails: [LISTED] }), null, UNLISTED), null);
});
