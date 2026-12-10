// DH-1713: the backlog's patch comparison streams the diff through a temporary file, so no output buffer limits the
// size of a comparable change. A spawn seam forces a 64 KiB buffer in place of the real 256 MiB one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { asker } from '../components/backlog/lib/state.mjs';

const sh = (cwd, ...args) => {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
};
function repo() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'patch-'));
  sh(dir, 'init', '-q');
  sh(dir, 'config', 'user.email', 't@example.com');
  sh(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  return { dir, commit: (msg) => { sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', msg); return sh(dir, 'rev-parse', 'HEAD'); } };
}
// The id the issue's shell pipeline gives for a..b.
const pipelineId = (dir, a, b) => {
  const res = spawnSync(`git diff --no-color --binary ${a} ${b} -- . ":(exclude)backlog" | git patch-id --stable`, { cwd: dir, shell: true, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.split(' ')[0];
};
// The real spawn with its output buffer forced to 64 KiB; records every git argument list.
function smallBuffer() {
  const calls = [];
  setGitSpawn({ spawn: (cmd, args, options) => { calls.push(args); return spawnSync(cmd, args, { ...options, maxBuffer: 64 * 1024, windowsHide: true }); } });
  return calls;
}
afterEach(() => setGitSpawn());

test('a diff larger than the output buffer still gives the shell pipeline id', () => {
  const r = repo();
  const a = r.commit('a');
  fs.writeFileSync(path.join(r.dir, 'big.txt'), Array.from({ length: 20000 }, (_, i) => `line ${i} of a large change that no buffer holds\n`).join(''));
  const b = r.commit('b');
  smallBuffer();
  const id = asker(r.dir).patchId(a, b);
  assert.notEqual(id, null);
  assert.equal(id, pipelineId(r.dir, a, b));
});

test('a text change and a binary file give the shell pipeline id; a change only under backlog/ is empty', () => {
  const r = repo();
  const a = r.commit('a');
  fs.writeFileSync(path.join(r.dir, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(r.dir, 'b.bin'), Buffer.from([0, 1, 2, 255, 0, 128, 7, 0]));
  fs.mkdirSync(path.join(r.dir, 'backlog'));
  fs.writeFileSync(path.join(r.dir, 'backlog', 't.md'), 'task\n');
  const b = r.commit('b');
  fs.writeFileSync(path.join(r.dir, 'backlog', 't.md'), 'task changed\n');
  const c = r.commit('c');
  const ask = asker(r.dir);
  assert.equal(ask.patchId(a, b), pipelineId(r.dir, a, b));
  assert.match(ask.patchId(a, b), /^[0-9a-f]{40}$/);
  assert.equal(ask.patchId(b, c), 'empty');
});

test('the temporary diff folder is removed after a computed patch and after a failed one', () => {
  const r = repo();
  const a = r.commit('a');
  fs.writeFileSync(path.join(r.dir, 'a.txt'), 'two\n');
  const b = r.commit('b');
  const calls = smallBuffer();
  const folder = () => {
    const out = calls.flat().find((x) => x.startsWith('--output='));
    assert.ok(out, `no --output= argument in ${JSON.stringify(calls)}`);
    calls.length = 0;
    return path.dirname(out.slice('--output='.length));
  };
  const ask = asker(r.dir);
  assert.match(ask.patchId(a, b), /^[0-9a-f]{40}$/);
  const done = folder();
  assert.match(path.basename(done), /^hb-patch-/);
  assert.equal(fs.existsSync(done), false);
  assert.equal(ask.patchId('f'.repeat(40), b), null);
  const failed = folder();
  assert.equal(fs.existsSync(failed), false);
  assert.match(ask.patchCause('f'.repeat(40), b), /bad object f{40}/);
});
