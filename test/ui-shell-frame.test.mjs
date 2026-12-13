// DH-1844: hb ui's frame gets quieter: a calm sidebar footer, one header row on a phone with a menu that opens over the
// page, one breadcrumb per page and a tab title that names the page. The shell is rendered in-process; no server.
import assert from 'node:assert/strict';
import test from 'node:test';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

const project = { key: 'shop', name: 'shop', menu: [], needsYou: [] };
const render = (view, content = '', extra = {}) => shell([project], project, view, content, { views: REGISTERED, pagePort: 4000, running: 0, ...extra });
const styleOf = (html) => html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));
const barOf = (html) => /<header class="topbar">([\s\S]*?)<\/header>/.exec(html)?.[1] ?? '';
const titleOf = (html) => /<title>([\s\S]*?)<\/title>/.exec(html)?.[1];
const textOf = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

// The bodies of every `@media (max-width:760px){...}` block, joined; braces are balanced, so nested rules stay inside.
function narrow(css) {
  const out = [];
  for (let at = css.indexOf('@media (max-width:760px){'); at >= 0; at = css.indexOf('@media (max-width:760px){', at + 1)) {
    let depth = 0;
    const start = css.indexOf('{', at);
    for (let i = start; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}' && (depth -= 1) === 0) { out.push(css.slice(start + 1, i)); break; }
    }
  }
  return out.join('\n');
}
const rules = (block) => [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => [sel.split(',').map((s) => s.trim()), body]);

test('the sidebar footer is quiet: its last row holds the address and a text Turn off button, and no hint line shows', () => {
  const html = render('tasks', '', { stop: { token: 'tok', command: 'hb ui' } });
  const foot = /<footer class="side-foot">([\s\S]*?)<\/footer>/.exec(html)?.[1] ?? '';
  assert.ok(foot, 'the page has a sidebar footer');
  assert.ok(!/class="[^"]*\blink-hint\b/.test(foot), 'no visible hint line remains under the console and board links');
  const at = foot.lastIndexOf('<div class="foot-row">');
  assert.ok(at >= 0, 'the footer has a row');
  const row = /^<div class="foot-row">([\s\S]*?)<\/div>/.exec(foot.slice(at));
  assert.match(row[1], /<span class="address">127\.0\.0\.1:4000<\/span>/, 'the last row holds the page address');
  const button = /<button [^>]*id="stop-button"[^>]*>Turn off<\/button>/.exec(row[1])?.[0] ?? '';
  assert.ok(button, 'the last row holds the Turn off button');
  assert.match(button, /class="stop-button"/, button);
  assert.ok(!/class="[^"]*\bcontrol\b/.test(button), `Turn off is not a filled control: ${button}`);
  const rest = foot.slice(at + row[0].length).replace(/<span id="stop-status"[^>]*><\/span>/, '').replace(/<script id="stop-page">[\s\S]*?<\/script>/, '').trim();
  assert.equal(rest, '', 'nothing shows after the last row but the empty status line and the button script');
  // The hint stays the link's words, visually hidden, and its hover title; the link shows a ↗ mark.
  const hint = 'Starts it if needed, opens a new tab';
  for (const href of ['/p/shop/open/console', '/p/shop/open/board']) {
    const link = new RegExp(`<a [^>]*href="${href}"[^>]*>([\\s\\S]*?)</a>`).exec(foot);
    assert.ok(link && link[0].includes(`title="${hint}"`), `${href} has the hint as its hover title`);
    assert.ok(!link[0].includes('aria-label'), `${href} needs no aria-label`);
    assert.ok(link[1].includes('↗') && textOf(link[1]).endsWith(hint), `${href} shows ↗ and keeps the hint in its text: ${textOf(link[1])}`);
  }
});

test('on a phone the menu opens over the page and its button reads Close, then Menu, keeping its icon', () => {
  const html = render('tasks');
  const menu = /<div class="side-body" id="side-body">([\s\S]*?)<\/footer>/.exec(html)[1];
  assert.match(menu, /href="\/p\/shop\/open\/board"[^>]*>.*glyph-board.* Backlog\.md <span class="ext" aria-hidden="true">↗<\/span>/);
  const fixed = rules(narrow(styleOf(html))).filter(([sels, decl]) => sels.some((s) => /(?:^|\s)\.side-body$/.test(s)) && /(?:^|;)position:fixed(?:;|$)/.test(decl));
  assert.ok(fixed.length, 'below 760px the menu content is position:fixed, so it opens over the page');
  const tag = /<button class="menu-button"[^>]*>([\s\S]*?)<\/button>/.exec(html);
  assert.ok(tag, 'the page has a menu button');
  assert.match(tag[1], /^<svg class="icon glyph-menu"[\s\S]*<\/svg> <span class="menu-label">Menu<\/span>$/, 'the button shows its icon and the word Menu');
  const handler = /onclick="([^"]*)"/.exec(tag[0])[1];
  const classes = new Set();
  const label = { textContent: 'Menu' };
  const attrs = new Map();
  const written = [];
  const button = {
    parentNode: { classList: { toggle: (c) => (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)) } },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    querySelector: (sel) => (sel === '.menu-label' ? label : null),
    set textContent(v) { written.push(v); },
    set innerHTML(v) { written.push(v); },
  };
  const click = new Function(handler);
  click.call(button);
  assert.deepEqual([label.textContent, attrs.get('aria-expanded'), classes.has('open')], ['Close', 'true', true], 'the first press opens the menu and the word reads Close');
  click.call(button);
  assert.deepEqual([label.textContent, attrs.get('aria-expanded'), classes.has('open')], ['Menu', 'false', false], 'the second press closes it and the word reads Menu');
  assert.deepEqual(written, [], 'the handler leaves the icon in place');
});

test('a record page keeps its crumb line as its one breadcrumb and its tab names the record; a view page names the project', () => {
  const record = render('workflows', '<p class="crumb"><a href="/p/shop/workflows">Workflows</a> / my-flow</p><h1>my-flow</h1>');
  assert.ok(!barOf(record).includes('breadcrumb'), 'the top bar holds no breadcrumb on a record page');
  assert.equal(record.split('class="crumb"').length, 2, 'the crumb line stays, the only one');
  assert.equal(titleOf(record), 'my-flow · Workflows · shop — Hornbook');
  // A Documents crumb ends in a How this works link, which is not the record.
  const doc = render('docs', '<p class="crumb"><a href="/p/shop/docs">Documents</a> / docs/guide.md<a class="how-link" href="/p/shop/manual/documents#a-document" aria-label="How this works" title="How this works">?</a></p>');
  assert.equal(titleOf(doc), 'docs/guide.md · Documents · shop — Hornbook');
  const view = render('workflows', '<h1>Workflows</h1>');
  const trail = /<p class="breadcrumb">([\s\S]*?)<\/p>/.exec(barOf(view))?.[1] ?? '';
  assert.equal(textOf(trail), 'shop', 'a view page trail names only the project');
  assert.match(trail, /^<a href="\/p\/shop\/overview">shop<\/a>$/, 'and its project link opens the Overview');
  assert.equal(titleOf(view), 'Workflows · shop — Hornbook');
  const every = render('overview', '', { all: true });
  assert.equal(textOf(/<p class="breadcrumb">([\s\S]*?)<\/p>/.exec(barOf(every))?.[1] ?? ''), 'All projects');
  assert.equal(titleOf(every), 'Overview · All projects — Hornbook');
});

// DH-1999: in a low window the whole menu fits: windows at most 760 px high and wider than 760 px get tighter entries,
// and the sticky footer has an opaque ground of the glass tint without a blur, so no entry shows through it.
test('a low window tightens the menu, and nothing shows through the sticky menu footer', () => {
  const css = styleOf(render('tasks'));
  const head = '@media (max-height:760px) and (min-width:761px){';
  const at = css.indexOf(head);
  assert.ok(at >= 0, `the style has a rule for low, wide windows: ${head}`);
  const low = rules(css.slice(at + head.length, css.indexOf('}}', at) + 1));
  const decl = (sel, prop) => low.filter(([sels]) => sels.includes(sel)).map(([, body]) => new RegExp(`(?:^|;)${prop}:([^;]*)`).exec(body)?.[1]).filter(Boolean).at(-1);
  const px = (v) => parseFloat(v);
  assert.ok(px(decl('.section-link', 'padding-block')) < 7, `the menu entries are tighter than their 7px: ${decl('.section-link', 'padding-block')}`);
  assert.ok(px(decl('.foot-link', 'padding-block')) < 6 && px(decl('.console-link', 'padding-block')) < 6, 'the footer links are tighter than their 6px');
  assert.ok(px(decl('.sidebar', 'gap')) < 18, `the menu's gaps are tighter than 18px: ${decl('.sidebar', 'gap')}`);
  const foot = /\n\.side-foot\{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(foot, /(?:^|;)background:linear-gradient\(var\(--glass\),var\(--glass\)\),var\(--bg\)(?:;|$)/, 'the footer lays its glass tint on the opaque ground');
  assert.ok(!/backdrop-filter:(?!none)/.test(foot) && !/\.side-foot\{[^}]*backdrop-filter:blur/.test(css), `the footer has no blur: ${foot}`);
});
