// DH-2383: the landing privacy check on a small real repository, called in-process. Private-looking values are joined at
// run time and every commit time is set through the git environment, so this file scans clean and reads no clock.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { commitEmailSettings, landingPrivacy } from '../src/landing-privacy.mjs';
import { hostMatcher, scanText } from '../src/private-material.mjs';

const NAME = 'qzjdoe';
const HOME = '/' + 'home/' + NAME;
const ADDRESS = NAME + '@' + 'mailbox-private.org';
const HOST = 'buildbox' + 'qz7';
const LISTED = 'dev@example.invalid';
const SOLO = 'solo' + '@' + 'mailbox-listed.org';
const SINCE = '2026-12-18T18:00:00Z';
const BEFORE = '2026-12-18T17:00:00Z', AFTER = '2026-12-18T19:00:00Z';
const values = [NAME, ADDRESS, HOST];
const AGENT = 'noreply' + '@' + 'agent-vendor.org';

let n = 0;
function repo(manifest) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'landing-privacy-'));
  git(dir, {}, 'init', '-q', '-b', 'main');
  git(dir, {}, 'config', 'maintenance.auto', 'false');
  if (manifest) put(dir, 'hornbook.json', JSON.stringify({ name: 'fixture', integration: manifest }));
  put(dir, 'old.md', `kept ${ADDRESS}\n`);
  const base = commit(dir, 'base');
  return { dir, base };
}
function git(cwd, env, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true }).trim();
}
function put(dir, name, body) {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), body);
}
// A commit of everything, made by `author` and `committer` (the listed address by default) at `at`.
function commit(dir, message, { author = LISTED, committer = author, at = AFTER } = {}) {
  git(dir, {}, 'add', '-A');
  git(dir, { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: author, GIT_COMMITTER_NAME: 'c', GIT_COMMITTER_EMAIL: committer, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }, 'commit', '-qm', `${message} ${++n}`);
  return git(dir, {}, 'rev-parse', 'HEAD');
}
const short = (dir, sha) => git(dir, {}, 'rev-parse', '--short', sha);
const noValue = (lines) => { for (const v of values) assert.ok(!lines.join('\n').toLowerCase().includes(v.toLowerCase()), `the output holds a private value: ${lines.join('\n')}`); };

test('each added line with a private address, a home-folder path or the host name is named by file, line and rule, never by value', () => {
  const { dir, base } = repo({ commitEmails: [LISTED] });
  put(dir, 'notes/a.md', ['clean', `mail ${ADDRESS}`, `log at ${HOME}/run.log`, `built on ${HOST.toUpperCase()} today`, `on ${HOST}x only`].join('\n'));
  // A line already at the base stays unreported; the line added under it is scanned.
  put(dir, 'old.md', `kept ${ADDRESS}\nnew clean line\n`);
  put(dir, 'docs/costs.md', `cost of ${HOME}\n`);
  put(dir, 'blob.bin', Buffer.from([0, 1, ...Buffer.from(HOME)]));
  const head = commit(dir, 'adds');
  const r = landingPrivacy(dir, head, base, head, { host: `${HOST}.lan` });
  assert.equal(r.ok, false);
  assert.deepEqual(r.lines.slice(0, -1), ['notes/a.md:2: email', 'notes/a.md:3: home-path', 'notes/a.md:4: host-name']);
  assert.match(r.lines.at(-1), /^next: remove each named value from its line on the task branch$/);
  noValue(r.lines);
  for (const state of ['.hornbook', '.harness']) {
    const file = `${state}/releases/v1/readme`;
    put(dir, `${state}/.gitattributes`, 'releases/** linguist-generated=true -diff\n');
    put(dir, file, 'kept\n');
    put(dir, 'photo.png', Buffer.from([0]));
    const before = commit(dir, 'saved release');
    put(dir, file, `kept\n${ADDRESS}\n${HOME}\n`);
    put(dir, 'photo.png', Buffer.from(`\0${ADDRESS}\n${HOME}\n`));
    const after = commit(dir, 'edited release');
    const findings = landingPrivacy(dir, after, before, after, { host: HOST });
    assert.equal(findings.ok, false);
    assert.deepEqual(findings.lines.slice(0, -1), [`${file}:2: email`, `${file}:3: home-path`]);
    noValue(findings.lines);
  }
});

test('a commit under an unlisted address after the cutoff is named by its short hash with the next step; earlier, listed and hb commits pass', () => {
  const { dir, base } = repo({ commitEmails: [LISTED.toUpperCase()], commitEmailsSince: SINCE });
  put(dir, 'a.txt', 'one\n');
  commit(dir, 'old identity', { author: ADDRESS, at: BEFORE });
  put(dir, 'b.txt', 'two\n');
  const bad = commit(dir, 'after the switch', { committer: ADDRESS });
  put(dir, 'c.txt', 'three\n');
  const head = commit(dir, 'integrate', { author: 'hb-integrate@localhost' });
  const r = landingPrivacy(dir, head, base, head, { host: HOST });
  assert.equal(r.ok, false);
  assert.deepEqual(r.lines.slice(0, -1), [`commit ${short(dir, bad)}: its committer address is not in integration.commitEmails`]);
  assert.match(r.lines.at(-1), /^next: the coordinator decides how each named commit is made again .*--reset-author.*reviewed again.*integration\.commitEmails through a task$/);
  noValue(r.lines);
});

test('a commit message with a private value stops the landing, named by commit and rule', () => {
  const { dir, base } = repo({ commitEmails: [LISTED], commitEmailsSince: SINCE });
  put(dir, 'a.txt', 'one\n');
  commit(dir, `before the cutoff, from ${HOME}/a.log`, { at: BEFORE });
  put(dir, 'b.txt', 'two\n');
  const subject = commit(dir, `Copy ${HOME}/run.log here`);
  put(dir, 'c.txt', 'three\n');
  const body = commit(dir, `A clean subject\n\nAsked by ${ADDRESS}.\nBuilt on ${HOST.toUpperCase()} today,\nand again on ${HOST}`);
  put(dir, 'd.txt', 'four\n');
  const head = commit(dir, 'A clean subject\n\nCloned from git@' + 'forge.example-host.org:team/repo.git');
  const r = landingPrivacy(dir, head, base, head, { host: HOST });
  assert.equal(r.ok, false);
  assert.deepEqual(r.lines.slice(0, -1), [
    `commit ${short(dir, body)}: its message holds private material: email, host-name`,
    `commit ${short(dir, subject)}: its message holds private material: home-path`,
  ]);
  assert.match(r.lines.at(-1), /^next: the coordinator decides how the message of each named commit is written again on its task branch.*reviewed again$/);
  noValue(r.lines);
});

test('a co-author line with a no-reply address lands; one with a private address does not', () => {
  const { dir, base } = repo({ commitEmails: [LISTED, SOLO] });
  put(dir, 'a.txt', 'one\n');
  commit(dir, `By an agent\n\nCo-Authored-By: Agent <${AGENT}>\nCo-Authored-By: Solo <${SOLO}>\nTask:`);
  put(dir, 'b.txt', 'two\n');
  const clean = commit(dir, `By an agent\n\nCo-Authored-By: Agent <${AGENT.replace('nor', 'No-R')}>\nTask:`);
  assert.equal(landingPrivacy(dir, clean, base, clean, { host: HOST }).ok, true);
  put(dir, 'c.txt', 'three\n');
  const bad = commit(dir, `By two\n\nCo-Authored-By: Agent <${AGENT}>\nCo-Authored-By: Pat <${ADDRESS}>\nTask:`);
  // The rule for added lines stays as it is: a no-reply address passes in a message only.
  put(dir, 'd.txt', `${AGENT}\n`);
  const head = commit(dir, 'a line with the address');
  const r = landingPrivacy(dir, head, base, head, { host: HOST });
  assert.equal(r.ok, false);
  assert.deepEqual(r.lines.filter((l) => !l.startsWith('next: ')), [`commit ${short(dir, bad)}: its message holds private material: email`, 'd.txt:1: email']);
  noValue(r.lines);
});

test('a clean range passes with one line naming the commits and changed files checked', () => {
  const { dir, base } = repo({ commitEmails: [LISTED], commitEmailsSince: SINCE });
  put(dir, 'a.txt', 'one\n');
  commit(dir, 'one', { author: ADDRESS, at: BEFORE });
  put(dir, 'b.txt', 'two\n');
  const head = commit(dir, 'two');
  assert.deepEqual(landingPrivacy(dir, head, base, head, { host: 'localhost' }), { ok: true, lines: ['privacy check: 2 commit(s) and 2 changed file(s) checked; no unlisted address or private material'] });
});

test('without integration.commitEmails, or with an empty list, nothing is checked', () => {
  for (const manifest of [null, { allow: [] }, { commitEmails: [], commitEmailsSince: 'soon' }]) {
    const { dir, base } = repo(manifest);
    put(dir, 'a.txt', `mail ${ADDRESS}\n`);
    const head = commit(dir, 'unlisted', { author: ADDRESS });
    assert.deepEqual(landingPrivacy(dir, head, base, head, { host: HOST }), { ok: true, lines: [] });
  }
});

test('a malformed setting refuses, naming the setting', () => {
  const cases = [
    [{ commitEmails: LISTED }, /^integration\.commitEmails is malformed/],
    [{ commitEmails: [LISTED, ' '] }, /^integration\.commitEmails is malformed/],
    [{ commitEmails: [LISTED], commitEmailsSince: '2026-12-18T19:00:00+01:00' }, /^integration\.commitEmailsSince is malformed/],
    [{ commitEmails: [LISTED], commitEmailsSince: 'yesterday' }, /^integration\.commitEmailsSince is malformed/],
  ];
  for (const [manifest, reason] of cases) {
    const { dir, base } = repo(manifest);
    const r = landingPrivacy(dir, base, base, base, { host: HOST });
    assert.equal(r.ok, false);
    assert.match(r.lines.join('\n'), reason);
    assert.equal(commitEmailSettings(dir, base).ok, false);
  }
});

test('the host-name rule matches the first label as a whole word regardless of case, never localhost', () => {
  const host = hostMatcher(`${HOST}.corp.lan`);
  assert.equal(host(`at ${HOST.toUpperCase()}:22`), true);
  assert.equal(host(`at ${HOST}-2`), true);
  assert.equal(host(`at ${HOST}2`), false);
  assert.equal(hostMatcher('localhost.localdomain')('on localhost'), false);
  assert.equal(hostMatcher('')('anything'), false);
  assert.deepEqual(scanText(`a\n${HOST}`, undefined, host), [{ line: 2, category: 'host-name' }]);
});
