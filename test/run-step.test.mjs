import test from 'node:test';
import assert from 'node:assert/strict';
import { TEST_TMP } from './temp-root.mjs';
import { activeRow } from '../src/brief.mjs';
import { report } from '../src/report.mjs';
import { liveLine } from '../src/ui-board.mjs';
import { trackRow } from '../src/ui-overview-tracks.mjs';
import { activeRows } from '../src/ui-workflows.mjs';
import { neverStarted } from '../src/archon.mjs';

const now = '2026-12-12T12:00:00Z';
for (const fields of [{ active_nodes: ['review-r1'] }, { current_step_name: 'review-r1' },
  { active_nodes: ['review-r1', 'review-r2'], current_step_name: 'old' }]) {
  const row = { ...fields, id: 'abcdef01', status: 'running', started_at: '2026-12-12T10:00:00Z',
    metadata: { workflow_source: { origin: TEST_TMP } } };
  const expected = fields.active_nodes?.join(', ') ?? 'review-r1';
  test('listed steps ' + JSON.stringify(fields), async () => {
    assert.equal(activeRow(row, now).currentStep, expected);
    assert.ok(liveLine({ key: 'p' }, row, Date.parse(now)).includes(expected));
    const nodes = expected.split(', ').map((id) => ({ id }));
    const html = trackRow('p', row, null, { nodes }, 1);
    for (const { id } of nodes) assert.ok(html.includes('class="ov-step-id">' + id + '</span>'));
    assert.equal(activeRows({}, {}, [row], new Map(), { launches: new Map() })[0].step, expected);
    assert.equal(neverStarted({ ...row, status: 'pending' }, Date.parse(now)), false);
    const panel = await report(TEST_TMP, { now, runs: () => ({ runs: [row] }), env: {}, ui: () => null });
    assert.equal(panel.running.find((r) => r.id === row.id)?.result, expected + ', 2h 00m');
  });
}
