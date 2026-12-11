// hb lane hands over to the active release's hb; when the called hb holds changes that release lacks, it says so (DH-1918).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneHostNotice } from '../src/lane-host-notice.mjs';
import { hb, fixture as integrateFixture, ROOT, useArchon } from './integrate-helpers.mjs';
import { COORD } from './lane-fixture.mjs';

const versions = (order) => ({ hb: '0.12.423 (aaaaaaaaaaaa)', built: '0.12.422 (bbbbbbbbbbbb)', release: 'hornbook-0.12.422', order });

test('notice rule: one line for a newer or unordered hb, none for the same, an older hb or no active release', () => {
  for (const order of ['newer', 'unknown']) {
    const line = laneHostNotice(versions(order));
    assert.equal(typeof line, 'string', order);
    assert.doesNotMatch(line, /\n/, order);
    for (const part of ['hornbook-0.12.422', '0.12.422 (bbbbbbbbbbbb)', '0.12.423 (aaaaaaaaaaaa)', 'do not run in lanes', 'hb upgrade --bump patch']) assert.ok(line.includes(part), `${order}: ${part} in ${line}`);
  }
  for (const order of ['same', 'older']) assert.equal(laneHostNotice(versions(order)), null, order);
  assert.equal(laneHostNotice(null), null);
});

// A copy of hb with a higher version: the project's release still binds the fixture's own hb as its host.
function newerCli(p) {
  const root = path.join(p.root, 'newer-hb');
  for (const dir of ['bin', 'src', 'components/backlog/lib']) fs.cpSync(path.join(ROOT, dir), path.join(root, dir), { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ ...pkg, version: '99.0.0' }));
  return (args) => spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), ...args, '--project', p.project], { encoding: 'utf8', windowsHide: true });
}

test('lane commands through a newer hb print the notice on stderr and keep JSON on stdout', () => {
  const p = integrateFixture();
  useArchon(p);
  // The fixture's own hb, the release's builder, registers the host the newer hb hands over to, and says nothing.
  const own = hb(p, ['lane', 'status']);
  assert.equal(own.status, 0, own.stderr + own.stdout);
  assert.doesNotMatch(own.stderr, /do not run in lanes/);
  const newer = newerCli(p);
  const notice = /^hb: lanes run release test, built by hb .+, not this hb 99\.0\.0.*; changes in this hb do not run in lanes .*hb upgrade --bump patch/m;
  const status = newer(['lane', 'status', '--json']);
  assert.equal(status.status, 0, status.stderr + status.stdout);
  assert.match(status.stderr, notice);
  assert.doesNotThrow(() => JSON.parse(status.stdout), status.stdout);
  const land = newer(['lane', 'land', '--as', COORD]);
  assert.match(land.stderr, notice);
});
