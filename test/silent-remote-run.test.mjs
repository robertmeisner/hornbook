// DH-2992: a step of a run that reads origin while the server takes the connection and then says nothing. The server runs
// in this process, the real gate in one of its own. A limit of one second (GIT_HTTP_LOW_SPEED_TIME) stands for hb's 60.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { statePath } from '../src/names.mjs';
import { clone, git, setup, snapshot, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { preloadArgs } from './runtime-fakes.cjs';
import { hasSsh, listen, nothingLeft, start, within } from './silent-remote-helpers.mjs';

const GATE = fileURLToPath(new URL('../components/workflows/.shared/gate.mjs', import.meta.url));
const COUNTER = preloadArgs(fileURLToPath(new URL('./count-git.mjs', import.meta.url)));
const fixture = () => snapshot('silent-remote-run', () => setup(1));
const ENV = { HB_INTEGRATION_BRANCH: 'main', HB_WORKFLOW_REFS: '', GIT_ALLOW_PROTOCOL: 'file:http:https:ssh' };

async function silentOrigin(t, project, scheme = 'http') {
  const server = await listen(t, net.createServer());
  git(project, 'remote', 'set-url', 'origin', `${scheme}://127.0.0.1:${server.port}/r.git`);
  return server;
}
// Runs one gate command to its end; `ended` stays false when it still waits at the deadline.
async function step(t, project, args, { env, nodeArgs = [] } = {}) {
  const run = start(t, [...nodeArgs, GATE, ...args], { cwd: project, env: { ...ENV, ...env } });
  await within(30000, () => run.ended);
  return run;
}
// The run folder of a build whose implementer reported open work, and what its stop check writes for the next try.
const unfinished = () => {
  const out = tmp();
  writeJsonFile(out, 'provenance.json', { criteriaSnapshot: { id: 'DH-1', version: '' } });
  writeJsonFile(out, 'implement-status.json', { complete: false, remaining: ['run: finish'] });
  return out;
};
function goesOn(out) {
  assert.match(fs.readFileSync(path.join(out, 'task-notes.md'), 'utf8'), /\n\ncannot fetch the ledger: the remote does not answer\n\n/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'implement-diagnostic.json'), 'utf8')).count, 1, 'the open item of the report was judged');
}

describe('a step of a run whose origin never answers', { concurrency: true }, () => {
  for (const [name, scheme, message, what] of [
    ['load-task', 'http', 'DH-1', 'the ledger'],
    ['load-task', 'ssh', 'DH-1', 'the ledger'],
    ['load-findings', 'http', 'DH-1 task', "the project's branches"],
    ['load-recheck', 'http', 'DH-1 task 0000', "the project's branches"],
    ['conflict-prepare', 'http', 'DH-1', 'main'],
  ]) {
    test(`${name} over ${scheme} ends with one line that says so`, { skip: scheme === 'ssh' && !hasSsh && 'this computer has no ssh' }, async (t) => {
      const { project } = fixture();
      const server = await silentOrigin(t, project, scheme);
      const run = await step(t, project, [name, tmp(), message], { env: { GIT_HTTP_LOW_SPEED_TIME: '1' } });
      assert.ok(run.ended, `the step ended by itself (${server.open.size} connection open)`);
      assert.equal(run.status, 1);
      assert.equal(run.err, `GATE FAILED: cannot fetch ${what} from origin: the remote does not answer\n`);
      assert.equal(server.taken(), 1, 'the remote was asked once');
      if (process.platform !== 'win32') await nothingLeft(server);
    });
  }

  test('a build goes on without the current notes and says why', async (t) => {
    const { project } = fixture();
    const server = await silentOrigin(t, project);
    const out = unfinished();
    const run = await step(t, project, ['implement-complete', out], { env: { GIT_HTTP_LOW_SPEED_TIME: '1' } });
    assert.ok(run.ended, `the step ended by itself (${server.open.size} connection open)`);
    goesOn(out);
    assert.equal(server.taken(), 1, 'the remote was asked once');
    if (process.platform !== 'win32') await nothingLeft(server);
  });

  // The read's own 60 seconds run out before hb's limit, which starts to count later.
  test('notes whose read was ended by its own time limit say the same', async (t) => {
    const out = unfinished();
    const ended = { status: null, signal: 'SIGTERM', stderr: '', error: { code: 'ETIMEDOUT', syscall: 'spawnSync git', message: 'spawnSync git ETIMEDOUT' } };
    const log = path.join(out, 'git.log');
    const run = await step(t, fixture().project, ['implement-complete', out], { nodeArgs: COUNTER, env: { HB_TEST_GIT_LOG: log, HB_TEST_GIT_FAIL_ONCE: 'fetch', HB_TEST_GIT_FAIL_RESULT: JSON.stringify(ended) } });
    assert.ok(run.ended);
    goesOn(out);
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith('{"args":["fetch"')).length, 1, 'it was not tried again');
  });

  // hornbook-conflict runs this release's gate on a task branch whose installed scripts can be older than the limit.
  test('a conflict step on a task branch with older scripts fetches with plain git and keeps its words', async (t) => {
    const { root, remote, project } = fixture();
    for (const [file, name] of [['remotes.mjs', 'function remoteGit'], ['ref-lock.mjs', 'const noAnswer']]) {
      const lib = statePath(project, 'bin/lib', file), text = fs.readFileSync(lib, 'utf8');
      assert.ok(text.includes(`export ${name}`));
      fs.writeFileSync(lib, text.replace(`export ${name}`, name));
    }
    git(project, 'commit', '-qam', 'the scripts of an older release');
    git(project, 'remote', 'set-url', 'origin', path.join(root, 'missing'));
    const failed = await step(t, project, ['conflict-prepare', tmp(), 'DH-1']);
    assert.equal(failed.status, 1);
    assert.match(failed.err, /^GATE FAILED: cannot fetch main: fatal: '[^\n]*missing' does not appear to be a git repository\n/);

    const other = clone(root, remote, 'other');
    fs.writeFileSync(path.join(other, 'main.txt'), 'main\n');
    git(other, 'add', 'main.txt');
    git(other, 'commit', '-qm', 'main moves on');
    git(other, 'push', '-q', 'origin', 'main');
    git(project, 'remote', 'set-url', 'origin', remote);
    const out = tmp();
    const run = await step(t, project, ['conflict-prepare', out, 'DH-1']);
    assert.equal(run.status, 0, run.err);
    assert.equal(run.out.trim(), 'clean');
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'conflict.json'), 'utf8')).state, 'clean');
    assert.ok(fs.existsSync(path.join(project, 'main.txt')), 'main is merged');
  });
});
