// DH-1783: the guide's "## Topics" list is built from the topic pages at every source release build, so two tasks that add
// a page no longer edit the same list.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { readGuideSources } from '../src/guide.mjs';
import { guideIndex, pageSummary } from '../src/guide-index.mjs';
import { prepareSource } from '../src/source-release.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const put = (dir, file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };

// A stale section: a prose link to b.md above the entries, a.md's old entry, a page that is gone, b.md, then another section.
const BEFORE = '# Guide\n\nApplies to builder 1.0.0.\n\n## Topics\n\nRead [b first](guide/b.md#only), then the list.\n';
const AFTER = '## After\n\nKept [as it is](guide/a.md).\n';
const STALE = `${BEFORE}\n- [\`guide/a.md\`](guide/a.md): old summary.\n  - [Old](guide/a.md#old)\n- [\`guide/gone.md\`](guide/gone.md): removed.\n- [\`guide/b.md\`](guide/b.md)\n\n${AFTER}`;
const TOPICS = {
  // A summary with page-relative links, a fenced heading and a repeated title.
  'a.md': '# Guide: A\n\nA opens [here](#part-two), with [b](b.md#only), [up](../workflows.md#y) and [web](https://e.com/a.md).\nSecond line.\n\n## Part\n\n```\n## Fenced\n```\n\n### Part\n\n## Part two\n',
  'aa.md': '# Guide: AA\n\nAA is not linked yet.\n',
  'b.md': '# Guide: B\n\n### Only\n', // nested below its shallowest heading, not by absolute level
};
const ENTRIES = [
  '- [`guide/a.md`](guide/a.md): A opens [here](guide/a.md#part-two), with [b](guide/b.md#only), [up](workflows.md#y) and [web](https://e.com/a.md). Second line.',
  '  - [Part](guide/a.md#part)',
  '    - [Part](guide/a.md#part-1)',
  '  - [Part two](guide/a.md#part-two)',
  '- [`guide/b.md`](guide/b.md)',
  '  - [Only](guide/b.md#only)',
  '- [`guide/aa.md`](guide/aa.md): AA is not linked yet.',
].join('\n');

function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'guide-index-'));
  put(dir, 'hornbook.json', `${JSON.stringify({ name: 'fixture', version: '1.0.0' })}\n`);
  put(dir, 'package.json', `${JSON.stringify({ version: '1.0.0' })}\n`);
  put(dir, 'docs/guide.md', STALE);
  for (const [name, text] of Object.entries(TOPICS)) put(dir, `docs/guide/${name}`, text);
  return dir;
}

test('prepareSource rebuilds the Topics section', () => {
  const dir = project();
  prepareSource(dir, '1.0.1');
  const out = fs.readFileSync(path.join(dir, 'docs/guide.md'), 'utf8');
  const intro = out.split('\n')[6];
  assert.match(intro, /generated from the pages when a release is built/);
  assert.equal(out, `${BEFORE.replace('1.0.0', '1.0.1').replace(/Read .*\n$/, '')}${intro}\n\n${ENTRIES}\n\n${AFTER}`);
});

test('regenerating its own output changes nothing', () => {
  const dir = project();
  prepareSource(dir, '1.0.0');
  const once = fs.readFileSync(path.join(dir, 'docs/guide.md'), 'utf8');
  assert.notEqual(once, STALE);
  assert.equal(guideIndex(once, TOPICS), once);
  const write = fs.writeFileSync;
  try {
    fs.writeFileSync = (file, ...rest) => {
      if (String(file) === path.join(dir, 'docs/guide.md')) throw new Error('guide is read-only');
      return write(file, ...rest);
    };
    prepareSource(dir, '1.0.0');
  } finally { fs.writeFileSync = write; }
  // The section last in the file keeps one closing newline.
  const last = `${BEFORE}\n- [\`guide/b.md\`](guide/b.md)\n`;
  const end = guideIndex(last, TOPICS);
  assert.ok(end.endsWith('- [`guide/aa.md`](guide/aa.md): AA is not linked yet.\n'));
  assert.equal(guideIndex(end, TOPICS), end);
});

test('a guide with no Topics heading comes back unchanged', () => {
  const guide = '# Guide\n\n```\n## Topics\n```\n\n### Topics\n\n- [`guide/a.md`](guide/a.md)\n';
  assert.equal(guideIndex(guide, TOPICS), guide);
});

test('every topic page opens with a summary of at most 300 characters', () => {
  const { topics } = readGuideSources(ROOT);
  const bad = Object.entries(topics).map(([name, text]) => [name, pageSummary(text).length]).filter(([, n]) => !n || n > 300);
  assert.deepEqual(bad, []);
});
