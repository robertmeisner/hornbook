// DH-2381: hb ui's bottom sidebar links end with "Star on GitHub", a star icon and the outside-link arrow, opening the
// package's repository address in a new tab; folded, it is its icon and keeps its name for hover and screen readers.
// The page is rendered in-process and the folded case drawn from a file in a headless Chromium; no server or network.
// Without a browser the drawn case is skipped with the lookup's reason.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before, describe } from 'node:test';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { shell, starLink } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

const { repository } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const project = { key: 'shop', name: 'shop', needsYou: [] };
const render = () => shell([project], project, 'tasks', '<h1>Tasks</h1>', { views: REGISTERED, pagePort: 4000, running: 0 });
const footOf = (html) => /<footer class="side-foot">([\s\S]*?)<\/footer>/.exec(html)[1];

test('the bottom links end with Star on GitHub, a star icon and the arrow, opening the repository in a new tab', () => {
  assert.equal(repository, 'https://github.com/robertmeisner/hornbook', 'the package names Hornbook\'s GitHub address');
  const foot = footOf(render());
  const links = [...foot.matchAll(/<a [^>]*>[\s\S]*?<\/a>/g)].map((m) => m[0]);
  const at = links.findIndex((a) => a.includes('Star on GitHub'));
  assert.ok(at > 0 && links[at - 1].includes('Backlog.md'), `the link follows Backlog.md: ${links.join('\n')}`);
  const link = links[at];
  for (const attr of [`href="${repository}"`, 'target="_blank"', 'rel="noopener noreferrer"', 'class="console-link"']) assert.ok(link.includes(attr), `the link has ${attr}: ${link}`);
  assert.match(link, /<svg class="icon glyph-star"[^>]*aria-hidden="true"/, 'it carries a star icon');
  assert.match(link, /<span class="ext" aria-hidden="true">↗<\/span>/, 'it carries the outside-link arrow');
});

test('a copy of hb with no package.json beside src loads the shell and leaves the link out', async () => {
  // The lane's program-files install copies bin and src only; loading the shell there must not crash.
  const copy = fs.mkdtempSync(path.join(TEST_TMP, 'hb-github-link-'));
  try {
    for (const dir of ['src', 'components/backlog']) fs.cpSync(new URL(`../${dir}`, import.meta.url), path.join(copy, dir), { recursive: true });
    const bare = await import(pathToFileURL(path.join(copy, 'src/ui-shell.mjs')).href);
    const html = bare.shell([project], project, 'tasks', '<h1>Tasks</h1>', { views: REGISTERED, pagePort: 4000, running: 0 });
    assert.ok(footOf(html).includes('Backlog.md') && !html.includes('Star on GitHub'), 'the shell renders without the link');
  } finally { removeFolder(copy); }
});

test('with no https repository address the link is left out', () => {
  for (const none of [undefined, '', { url: 'git+https://github.com/x/y.git' }, 'javascript:alert(1)']) assert.equal(starLink(none), '', `no link for ${JSON.stringify(none)}`);
});

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
let browser = null;

describe('the GitHub link in the folded menu, drawn', { skip: lookup.reason ?? false }, () => {
  let url;
  before(async () => {
    if (lookup.binary) browser = await openBrowser(lookup.binary);
    const page = path.join(TEST_TMP, 'github-link.html');
    fs.writeFileSync(page, render());
    url = pathToFileURL(page).href;
  });
  after(async () => { await browser?.close(); });

  test('folded at 1440 px it shows only its star icon, titled and named Star on GitHub', async () => {
    if (lookup.error) throw lookup.error;
    const features = [{ name: 'prefers-reduced-motion', value: 'reduce' }];
    const seen = await withPage(browser, url, { width: 1440, features, preload: `try{localStorage.setItem('hb-menu','folded')}catch(e){}` }, async ({ sessionId, evaluate }) => {
      const drawn = await evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
        const a = [...document.querySelectorAll('.sidebar .console-link')].find((l) => l.href.startsWith(${JSON.stringify(repository)}));
        const svg = a.querySelector('svg').getBoundingClientRect(), box = a.getBoundingClientRect();
        r({ folded: document.documentElement.getAttribute('data-menu'), title: a.title, icon: svg.width >= 12 && a.querySelector('svg').checkVisibility(), width: Math.round(box.width) });
      })))`);
      const { nodes } = await browser.send('Accessibility.getFullAXTree', {}, sessionId);
      return { drawn, names: nodes.filter((n) => n.role?.value === 'link' && !n.ignored).map((n) => n.name?.value ?? '') };
    });
    assert.equal(seen.drawn.folded, 'folded');
    assert.ok(seen.drawn.icon, 'the star icon shows');
    assert.ok(seen.drawn.width <= 56, `the link is an icon in the narrow strip: ${seen.drawn.width}`);
    assert.ok(seen.drawn.title.startsWith('Star on GitHub'), `its hover title names it: ${seen.drawn.title}`);
    assert.ok(seen.names.includes('Star on GitHub'), `a screen reader names it Star on GitHub: ${seen.names.join(', ')}`);
  });
});
