// The tracked tree is what a stranger reads (DH-797). It holds no personal home path, no email address that could reach a
// person and no actor id of a real person; every pattern here is a rule about the shape of the text, so the test never has
// to spell a private word. Fixtures use the neutral names below. Hosts, accounts and machines are not listed anywhere.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 1 << 26, windowsHide: true }).toString().split('\0').filter(Boolean);
const texts = tracked.flatMap((rel) => {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) return []; // a path deleted in the worktree, or a submodule
  const buf = fs.readFileSync(abs);
  return buf.includes(0) ? [] : [{ rel, text: buf.toString('utf8') }]; // binary files hold no prose
});

// Placeholder names fixtures and docs may use; nothing else may follow a home folder or `human:`.
const PATH_NAMES = new Set(['alice', 'bob', 'carol', 'me', 'someone', 'user', 'tester', 'username', 'you', 'x', 'u', 'name', 'runner', 'example']);
const HUMAN_IDS = new Set(['a', 'b', 'ada', 'alice', 'ann', 'bob', 'carol', 'dan', 'deputy', 'lead', 'mallory', 'other', 'override', 'owner', 'pat', 'po', 'shop-po', 'someone', 'stranger', 't', 'test', 'visitor', 'x', 'you']);

const HOME = /(?:\/(?:home|Users)\/|[A-Za-z]:[\\/]+Users[\\/]+)([A-Za-z0-9._-]+)/g;
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const HUMAN = /\bhuman:([A-Za-z0-9][A-Za-z0-9_-]*)/g;
// An address is allowed when it is a no-reply one or on a domain reserved for examples (RFC 2606 and RFC 6761).
const NEUTRAL_DOMAIN = /^(?:(?:[a-z0-9-]+\.)*(?:example\.(?:com|org|net)|invalid|test|localhost)|(?:[a-z0-9-]+\.)*noreply\.[a-z.]+)$/i;

const findings = (re, ok) => texts.flatMap(({ rel, text }) => [...text.matchAll(re)]
  .filter((m) => !ok(m))
  .map((m) => `${rel}:${text.slice(0, m.index).split('\n').length}`));

test('AC 1: no personal home path in a tracked file', () => {
  const bad = findings(HOME, (m) => PATH_NAMES.has(m[1].toLowerCase()) || !/[A-Za-z]/.test(m[1]));
  assert.deepEqual(bad, []);
});

test('AC 1: no email address that could reach a person in a tracked file', () => {
  const bad = findings(EMAIL, (m) => NEUTRAL_DOMAIN.test(m[1]) || /^noreply$/i.test(m[0].split('@')[0]) || /^git@github\.com$/.test(m[0]));
  assert.deepEqual(bad, []);
});

test('AC 1: no actor id of a real person in a tracked file', () => {
  const bad = findings(HUMAN, (m) => HUMAN_IDS.has(m[1]));
  assert.deepEqual(bad, []);
});

test('the patterns see what they are meant to see', () => {
  const sees = (re, s) => [...s.matchAll(re)].length;
  const zed = ['z', 'ed'].join(''); // joined, so this file never holds a sample the scan would flag
  assert.equal(sees(HOME, `/home/${zed} C:\\Users\\${zed} /Users/${zed}`), 3);
  assert.equal(sees(EMAIL, `${zed}@corp.io`), 1);
  assert.equal(NEUTRAL_DOMAIN.test('corp.io'), false);
  assert.equal(NEUTRAL_DOMAIN.test('users.noreply.github.com'), true);
  assert.equal(HUMAN_IDS.has(zed), false);
});

test('AC 3: no release folder other than the active one is tracked', () => {
  const active = JSON.parse(fs.readFileSync(path.join(ROOT, '.harness/active.json'), 'utf8')).release;
  const folders = new Set(tracked.filter((f) => f.startsWith('.harness/releases/')).map((f) => f.split('/')[2]));
  assert.deepEqual([...folders].filter((f) => f !== active), []);
});

test('AC 5: every commit CHANGELOG.md names exists in this repository', () => {
  const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: ROOT, windowsHide: true }).toString().trim() === 'true';
  const hashes = [...fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8').matchAll(/\(([0-9a-f]{7,40})\)/g)].map((m) => m[1]);
  assert.ok(hashes.length > 0);
  if (shallow) return; // a shallow clone holds no history to look in
  const missing = hashes.filter((h) => { try { execFileSync('git', ['cat-file', '-e', `${h}^{commit}`], { cwd: ROOT, stdio: 'ignore', windowsHide: true }); return false; } catch { return true; } });
  assert.deepEqual(missing, []);
});

test('AC 4 and 5: the community files exist and say what the task requires', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const contributing = read('CONTRIBUTING.md');
  for (const word of [/setup/i, /npm test/, /workflow/i, /licen[cs]/i, /without access to|do not need access/i]) assert.match(contributing, word);
  assert.match(read('SECURITY.md'), /private vulnerability reporting/i);
  for (const rel of ['.github/ISSUE_TEMPLATE/bug_report.md', '.github/ISSUE_TEMPLATE/feature_request.md', '.github/pull_request_template.md']) {
    const text = read(rel);
    for (const word of [/version/i, /command/i, /expected/i, /actual/i, /do not paste secrets/i]) assert.match(text, word, rel);
  }
});
