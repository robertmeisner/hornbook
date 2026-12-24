// DH-1454: the coordinator playbook says what an integrate refusal naming a red integration target means and how to recover.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const playbook = fs.readFileSync(path.join(ROOT, 'components/delivery/skills/hb-delivery/coordinator-playbook.md'), 'utf8').replace(/\r\n/g, '\n');
// The text of one `## ` section, up to the next one.
const section = (text, heading) => {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `${heading} is present`);
  const end = text.indexOf('\n## ', start + heading.length + 2);
  return text.slice(start, end < 0 ? undefined : end);
};
const row = () => {
  const found = section(playbook, '## Recovery refusal checklist').split('\n').filter((line) => line.startsWith('|') && line.includes('also fails alone on'));
  assert.equal(found.length, 1, 'one checklist row names the "also fails alone on" refusal');
  return found[0];
};

test('AC 1: the checklist row says a refusal naming the target means the target needs the fix, and how to launch again', () => {
  const text = row();
  for (const phrase of ['check-failed', 'integration target', 'target needs the fix', 'hb run hornbook-integrate --task', '--close']) assert.ok(text.includes(phrase), phrase);
});

// DH-1521: by hand the old run is closed before a new launch. DH-2875: once the repair has landed, hb deliver ends the old
// landing and starts afresh in one call, so the row names it first.
test('DH-1521: the row sends the reader to hb deliver once the repair has landed and closes the old run by hand with --close', () => {
  const text = row();
  assert.match(text, /[Oo]nce the repair has landed, run `hb deliver <id> --as <coordinator>`/);
  const commands = text.match(/`hb run --check[^`]*`/g) ?? [];
  assert.ok(commands.length > 0, 'the row names how to close the old run');
  for (const command of commands) assert.ok(command.includes('--close'), `${command} closes the old run`);
  assert.doesNotMatch(text, /reruns the whole suite/, 'a check of the old run no longer spends the suite on the old candidate');
});

test('AC 2: the checklist row is project-neutral', () => {
  const text = row();
  assert.doesNotMatch(text, /DH-[0-9]/, 'no task id');
  assert.doesNotMatch(text, /#[0-9]+|issue [0-9]+/i, 'no issue number');
  assert.doesNotMatch(text, /\b[0-9]{1,2}:[0-9]{2}\b/, 'no clock time');
  assert.doesNotMatch(text, /\.test\.|test\//, 'no test name');
});
