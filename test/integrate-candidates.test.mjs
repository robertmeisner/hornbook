// The host accepts only the exact merge of the pinned target and the reviewed head, whatever the run's gates said.
// The stand-in Archon forges each wrong candidate with every gate completed (fixture evidence only).
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, integrate, journal, journalFiles, originMain, refusal, useArchon, verifies } from './integrate-helpers.mjs';

for (const [mode, code] of [['ff', 'fast-forward'], ['noop', 'already-integrated'], ['extra', 'candidate-parents'], ['tree', 'candidate-tree'], ['dirty', 'candidate-dirty']]) {
  test(`a forged ${mode} candidate is refused as ${code}; main and the ledger stay unchanged`, async () => {
    const p = fixture();
    const st = useArchon(p, mode);
    const before = originMain(p);
    assert.equal(await refusal(integrate(p)), code);
    const [name] = journalFiles(p);
    const j = journal(p, name.replace('.json', ''));
    assert.deepEqual([j.phase, j.refusal.code, j.refusal.kind], ['refused', code, 'final']);
    assert.equal(originMain(p), before);
    assert.equal(verifies(p).length, 0);
    assert.equal(st.checksRun(), 0);
  });
}
