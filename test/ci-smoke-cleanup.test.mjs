import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { syncBuiltins } from './runtime-fakes.cjs';
import { removeFolder } from './remove-folder.mjs';

for (const outcome of ['success', 'archive failure', 'failed step', 'failed step and cleanup']) {
  test(`smoke cleanup after ${outcome}`, async () => {
    const neighbor = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-smoke-neighbor-'));
    const record = path.join(neighbor, 'record');
    fs.writeFileSync(record, 'keep');
    fs.chmodSync(neighbor, 0o555);
    const mode = fs.statSync(neighbor).mode;
    const original = cp.spawnSync;
    const { rmSync } = fs;
    const { exit } = process;
    const { error } = console;
    const messages = [];
    let root, snapshot;
    let archives = 0;
    const sourcePassed = !outcome.startsWith('failed step');
    try {
      cp.spawnSync = (cmd, args, { cwd, env }) => {
        if (cmd === 'git') {
          assert.ok(['init', 'add', 'commit', 'push'].includes(args[4]));
        } else {
          assert.equal(cmd, process.execPath);
          if (path.basename(args[0]) === 'ci-archive-smoke.mjs') {
            assert.ok(snapshot);
            assert.deepEqual(args, [path.resolve(import.meta.dirname, '../scripts/ci-archive-smoke.mjs')]);
            archives++;
            return { status: outcome === 'archive failure' ? 9 : 0 };
          }
          assert.equal(path.basename(args[0]), 'hb.mjs');
          if (args[1] === 'run') {
            if (args[2] === 'hornbook-selftest') return { status: 0, stdout: '{"run":"fixture"}' };
            assert.deepEqual(args.slice(2), ['--wait', 'fixture', '--as', 'ci:smoke']);
            root = path.dirname(cwd);
            assert.equal(env.ARCHON_HOME, path.join(root, 'archon-home'));
            snapshot = path.join(env.ARCHON_HOME, 'workflow-source', 'store', 'snapshot');
            fs.mkdirSync(snapshot, { recursive: true });
            fs.writeFileSync(path.join(snapshot, 'source'), 'protected');
            fs.symlinkSync(neighbor, path.join(snapshot, 'link'), 'junction');
            fs.chmodSync(snapshot, 0o555);
            return { status: sourcePassed ? 0 : 7 };
          }
          assert.ok(['init', 'apply', 'doctor'].includes(args[1]));
        }
        return { status: 0 };
      };
      syncBuiltins();
      console.error = message => messages.push(message);
      process.exit = code => { throw new Error(`exit ${code}`); };
      if (outcome === 'failed step and cleanup') {
        fs.rmSync = dir => fs.rmdirSync(dir);
      }
      const run = import(`../scripts/ci-smoke.mjs?case=${outcome}`);
      if (outcome === 'success') await run;
      else {
        await assert.rejects(run, outcome !== 'failed step and cleanup' ? /^Error: exit 1$/ : /ENOTEMPTY|EPERM/);
        assert.ok(messages.includes(outcome === 'archive failure'
          ? 'ci-smoke: failed at step: archive smoke (exit 9)'
          : 'ci-smoke: failed at step: hb run --wait (exit 7)'));
      }
      assert.equal(archives, sourcePassed ? 1 : 0);
      assert.ok(root);
      assert.equal(fs.existsSync(root), outcome === 'failed step and cleanup');
      assert.equal(fs.statSync(neighbor).mode, mode);
      assert.equal(fs.readFileSync(record, 'utf8'), 'keep');
    } finally {
      cp.spawnSync = original;
      fs.rmSync = rmSync;
      syncBuiltins();
      process.exit = exit;
      console.error = error;
      if (snapshot && fs.existsSync(snapshot)) fs.chmodSync(snapshot, 0o755);
      if (root) removeFolder(root);
      fs.chmodSync(neighbor, 0o755);
      removeFolder(neighbor);
    }
  });
}
