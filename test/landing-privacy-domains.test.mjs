// DH-2385: `@<domain>` entries in integration.commitEmails, on a small real repository called in-process. Private-looking
// values are joined at run time and every commit time is set through the git environment, so this file scans clean and
// reads no clock.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { commitEmailSettings, landingPrivacy } from '../src/landing-privacy.mjs';
import { commitIdentityWarning } from '../src/doctor.mjs';

const AT = '2026-12-18T19:00:00Z';
// Domains the public-domain rule does not skip, so only the setting can allow them in a file.
const TEAM = 'qzteam' + '-corp.org', SOLO = 'qzsolo' + '@mailbox-qz.org', OTHER = 'qzother' + '@mailbox-qz.org';

let n = 0;
function repo(commitEmails) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'landing-privacy-domains-'));
  git(dir, {}, 'init', '-q', '-b', 'main');
  git(dir, {}, 'config', 'maintenance.auto', 'false');
  fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ name: 'fixture', integration: { commitEmails } }));
  return { dir, base: commit(dir, 'base', 'hb@localhost') };
}
function git(cwd, env, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true }).trim();
}
function commit(dir, message, address) {
  fs.writeFileSync(path.join(dir, `f${++n}.txt`), `${n}\n`);
  git(dir, {}, 'add', '-A');
  git(dir, { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: address, GIT_COMMITTER_NAME: 'c', GIT_COMMITTER_EMAIL: address, GIT_AUTHOR_DATE: AT, GIT_COMMITTER_DATE: AT }, 'commit', '-qm', `${message} ${n}`);
  return git(dir, {}, 'rev-parse', 'HEAD');
}
const short = (dir, sha) => git(dir, {}, 'rev-parse', '--short', sha);

test('domain entry: every address of exactly that domain passes regardless of case; other domains and subdomains are refused', () => {
  const { dir, base } = repo(['@team.invalid']);
  commit(dir, 'dev', 'dev@team.invalid');
  const ok = commit(dir, 'ops', 'Ops@TEAM.invalid');
  assert.deepEqual(landingPrivacy(dir, ok, base, ok, { host: 'localhost' }), { ok: true, lines: ['privacy check: 2 commit(s) and 2 changed file(s) checked; no unlisted address or private material'] });
  for (const address of ['dev@example.org', 'dev@sub.team.invalid', 'dev@otherteam.invalid']) {
    const bad = commit(dir, 'outsider', address);
    const r = landingPrivacy(dir, bad, `${bad}~1`, bad, { host: 'localhost' });
    assert.equal(r.ok, false, address);
    assert.deepEqual(r.lines.slice(0, -1), [`commit ${short(dir, bad)}: its author and committer address is not in integration.commitEmails`], address);
  }
});

test('allowed address in a file: an address the setting allows, exactly or by its domain, is not named; another private address is', () => {
  const { dir, base } = repo([`@${TEAM}`, SOLO]);
  fs.writeFileSync(path.join(dir, 'notes.md'), [`team dev@${TEAM.toUpperCase()}`, `solo ${SOLO}`, `other ${OTHER}`, `sub dev@sub.${TEAM}`].join('\n'));
  const head = commit(dir, 'notes', `dev@${TEAM}`);
  const r = landingPrivacy(dir, head, base, head, { host: 'localhost' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.lines.slice(0, -1), ['notes.md:3: email', 'notes.md:4: email']);
  assert.ok(!r.lines.join('\n').includes('qz'), r.lines.join('\n'));
});

test('malformed domain: an entry that is only @, holds a second @ or a space is refused; exact entries still read', () => {
  for (const entry of ['@', ' @ ', '@a@team.invalid', '@team .invalid']) {
    const { dir, base } = repo([entry]);
    const r = landingPrivacy(dir, base, base, base, { host: 'localhost' });
    assert.equal(r.ok, false, entry);
    assert.match(r.lines.join('\n'), /^integration\.commitEmails is malformed: expected a list of addresses/, entry);
  }
  const { dir, base } = repo(['Dev@Example.invalid', ' @team.invalid ']);
  assert.deepEqual(commitEmailSettings(dir, base), { ok: true, emails: ['dev@example.invalid', '@team.invalid'], since: null });
});

test('hb doctor does not warn for a checkout address a domain entry allows, and still warns for a subdomain', () => {
  const { dir, base } = repo(['@team.invalid']);
  git(dir, {}, 'update-ref', 'refs/remotes/origin/main', base);
  assert.equal(commitIdentityWarning(dir, 'main', 'Dev@Team.invalid'), null);
  assert.match(commitIdentityWarning(dir, 'main', 'dev@sub.team.invalid'), /is not one integration\.commitEmails at origin\/main lists/);
});
