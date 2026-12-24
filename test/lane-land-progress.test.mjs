// DH-2690, issue 395: hb lane land says each phase on standard error as it begins, so an interrupted landing shows what
// was done. laneLand runs in this process on the shared lane fixture, with standard error captured.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneLand } from '../src/lane.mjs';
import { COORD, fixture, message, originMain, prepared, receipts } from './lane-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

// What fn writes on standard error, as lines, beside what it returns.
function saying(fn) {
  const { write } = process.stderr;
  let text = '';
  process.stderr.write = (chunk) => { text += chunk; return true; };
  try { return { result: fn(), said: text.split('\n').filter(Boolean), text }; } finally { process.stderr.write = write; }
}
const land = (p) => laneLand(p.project, { actor: COORD });
const verified = (p) => ['DH-1', 'DH-2'].map((id) => receipts(p, id, 'verify').length);

test('a landing cut off after the push has named the pushed commit, and a second call finishes it', () => {
  const p = fixture(), { head } = prepared(p), before = originMain(p);
  // A refused push is announced, and never called pushed.
  const hook = path.join(p.remote, 'hooks/pre-receive');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const refused = saying(() => message(() => land(p)));
  assert.match(refused.result, /^the push was refused, nothing is recorded: /);
  assert.match(refused.text, /\bpushing\b/);
  assert.doesNotMatch(refused.text, /\bpushed\b/);
  assert.equal(originMain(p), before);
  fs.rmSync(hook);

  process.env.HB_TEST_LANE_FAIL = 'before-record';
  let cut;
  try { cut = saying(() => message(() => land(p))); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  assert.match(cut.result, /stopped by HB_TEST_LANE_FAIL/);
  assert.match(cut.said[0], /reading 2 tasks\b.*same command again.*where it stopped/);
  assert.ok(cut.said.some((l) => l.includes(`pushed ${head}`)), cut.text);
  assert.equal(originMain(p), head);
  assert.deepEqual(verified(p), [0, 0]);

  const again = saying(() => land(p));
  assert.equal(again.result.ok, true, again.result.lines.join('\n'));
  assert.doesNotMatch(again.text, /\bpush(ing|ed)\b/, 'the second call pushes nothing');
  assert.equal(originMain(p), head);
  assert.deepEqual(verified(p), [1, 1]);
});

test('a complete landing says its phases on standard error only', () => {
  const p = fixture(), { head } = prepared(p);
  const { result, said } = saying(() => land(p));
  assert.equal(result.ok, true);
  const phases = [/reading 2 tasks/, /pushing/, new RegExp(`pushed ${head}`), /recording 2 receipts/, /cleaning up/];
  assert.equal(said.length, phases.length, said.join('\n'));
  phases.forEach((phase, i) => assert.match(said[i], phase));
  // The pump takes the last line that begins with `hb: ` for a refusal, so no phase begins that way.
  assert.ok(said.every((l) => !l.startsWith('hb: ')), said.join('\n'));
  assert.deepEqual(said.filter((l) => result.lines.includes(l)), []);
  assert.ok(result.lines.includes(`pushed ${head.slice(0, 12)} to main`), result.lines.join('\n'));
});
