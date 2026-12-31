// DH-1557: the three-layer example in the guide's "Where each setting comes from" section is what loadManifest returns.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { setComponent } from '../src/edit.mjs';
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

// DH-3173: hb init writes a switch for egm, and a project can move to a harness that has no such component.
test('a switch for a component that no harness has is refused with its name and the way out, and the settings load after it', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'left-over-'));
  const layer = (name, manifest) => { fs.mkdirSync(path.join(dir, name)); fs.writeFileSync(path.join(dir, name, 'hornbook.json'), JSON.stringify(manifest)); };
  layer('base', { name: 'base', version: '1.0.0', components: { rules: { kind: 'policy', source: { type: 'local', path: './rules' } } } });
  layer('project', { name: 'fx', version: '1.0.0', extends: '../base', components: { egm: { enabled: false } } });
  const project = path.join(dir, 'project');
  assert.throws(() => loadManifest(project), (e) => /\begm\b/.test(e.message) && e.message.includes('hb component remove egm') && !e.message.includes('undefined'));
  setComponent(project, 'egm', null);
  assert.deepEqual(Object.keys(loadManifest(project).components), ['rules']);
});
