// DH-2874: the guide's link check for a project of texts is a script to copy, so it is run here as a reader copies it:
// taken out of docs/guide/checks.md and started in a sample project.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const PAGE = path.resolve(import.meta.dirname, '../docs/guide/checks.md');

test('the link check of the guide names only the broken link', () => {
  const page = fs.readFileSync(PAGE, 'utf8').replace(/\r\n/g, '\n'); // a CRLF checkout
  const script = /```js\n(\/\/ check-links\.mjs[^]*?)```/.exec(page)?.[1];
  assert.ok(script, 'docs/guide/checks.md holds the link check to copy');
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'link-check-'));
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  write('scripts/check-links.mjs', script);
  for (const f of ['my file.md', 'plan_(old).md', 'other.md', 'pictures/map.png']) write(`texts/${f}`, 'text\n');
  // An untracked and a deleted page are no reason to fail: only what Git holds is read.
  write('draft.md', '[later](not-written.md)\n');
  write('gone.md', 'text\n');
  const text = (last) => ['# Start', '',
    'A space: [one](my%20file.md) and [two](<my file.md>).',
    'Brackets: [old plan](plan_(old).md).',
    'A place: [here](other.md#part), [below](#start). A title: [other](other.md "The other").',
    'A picture: ![map](pictures/map.png). The web: [site](https://example.com/none.md).',
    '', '```md', '[an example](no-such-example.md)', '```', '',
    'Inline code: `[x](no-such-code.md)`.',
    `The last: [last](${last}).`, ''].join('\r\n');
  write('texts/start.md', text('missing.md'));
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: dir, windowsHide: true }).status, 0, args.join(' '));
  git('init', '-q');
  git('add', '--', 'scripts', 'texts', 'gone.md');
  fs.rmSync(path.join(dir, 'gone.md'));
  const check = () => spawnSync(process.execPath, ['scripts/check-links.mjs'], { cwd: dir, encoding: 'utf8', windowsHide: true });
  const broken = check();
  assert.equal(broken.status, 1, broken.stderr);
  assert.deepEqual(`${broken.stdout}${broken.stderr}`.split(/\r?\n/).filter(Boolean), ['texts/start.md:13: missing.md']);
  write('texts/start.md', text('other.md'));
  const repaired = check();
  assert.equal(repaired.status, 0, `${repaired.stdout}${repaired.stderr}`);
});
