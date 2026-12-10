// DH-1557: the three-layer example in the guide's "Where each setting comes from" section is what loadManifest returns.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadManifest } from '../src/manifest.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const guide = fs.readFileSync(path.join(root, 'docs/guide/customising.md'), 'utf8').replace(/\r\n/g, '\n');

// The first ```json block after the paragraph that starts with `marker`, inside the section only.
function block(section, marker) {
  const at = section.search(new RegExp(`^${marker}`, 'm'));
  assert.ok(at >= 0, `the section names ${marker}`);
  const json = /```json\n([\s\S]*?)\n```/.exec(section.slice(at));
  assert.ok(json, `a JSON block follows ${marker}`);
  return JSON.parse(json[1]);
}

test('the guide example layers load with loadManifest into its result block', () => {
  const start = guide.indexOf('\n### Where each setting comes from\n');
  assert.ok(start >= 0, 'the guide has the section');
  const section = guide.slice(start + 1, guide.indexOf('\n### ', start + 1));
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'layers-'));
  for (const layer of ['base', 'domain', 'project']) {
    fs.mkdirSync(path.join(dir, layer));
    fs.writeFileSync(path.join(dir, layer, 'hornbook.json'), JSON.stringify(block(section, `\`${layer}/hornbook.json\``)));
  }
  const expected = block(section, 'The merged result');
  const merged = loadManifest(path.join(dir, 'project'));
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(merged[key], value, `merged ${key}`);
});
