// DH-2693: a lane command that is refused says its reason first and what it had noted before after it, so the pump, which
// shows the `hb: ` line alone, gives the reason. Fixture evidence only: a hook in the local bare remote refuses the push.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { projectIo } from '../src/pump.mjs';
import { git } from './backlog-helpers.mjs';
import { COORD, fixture, hb, originMain, useArchon } from './integrate-helpers.mjs';

process.env.HB_HEAVY_CHECKS = '0';

// A lane of DH-1 and DH-2, prepared and checked by the real command. The project lists the address its commits carry, so
// a landing notes the passed privacy check before it pushes.
function batch() {
  const p = fixture({ second: true });
  useArchon(p);
  const file = path.join(p.project, 'harness.json'), manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.integration.commitEmails = [git(p.project, 'log', '-1', '--format=%ae', 'origin/hb/task/DH-1')];
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  git(p.project, 'commit', '-qm', 'privacy settings', 'harness.json');
  git(p.project, 'push', '-q', 'origin', 'main');
  for (const args of [['prep', 'DH-1', 'DH-2'], ['check']]) {
    const r = hb(p, ['lane', ...args]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
  return p;
}

test('the pump gets the reason of a refused landing, not the check that passed before it', async () => {
  const p = batch(), before = originMain(p);
  fs.writeFileSync(path.join(p.remote, 'hooks/pre-receive'), '#!/bin/sh\necho no pushes today >&2\nexit 1\n', { mode: 0o755 });
  await assert.rejects(projectIo(p.project, COORD).lane('land'), (e) => {
    assert.match(e.message, /^the push was refused, nothing is recorded: /);
    return true;
  });
  assert.equal(originMain(p), before);
});

test('a landing that fails after its push says the failure first and the pushed commit after it', () => {
  const p = batch();
  const r = hb(p, ['lane', 'land', '--as', COORD], { HB_TEST_LANE_FAIL: 'before-record' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = r.stderr.split('\n'), at = lines.indexOf('hb: stopped by HB_TEST_LANE_FAIL');
  assert.ok(at >= 0, r.stderr);
  assert.ok(lines.indexOf(`pushed ${originMain(p).slice(0, 12)} to main`) > at, r.stderr);
});
