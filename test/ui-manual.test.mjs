// DH-1462: the hb ui manual. Its pages are Markdown shipped in the package under docs/guide/manual/, served at
// /p/<project>/manual[/<page>] by the manual view; `howLink` points a view at its section, and every registered view
// either names an existing manual page or is still listed as pending. Called in-process: a route that answers null is
// the page's 404 (src/ui.mjs answers 404 when no view owns the path).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { howLink } from '../src/ui-components.mjs';
import { renderMarkdown } from '../src/ui-documents.mjs';
import { MANUAL_DIR, MANUAL_VIEW } from '../src/ui-manual.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

// The views without a manual page yet; DH-1463 and DH-1464 remove each as they write its page.
const PENDING = ['overview', 'tasks', 'connections', 'workflows', 'docs', 'metrics', 'decisions', 'improvements', 'setup', 'help'];

const CONCEPTS = ['stage', 'gate', 'groom', 'grill', 'READY', 'claim', 'build', 'review', 'recheck', 'lane', 'landing', 'acceptance', 'fast lane', 'cohort', 'optimisation entry'];

// The manual view's answer for an address, as the page's handler decodes it; null is a 404.
const get = (address) => {
  const parts = new URL(address, 'http://127.0.0.1').pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  return MANUAL_VIEW.route({ project: { key: 'shop', name: 'shop' }, parts, query: new URLSearchParams() });
};
const pages = () => fs.readdirSync(MANUAL_DIR).filter((f) => f.endsWith('.md'));
const read = (file) => fs.readFileSync(path.join(MANUAL_DIR, file), 'utf8');
const ids = (file) => new Set([...renderMarkdown(read(file), { docs: { files: new Map() }, key: '', file }).matchAll(/<h[1-6] id="([^"]*)"/g)].map((m) => m[1]));

test('the manual view serves the index and the glossary, links pages inside the manual and answers 404 otherwise', () => {
  const index = get('/p/shop/manual');
  assert.equal(typeof index, 'string', '/p/shop/manual answers');
  assert.match(index, /<article class="doc"><h1 id="the-hb-ui-manual">/, 'the address shows the index');
  assert.equal(get('/p/shop/manual/index'), index, 'the index has its own page address');
  assert.match(index, /<a href="\/p\/shop\/manual\/glossary(?:#[^"]*)?">/, 'a relative link in index.md resolves to the manual page address');
  assert.ok(!index.includes('/p/shop/docs/'), 'no manual link points into the Documents view');
  const glossary = get('/p/shop/manual/glossary');
  assert.match(glossary ?? '', /<h1 id="glossary">Glossary<\/h1>/, '/p/shop/manual/glossary renders');
  for (const missing of ['/p/shop/manual/no-such-page', '/p/shop/manual/..', '/p/shop/manual/%2e%2e%2fguide', '/p/shop/manual/..%2F..%2Fpackage.json', '/p/shop/manual/glossary.md', '/p/shop/manual/glossary/extra']) {
    assert.equal(get(missing), null, `${missing} answers 404`);
  }
});

test('the glossary defines each named concept, and every relative manual link resolves to a page and heading', () => {
  const text = read('glossary.md');
  const sections = text.split(/^## /m).slice(1).map((s) => { const [head, ...body] = s.split('\n'); return { head: head.trim(), body: body.join('\n') }; });
  for (const concept of CONCEPTS) {
    const found = sections.filter((s) => s.head.toLowerCase() === concept.toLowerCase());
    assert.equal(found.length, 1, `glossary.md has one heading for ${concept}`);
    assert.match(found[0].body, /[A-Za-z][^.]*\./, `${concept} has a sentence of definition`);
  }
  const files = pages();
  let checked = 0;
  for (const file of files) {
    // Code spans are not links; images are never links in the manual.
    for (const [, target] of read(file).replace(/`[^`\n]*`/g, '').matchAll(/(?<!!)\[[^\]]*\]\(\s*<?([^\s)>]+)>?[^)]*\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue;
      const [page, fragment = ''] = target.split('#');
      const to = page || file;
      assert.ok(files.includes(to), `${file} links ${target}, which is no manual page`);
      if (fragment) assert.ok(ids(to).has(fragment), `${file} links ${target}, which is no heading of ${to}`);
      checked += 1;
    }
  }
  assert.ok(checked >= CONCEPTS.length, `the manual links its pages and terms by hand (${checked} links checked)`);
});

test('howLink points at a manual section, and every registered view has a manual page or is pending', () => {
  assert.equal(howLink('shop', 'index', 'what-this-is'), '<a class="how-link" href="/p/shop/manual/index#what-this-is">How this works</a>');
  assert.ok(ids('index.md').has('what-this-is'), 'the helper example names a heading of the index');
  const registered = REGISTERED.map((v) => v.id);
  for (const id of PENDING) assert.ok(registered.includes(id), `PENDING names the registered view ${id}`);
  assert.ok(!PENDING.includes('manual'), 'the manual is never pending');
  for (const view of REGISTERED) {
    if (PENDING.includes(view.id)) {
      assert.equal(view.manual, undefined, `${view.id} declares a manual page: remove it from PENDING`);
      continue;
    }
    assert.equal(typeof view.manual, 'string', `${view.id} declares its manual page or is listed in PENDING`);
    assert.ok(pages().includes(`${view.manual}.md`), `${view.id}'s manual page ${view.manual} exists under docs/guide/manual/`);
  }
});
