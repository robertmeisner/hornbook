import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = fs.realpathSync(TEST_TMP);
const main = path.join(root, 'Project');
const linked = path.join(root, 'linked');
function git(cwd, args) {
  const { status, stdout: out, stderr: err } = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(status, 0, err);
  return { ok: true, status, out, err };
}
git(root, ['init', '-q', '-b', 'main', main]);
git(main, ['commit', '-qm', 'initial', '--allow-empty']);
git(main, ['worktree', 'add', '-q', '--detach', linked]);

// Keep Git's actual answers. Model a Windows volume under the test root so even
// absolute gitfile pointers survive the host's path.resolve on POSIX.
function windows(t, physical = main) {
  t.mock.property(process, 'platform', 'win32');
  const volume = path.join(root, 'C:', 'Project');
  const aliases = [volume, path.join(root, 'c:', 'Project'), path.join(root, 'C:', 'PROJECT')];
  for (const method of ['realpathSync', 'statSync', 'existsSync']) {
    const original = fs[method];
    t.mock.method(fs, method, (file, ...args) => {
      const normalized = typeof file === 'string' && path.normalize(file.replaceAll('\\', '/'));
      const alias = aliases.find((dir) => normalized === dir || normalized && normalized.startsWith(dir + path.sep));
      if (!alias) return original(file, ...args);
      const result = original(physical + normalized.slice(alias.length), ...args);
      return method === 'realpathSync' ? normalized : result;
    });
  }
  let commonReads = 0;
  return (alias, legacy = false) => (cwd, args) => {
    if (legacy && args[0] === 'worktree' && args.includes('-z')) return { ok: false, status: 129, out: '' };
    const result = git(cwd, args);
    if (args[0] !== 'rev-parse' || args.includes('--resolve-git-dir')) return result;
    const spelling = args.includes('--git-common-dir') && commonReads++ % 2 === 0 ? volume : alias;
    result.out = result.out.replaceAll(main.replaceAll('\\', '/') + '/.git', spelling + '/.git');
    return result;
  };
}

test('primary selects origin across drive, folder and separator aliases', (t) => {
  const run = windows(t);
  for (const alias of ['c:/Project', 'C:/PROJECT', 'C:\\Project']) {
    assert.equal(workflowConfig(main, run(root + '/' + alias)).alias, 'origin');
  }
});

test('linked uses the private route across administrative and shared directory aliases', (t) => {
  fs.writeFileSync(path.join(main, 'hornbook.json'), '{"workflowRemote":"private"}');
  t.after(() => fs.unlinkSync(path.join(main, 'hornbook.json')));
  const run = windows(t);
  for (const legacy of [false, true]) {
    const config = workflowConfig(linked, run(root + '/c:/Project', legacy));
    assert.equal(config.alias, 'private');
    assert.equal(config.manifestError, undefined);
  }
});

test('refusal for missing identity and a distinct repository even when only case differs', (t) => {
  const other = path.join(root, fs.existsSync(path.join(root, 'PROJECT')) ? 'other' : 'PROJECT');
  git(root, ['init', '-q', other]);
  const run = windows(t, other);
  assert.throws(() => workflowConfig(main, run(other)), /worktree could not be identified/);
  assert.throws(() => workflowConfig(main, run(root + '/C:/PROJECT')), /worktree could not be identified/);
  assert.throws(() => workflowConfig(main, run(root + '/missing')), /checkout root could not be identified/);
});
