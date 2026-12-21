import assert from 'node:assert/strict';
import test from 'node:test';
import { tasksView } from '../src/ui-tasks.mjs';
import { ID } from './ui-run-detail-helpers.mjs';
import { kept, png } from './ui-media-helpers.mjs';
import { box, writeJournal } from './ui-workflow-helpers.mjs';

test('only preserved media bound to this project, task and run contributes once per kind', () => {
  const { root: dir } = box('kinds');
  const render = dir => tasksView({ dir, key: 'shop' }, {
    read: () => ({ tasks: [{ id: 'DH-1', stage: 'READY' }] }),
  }).match(/aria-label="Recorded \w+"/g) ?? [];
  writeJournal(dir, { root: dir }, [1, 2, 3, 4, 5, 6, 7].map(n => ({
    run: ID(n), task: n === 3 ? 'DH-2' : 'DH-1', launch: n !== 4, verdict: 'passed', record: false,
  })));
  const a = kept({ dir }, 1, { 'old.JPG': png, 'other.jpeg': png, 'references/x.mp4': png });
  delete a.items[0].preview;
  a.items[1].preview = false;
  const bad = { ...a.items[2], path: 'bad.mp4', location: a.items[2].location.replace('references/x', 'bad') };
  for (const change of [{ preview: null }, { preview: 1 }, { status: 'failed' }, { status: 'missing' },
    { source: 'project' }, { sha256: 'bad' }, { location: 'wrong' }]) a.items.push({ ...bad, ...change });
  a.save();
  kept({ dir }, 2, { 'song.mp3': png });
  for (const n of [3, 4, 5, 6, 7]) {
    const m = kept({ dir }, n, { 'wrong.mp4': png });
    if (n === 5) m.save({ run: ID(2) });
    if (n === 6) m.save({ items: Array(129).fill(m.items[0]) });
    if (n === 7) m.save({ padding: 'x'.repeat(128 << 10) });
  }
  assert.deepEqual(render(dir).sort(), ['aria-label="Recorded audio"', 'aria-label="Recorded image"']);
  const other = box('other');
  kept({ dir: other.root }, 1, { 'other.mp4': png });
  assert.deepEqual(render(other.root), []);
});
