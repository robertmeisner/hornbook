// DH-2961: the hb-coordinator skill says in one place what hb does, what the coordinator decides and how to act alone safely.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const SKILL = 'hb-coordinator/SKILL.md';
const PLAYBOOK = 'hb-delivery/coordinator-playbook.md';
const HEADING = 'What hb does and what you decide';

test('both shipped copies hold the table, the habits and the rule for scripts in one section, and the playbook leads there', async (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'coordinator-balance-'));
  t.after(() => removeFolder(dir));
  const component = (name) => ({ type: 'local', path: path.join(REPO, 'components', name) });
  const { codexSkills } = readJson(path.join(REPO, 'profiles/default/hornbook.json')).components.delivery;
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    components: {
      core: { kind: 'plugin', source: component('core') },
      policy: { kind: 'policy', source: component('policy') },
      delivery: { kind: 'plugin', source: component('delivery'), codexSkills },
    },
  });
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  for (const surface of ['claude/hb-delivery/skills', 'skills']) {
    const read = (file) => fs.readFileSync(path.join(built.dir, surface, file), 'utf8');
    const [card] = read(SKILL).split('\n## Where the detail lives');
    const section = card.split(`\n## ${HEADING}\n`)[1]?.split('\n## ')[0];
    assert.ok(section, `${surface}: the section stands in the card hb start prints`);

    const rows = section.split('\n').filter((line) => line.startsWith('|')).map((line) => line.split('|').slice(1, -1));
    assert.ok(rows.length > 2 && rows.every((row) => row.length === 2), `${surface}: a table of two columns`);
    const [hb, you] = [0, 1].map((column) => rows.map((row) => row[column]).join('\n'));
    for (const word of ['repeats', 'fixed order', 'forgotten', 'starting', 'waiting', 'recording', 'checking', 'landing']) assert.ok(hb.includes(word), `${surface}: hb does: ${word}`);
    for (const word of ['judgement', 'worth building', 'what was asked', 'finding weighs', 'unknown failure']) assert.ok(you.includes(word), `${surface}: you decide: ${word}`);

    const habits = section.split('\n').filter((line) => /^\d\. /.test(line));
    for (const habit of [/command of hb/, /before and after/, /one step .* at a time/, /Stop at the first .*do not repeat/, /success.*failure.*silence/]) {
      assert.equal(habits.filter((line) => habit.test(line)).length, 1, `${surface}: one line for ${habit}`);
    }
    for (const rule of [/script of your own calls hb's commands and does not replace them/, /clear word/, /second time becomes a task/]) assert.match(section, rule, surface);

    const fallbacks = read(PLAYBOOK).split('\n## Workflows and emergency fallbacks\n')[1].split('\n## ')[0];
    assert.ok(fallbacks.includes('`hb-coordinator`') && fallbacks.includes(HEADING), `${surface}: the playbook's part about emergencies leads to the section`);
  }
  // Measured, not capped: a fixed number would refuse the next task that has to add a line.
  const bytes = [SKILL, PLAYBOOK].reduce((sum, file) => sum + fs.statSync(path.join(REPO, 'components/delivery/skills', file)).size, 0);
  t.diagnostic(`the skill and the playbook have ${bytes} bytes together; before DH-2961 they had 129513`);
});
