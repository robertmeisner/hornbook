// DH-2692: a check's record names the `node` on PATH, which the check commands get, and not the Node hb itself runs on;
// a landing does not trust a pass from another version. Each hb is a process of its own, since hb reads the version once.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { COORD, checksRun, fixture, originMain } from './lane-fixture.mjs';
import { laneStatus } from '../src/lane.mjs';

const HB = path.join(import.meta.dirname, '..', 'bin', 'hb.mjs');

test('another node on PATH runs the checks again', { skip: process.platform === 'win32' && 'the stand-in node is a POSIX shell script' }, () => {
  const p = fixture();
  // hb runs on this process's Node, with a `node` on PATH that names a version of its own and otherwise is the real one.
  const hb = (version, ...args) => {
    const bin = path.join(p.root, `node-${version}`);
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\n[ "$1" = --version ] && { echo ${version}; exit 0; }\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
    const r = spawnSync(process.execPath, [HB, 'lane', ...args, '--project', p.project],
      { env: { ...process.env, HB_HEAVY_CHECKS: '0', PATH: `${bin}${path.delimiter}${process.env.PATH}` }, encoding: 'utf8', windowsHide: true });
    return { status: r.status, text: r.stdout + r.stderr };
  };
  const passes = (...args) => {
    const r = hb(...args);
    assert.equal(r.status, 0, r.text);
    return r.text;
  };
  const recorded = () => laneStatus(p.project).result.records.map((c) => c.execution.node);

  passes('v98.0.0', 'prep', 'DH-1', 'DH-2');
  passes('v98.0.0', 'check');
  assert.deepEqual(recorded(), ['v98.0.0']);
  assert.match(passes('v98.0.0', 'check'), /the checks already passed on the lane head/);
  assert.equal(checksRun(p), 1);

  const before = originMain(p);
  const refused = hb('v99.0.0', 'land', '--as', COORD);
  assert.notEqual(refused.status, 0, refused.text);
  assert.match(refused.text, /the `node` on PATH or the check time limit changed.*run hb lane check/);
  assert.equal(originMain(p), before);

  passes('v99.0.0', 'check');
  assert.deepEqual(recorded(), ['v99.0.0']);
  assert.equal(checksRun(p), 2);
  passes('v99.0.0', 'land', '--as', COORD);
  assert.notEqual(originMain(p), before);
});
