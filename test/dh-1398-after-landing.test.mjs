// DH-1406: the implement prompt tells the builder to report a task line starting with after-landing: as a verify: item,
// never coordinator: or run:, so a post-merge walk the author marked does not pause the build.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const YAML = fs.readFileSync(path.join(root, 'components/workflows/hornbook-task/hornbook-task.yaml'), 'utf8').replace(/\r\n/g, '\n');

// The text of a node, from its `- id:` line to the next node.
function node(src, id) {
  const lines = src.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^ *- id: ${id}( |$)`).test(l));
  assert.ok(start >= 0, `node ${id} is in hornbook-task.yaml`);
  let end = start + 1;
  while (end < lines.length && !/^ {2,8}- id: /.test(lines[end])) end++;
  return lines.slice(start, end).join('\n');
}

test('the implement prompt reports an after-landing: line as verify:, never coordinator:', () => {
  const sentence = node(YAML, 'implement').split(/(?<=\.)\s+/).find((s) => s.includes('after-landing:'));
  assert.ok(sentence, 'the implement prompt names the after-landing: marker');
  assert.match(sentence, /"verify:"/);
  assert.match(sentence, /never "coordinator:"/);
});
