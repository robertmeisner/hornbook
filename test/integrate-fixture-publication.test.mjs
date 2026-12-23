import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const fixture = fileURLToPath(new URL('./fixtures/integrate/fake-archon.cjs', import.meta.url));
const source = fs.readFileSync(fixture, 'utf8');

// Execute the real stand-in twice against one in-memory filesystem. The second invocation is an independent
// workflow get at the exact moment the first invocation announces its run ID, without scheduler timing.
function exercise(mode, refusals = 0) {
  const root = '/fixture-state';
  const files = new Map([[path.join(root, 'mode.json'), JSON.stringify(mode)]]);
  const fakeFs = {
    readFileSync(name) { if (!files.has(name)) { const e = new Error('missing'); e.code = 'ENOENT'; throw e; } return files.get(name); },
    writeFileSync(name, value) { files.set(name, String(value)); },
    appendFileSync(name, value) { files.set(name, (files.get(name) ?? '') + value); },
    renameSync(from, to) {
      assert.ok(files.has(from));
      if (refusals-- > 0) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      files.set(to, files.get(from)); files.delete(from);
    },
    existsSync(name) { return files.has(name); },
    readdirSync() { return []; },
    mkdirSync() {},
    writeSync(_fd, value) { output += value; },
  };
  let output = '';
  const run = (args, announce = () => {}) => {
    const processStub = {
      env: { FAKE_ARCHON_STATE: root }, argv: ['node', 'workflow', ...args], pid: 42,
      execPath: '/node', cwd: () => '/project', exit() {}, stdout: { write: announce },
    };
    const requireStub = (id) => {
      if (id === 'node:fs') return fakeFs;
      if (id === 'node:path') return path;
      if (id === 'node:child_process') return { spawnSync: () => ({ status: 0 }) };
      throw new Error(`unexpected module ${id}`);
    };
    vm.runInNewContext(source, { require: requireStub, process: processStub, __dirname: path.dirname(fixture) }, { filename: fixture });
  };
  const observed = [];
  run(['run', 'hornbook-integrate', '--branch', 'test', '--base', 'abc', '--from', 'def', 'target=abc reviewed=def'], (line) => {
    const id = line.match(/([0-9a-f-]{36})\.jsonl/)?.[1];
    assert.ok(id, 'stdout announcement names a run');
    output = '';
    run(['get', id]);
    const detail = JSON.parse(output);
    assert.equal(detail.id, id);
    assert.equal(detail.workflow_name, 'hornbook-integrate');
    assert.equal(detail.status, 'completed');
    assert.equal(detail.checkout_baseline.commit, 'abc');
    assert.deepEqual(detail.nodes.map(({ nodeId, state }) => [nodeId, state]), [
      ['provenance', 'completed'], ['merge', 'completed'], ['candidate', 'completed'], ['final-gate', 'completed'],
    ]);
    observed.push(id);
  });
  const saved = files.has(path.join(root, 'db.json')) ? JSON.parse(files.get(path.join(root, 'db.json'))) : null;
  return { observed, saved, unpublished: [...files.keys()].filter((name) => name.endsWith('.tmp')) };
}

test('an announced run can be independently read at its stdout announcement', () => {
  const { observed, saved } = exercise('merge');
  assert.equal(observed.length, 1);
  assert.equal(saved.runs[0].id, observed[0]);
});

test('quiet, two and none retain their output and persisted-record behavior', () => {
  for (const [mode, count] of [['quiet', 1], ['two', 2], ['none', 0]]) {
    const { observed, saved } = exercise(mode);
    assert.deepEqual(observed, [], `${mode} does not announce an ID`);
    assert.equal(saved.runs.length, count, `${mode} persisted runs`);
    assert.equal(Object.keys(saved.details).length, count, `${mode} persisted details`);
  }
});

test('a run is saved and announced although its state file is in use for a moment', () => {
  const { observed, saved, unpublished } = exercise('merge', 2);
  assert.equal(observed.length, 1);
  assert.equal(saved.runs[0].id, observed[0]);
  assert.deepEqual(unpublished, []);
});
