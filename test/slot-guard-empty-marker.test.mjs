// DH-2208: a guard marker left empty by a process that died mid-write is reclaimed once past a short grace, and the
// marker withSlotGuard writes is never empty. Both copies of the guard are tested.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import * as shared from '../components/workflows/.shared/heavy-checks.mjs';
import * as backlog from '../components/backlog/lib/heavy-checks.mjs';

const copies = { 'workflows/.shared': shared, 'backlog/lib': backlog };

for (const [name, { withSlotGuard }] of Object.entries(copies)) {
  const setup = (label) => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, `${label}-`));
    const file = path.join(dir, 'queue');
    return { dir, file, marker: `${file}.custody-reclaim` };
  };

  test(`${name}: an empty marker older than the grace is reclaimed, the action runs and no marker is left`, () => {
    const { dir, file, marker } = setup('old');
    fs.writeFileSync(marker, '');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(marker, old, old);
    assert.equal(withSlotGuard(file, () => 'ran'), 'ran');
    assert.equal(fs.existsSync(marker), false);
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  test(`${name}: an unreadable marker older than the grace is reclaimed as well`, () => {
    const { file, marker } = setup('garbled');
    fs.writeFileSync(marker, '{"pid": 12');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(marker, old, old);
    assert.equal(withSlotGuard(file, () => true), true);
    assert.equal(fs.existsSync(marker), false);
  });

  test(`${name}: an empty marker younger than the grace still blocks and is kept`, () => {
    const { file, marker } = setup('young');
    fs.writeFileSync(marker, '');
    let ran = false;
    assert.equal(withSlotGuard(file, () => { ran = true; return true; }), false);
    assert.equal(ran, false);
    assert.equal(fs.readFileSync(marker, 'utf8'), '');
  });

  test(`${name}: the marker is written whole before the action runs and leaves no temporary file`, () => {
    const { dir, file, marker } = setup('whole');
    const seen = withSlotGuard(file, () => ({ content: JSON.parse(fs.readFileSync(marker, 'utf8')), names: fs.readdirSync(dir) }));
    assert.equal(seen.content.pid, process.pid);
    assert.deepEqual(seen.names, [path.basename(marker)]);
    assert.deepEqual(fs.readdirSync(dir), []);
  });
}
