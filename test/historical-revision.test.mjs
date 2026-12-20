import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { historicalRevision } from './historical-revision.mjs';

const subject = 'Release (1.0)';
const timestamp = 1700000000;
function history(name) {
  const cwd = path.join(TEST_TMP, name);
  fs.mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  function commit(message = subject, content = 'verified', date = timestamp) {
    fs.writeFileSync(path.join(cwd, 'input'), content);
    git('add', 'input');
    git('commit', '-qm', message, '--allow-empty', '--date', `@${date} +0000`);
    return git('rev-parse', 'HEAD');
  }
  return { cwd, git, commit };
}

const source = history('original');
const fixture = {
  original: source.commit(), subject, timestamp,
  pins: { input: source.git('rev-parse', 'HEAD:input') },
};

test('loads the verified ancestor across two rewrites without the original object', () => {
  for (const name of ['first', 'second']) {
    const { cwd, git, commit } = history(name);
    commit(name);
    const expected = commit();
    commit('later', 'changed');
    assert.throws(() => git('show', fixture.original + ':input'));
    const revision = historicalRevision(cwd, fixture);
    assert.equal(revision, expected);
    assert.equal(git('show', revision + ':input'), 'verified');
  }
});

test('rejects missing, mismatched and ambiguous history and prefers an available original', () => {
  const { cwd, commit } = history('rejections');
  const reject = reason => assert.throws(() => historicalRevision(cwd, fixture), new RegExp(fixture.original + '.*' + reason));
  commit('different subject');
  commit(subject, 'verified', timestamp + 1);
  reject('missing');
  commit(subject, 'different');
  reject('mismatch');
  commit();
  reject('ambiguous');
  source.commit();
  assert.equal(historicalRevision(source.cwd, fixture), fixture.original);
});
