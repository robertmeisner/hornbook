// DH-2928: settings hb cannot parse are refused with the file's name and the reason, and their content is never shown.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { permission } from '../src/integrate.mjs';
import { loadManifest, readProjectManifest } from '../src/manifest.mjs';
import { fixtures, git, run, tmp } from './backlog-helpers.mjs';

const ACTOR = 'claude:coord';
const WORD = 'marked-word';
const good = JSON.stringify({ name: WORD, version: '1.0.0', components: {}, integration: { allow: [{ target: 'main', actors: [ACTOR] }] } }, null, 2);
const marked = `\uFEFF${good}`;
const noComma = good.replace(',', '');
// Node quotes the text around this fault, and names no line.
const quoted = `{ "name": ${WORD} }`;

const said = (fn) => { try { fn(); } catch (e) { return e.message; } return assert.fail('the settings were accepted'); };
const count = (text, part) => text.split(part).length - 1;
const saysMark = (text, name) => {
  assert.ok(text.includes(name), text);
  assert.match(text, /byte-order mark.*Windows PowerShell.*UTF-8 without/);
  assert.ok(!text.includes('\uFEFF') && !text.includes(WORD), text);
};
const written = (name, text) => { const dir = tmp(); fs.writeFileSync(path.join(dir, name), text); return dir; };

for (const name of ['hornbook.json', 'harness.json']) {
  test(`loading ${name} names the file and the fault, never the content`, () => {
    for (const load of [loadManifest, readProjectManifest]) {
      saysMark(said(() => load(written(name, marked))), name);
      const comma = said(() => load(written(name, noComma)));
      for (const text of [comma, said(() => load(written(name, quoted)))]) {
        assert.equal(count(text, name), 1, text);
        assert.ok(!text.includes(WORD), text);
      }
      assert.match(comma, /line 3\b/);
    }
  });
}

test('settings that hold only a text are named, not quoted', () => {
  const text = said(() => loadManifest(written('hornbook.json', JSON.stringify(WORD))));
  assert.equal(count(text, 'hornbook.json'), 1, text);
  assert.ok(!text.includes(WORD), text);
});

test('a shared harness that cannot be read is the file named', () => {
  const base = written('harness.json', marked);
  const dir = written('hornbook.json', JSON.stringify({ name: 'shop', version: '1.0.0', extends: base }));
  saysMark(said(() => loadManifest(dir)), path.join(base, 'harness.json'));
});

test('a write to the backlog and a landing are refused with the reason', () => {
  const { project } = fixtures.tasks(1);
  const file = path.join(project, 'hornbook.json');
  const write = () => run(project, ['new', 'Refused task'], { as: ACTOR });
  const land = (text) => {
    fs.writeFileSync(file, text);
    git(project, 'add', 'hornbook.json');
    git(project, 'commit', '-qm', 'settings');
    return permission(project, git(project, 'rev-parse', 'HEAD'), 'main', ACTOR);
  };
  assert.equal(land(good).ok, true);

  const marks = land(marked);
  assert.equal(marks.ok, false);
  saysMark(marks.reason, 'hornbook.json');
  const refused = write();
  assert.equal(refused.status, 1, refused.stdout);
  saysMark(refused.stderr, 'hornbook.json');

  const comma = land(noComma);
  assert.equal(comma.ok, false);
  assert.match(comma.reason, /hornbook\.json .*is not valid JSON/);
  const broken = write();
  assert.equal(broken.status, 1, broken.stdout);
  assert.match(broken.stderr, /hornbook\.json: invalid JSON/);
  for (const text of [comma.reason, broken.stderr]) assert.ok(!text.includes(WORD) && !text.includes('byte-order'), text);
});
