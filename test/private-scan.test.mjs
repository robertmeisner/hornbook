import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { scanText } from '../scripts/scan-private-material.mjs';

const script = fileURLToPath(new URL('../scripts/scan-private-material.mjs', import.meta.url));
const root = fs.mkdtempSync(path.join(TEST_TMP, 'private-scan-'));
test.after(() => removeFolder(root));
const put = (dir, name, body) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), body);
};
const run = (cwd, ...args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', windowsHide: true });

// Private-looking values are joined at run time so this file itself scans clean.
const NAME = 'qzjdoe';
const HOME = '/' + 'home/' + NAME;
const ADDRESS = NAME + '@' + 'mailbox-private.org';
const TERM = 'vexillo' + 'quorn';
const secrets = [NAME, ADDRESS, TERM, 'mailbox-private'];
const listFile = path.join(root, 'private-list.txt');
fs.writeFileSync(listFile, `\n${TERM}\n`);

test('the scan reports each kind of private detail by path, line and category and exits 1', () => {
  const dir = path.join(root, 'dirty');
  put(dir, 'notes.md', [
    'clean line',
    `log at ${HOME}/project/run.log`,
    JSON.stringify({ folder: 'C:' + '\\Users\\' + NAME + '\\work' }),
    `owner ${HOME}`,
    `mail ${ADDRESS} please`,
    `a ${TERM.toUpperCase()} here`,
    `/Users/${NAME}`,
  ].join('\n'));
  put(dir, 'image.bin', Buffer.from([0, 1, 2, ...Buffer.from(HOME)]));
  const r = run(dir, '--list', listFile, '.');
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [
    'notes.md:2: home-path',
    'notes.md:3: home-path',
    'notes.md:4: home-path',
    'notes.md:5: email',
    'notes.md:6: term',
    'notes.md:7: home-path',
    'private scan: 1 files scanned, 1 binary skipped, 6 matches',
  ]);
  for (const s of secrets) {
    assert.ok(!r.stdout.toLowerCase().includes(s.toLowerCase()), 'no matched value in output');
    assert.ok(!r.stderr.toLowerCase().includes(s.toLowerCase()), 'no matched value in errors');
  }
});

test('placeholders, sandbox users, relative paths, SSH remotes, URL users and version pins are no match', () => {
  const dir = path.join(root, 'clean');
  put(dir, 'ok.md', [
    'see /' + 'home/<name>/project and C:\\\\Users\\\\<you>\\\\x',
    '/' + 'home/alice/x, /' + 'home/bench/run, /' + 'home/codex, /' + 'Users/ok/, /' + 'home/a-person-with-a-long-name/x',
    '<T>\\' + 'home\\AppData and $T/' + 'home/xdg and ${HOME}/' + 'home/q and ~/projects and ~/.claude',
    'git@' + 'github.com:owner/repo.git and url.git@' + 'github.com:.insteadof and ssh://git@' + 'host.example.net/repo',
    'https://user@' + 'git.server.org/repo and pkg@1.2.3 and backlog.md@1.55.3 and plugin@marketplace',
    'dev@' + 'example.com, ci@' + 'build.test, x@' + 'host.invalid, 1+name@' + 'users.noreply.github.com',
  ].join('\n'));
  const r = run(dir, '--list', listFile, '.');
  assert.equal(r.stdout, 'private scan: 1 files scanned, 0 binary skipped, 0 matches\n');
  assert.equal(r.stderr, '');
  assert.equal(r.status, 0);
});

test('docs/costs.md is never opened or walked, and excluded prefixes are skipped', () => {
  const dir = path.join(root, 'costs');
  put(dir, 'docs/costs.md/inner.md', `${TERM}\n`);
  put(dir, '.hornbook/state.md', `${HOME}\n`);
  put(dir, 'docs/guide.md', 'fine\n');
  const r = run(dir, '--list', listFile, '--exclude', '.hornbook', '.');
  assert.equal(r.stderr, '');
  assert.equal(r.stdout, 'private scan: 1 files scanned, 0 binary skipped, 0 matches\n');
  assert.equal(r.status, 0);
});

test('a Git checkout root is scanned by its tracked files only', () => {
  const dir = path.join(root, 'repo');
  fs.mkdirSync(dir);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Scan fixture', '-c', 'user.email=scan@example.invalid', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd: dir, windowsHide: true });
  git('init', '-q');
  put(dir, 'tracked.md', `${HOME}\n`);
  put(dir, 'untracked.md', `${HOME}\n`);
  git('add', 'tracked.md');
  const r = run(dir, '.');
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, 'tracked.md:1: home-path\nprivate scan: 1 files scanned, 0 binary skipped, 1 matches\n');
});

test('a missing path or an unknown option stops with exit 2 and names no value', () => {
  assert.equal(run(root, path.join(root, 'nowhere')).status, 2);
  assert.equal(run(root, '--bogus', '.').status, 2);
  const r = run(root, '--list', path.join(root, 'absent-list'), '.');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot read the --list file \(ENOENT\)/);
});

test('scanText keeps each category per line', () => {
  assert.deepEqual(scanText(`x\n${HOME} ${ADDRESS}`), [{ line: 2, category: 'home-path' }, { line: 2, category: 'email' }]);
});

test('a line of a million characters does not hold up the scan', () => {
  const rules = new URL('../src/private-material.mjs', import.meta.url).href;
  const code = `import { scanText } from ${JSON.stringify(rules)};
    const word = 'a'.repeat(1_000_000);
    console.log(JSON.stringify(scanText([word, word + ' ' + ${JSON.stringify(ADDRESS)}, 'x@a.' + word + '1'].join('\\n'))));`;
  // The limit comes from outside, because a pattern that reads the word again and again blocks its own process.
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 180_000, windowsHide: true });
  assert.notEqual(r.error?.code, 'ETIMEDOUT', 'the scan did not end within three minutes');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [{ line: 2, category: 'email' }]);
});
