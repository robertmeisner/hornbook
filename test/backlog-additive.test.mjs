// DH-657: a project lists its additive shared files in the ledger's hb.json (parallel.additive); two claims that overlap
// only inside that list share the path instead of refusing each other.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parallelSettings, pathOverlap } from '../components/backlog/lib/groom.mjs';
import { ownershipOverlap } from '../components/backlog/task.mjs';
import { run, setup } from './backlog-helpers.mjs';

const { exclusive } = parallelSettings({ parallel: { exclusive: ['package.json'], additive: ['CHANGELOG.md', 'locales/', 'package.json'] } });

test('an overlap that lies inside an additive entry is shared, whatever shape the two paths have', () => {
  // Two folder-wide claims on the additive folder, and a file in it against a folder that holds it.
  assert.deepEqual(pathOverlap(['locales/'], ['locales/'], exclusive), { blocking: [], shared: ['locales/'] });
  assert.deepEqual(pathOverlap(['locales/en.json'], ['src/', 'locales/'], exclusive), { blocking: [], shared: ['locales/en.json'] });
  assert.deepEqual(pathOverlap(['.'], ['CHANGELOG.md'], exclusive), { blocking: [], shared: ['.'] });
  // The path-ownership query a builder makes before it edits a file answers shared as well.
  assert.deepEqual(ownershipOverlap(['locales/pl.json'], ['locales/'], exclusive, 'linux'), { blocking: [], shared: ['locales/pl.json'] });
  // DH-1356: the same source file inside an additive entry stays shared, while one outside every entry blocks.
  assert.deepEqual(pathOverlap(['locales/en.json'], ['locales/en.json'], exclusive), { blocking: [], shared: ['locales/en.json'] });
  assert.deepEqual(ownershipOverlap(['src/shared.mjs'], ['src/shared.mjs'], exclusive, 'linux'), { blocking: [['src/shared.mjs', 'src/shared.mjs']], shared: [] });
});

test('every other overlap keeps its rule', () => {
  assert.equal(pathOverlap(['src/'], ['src/'], exclusive).blocking.length, 1);
  // A folder that holds more than the additive folder still blocks another claim on that wider folder.
  assert.equal(pathOverlap(['.'], ['src/'], exclusive).blocking.length, 1);
  // The exclusive list wins over the additive one.
  assert.equal(pathOverlap(['package.json'], ['package.json'], exclusive).blocking.length, 1);
  // Without the setting nothing changes.
  assert.equal(pathOverlap(['locales/'], ['locales/'], parallelSettings({}).exclusive).blocking.length, 1);
});

test('an entry is one exact file or a folder ending in /; anything else is refused with its key', () => {
  // A glob would silently stand for the folder that holds it, and a folder without its slash could be meant as a file.
  for (const bad of ['CHANGELOG.md', [1], ['.'], [''], ['src/*/x.json'], ['docs/chapter?.md'], ['src/[ab].json'], ['src/locales'],
    ['../shared/'], ['docs/../../x.md'], ['/etc/hosts'], ['C:/repo/x.md'], ['\\\\server\\share\\x.md']]) {
    assert.throws(() => parallelSettings({ parallel: { additive: bad } }), /hb\.json parallel\.additive must be an array of exact file paths, or folder paths ending in \//, JSON.stringify(bad));
  }
  // A name that only starts with two dots is still below the root.
  assert.doesNotThrow(() => parallelSettings({ parallel: { additive: ['..config/', 'docs/..notes.md'] } }));
});

test('a person sets the additive list; an agent with no role or delegation is refused with who may and the command', () => {
  const { project } = setup(1);
  const value = '["CHANGELOG.md","locales/"]';
  // An implementer and a coordinator the ledger does not name as such are agents: both are refused.
  for (const as of ['codex:a', 'claude:coord']) {
    const refused = run(project, ['set', 'parallel.additive', value, '--channel', 'chat: share them'], { as });
    assert.equal(refused.status, 1, as);
    assert.match(refused.stderr, /may not change parallel\.additive: it is changed by a person, the owner \(none named\), the coordinator \(none\) or product owner \(none\) default, a ledger-wide owner or PO delegate: hb task set parallel\.additive <value> --channel/, as);
  }
  assert.equal(run(project, ['set', 'parallel.additive', value], { as: 'human:robert' }).status, 0);
  // DH-1404: a name pattern in the last segment is accepted; a `*` in a folder segment is still refused.
  const glob = run(project, ['set', 'parallel.additive', '["src/*/x.json"]'], { as: 'human:robert' });
  assert.equal(glob.status, 1);
  assert.match(glob.stderr, /parallel\.additive must be an array of exact file paths/);
});
