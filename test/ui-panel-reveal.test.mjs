// DH-1938: every view's panels, and the sections of a task's detail pane, rise as they scroll into view, readable from their first line (DH-2877),
// through one shared rule in the shell's guarded scroll block, gated to Light and Dark, with Metrics' range. The Step
// graph's panel is left out so its window-pinned step card stays pinned, and the panel selector counts one class so a
// view's own later panel effect still wins. Styles and the pane are read in-process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { shell } from '../src/ui-shell.mjs';
import { tasksHref, tasksView } from '../src/ui-tasks.mjs';
import { findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { rules } from './ui-palette.mjs';

const GREEN_GATE = ':where(:root:not([data-theme=green])) ';
const PANEL = `${GREEN_GATE}.panel:where(:not(.graph-section))`;
const PANE_SECTION = `${GREEN_GATE}.task-pane .detail>section`;
const RANGE = 'animation-range:entry 0% entry min(200px,100%)';

const project = { key: 'shop', name: 'shop', ledger: 'abc123def4567890', needsYou: [], agentQueue: [] };
const page = shell([project], project, 'tasks', '', { views: [], pagePort: 1, running: 0 });
const style = page.slice(page.indexOf('<style>') + 7, page.indexOf('</style>'));

// The rules inside the shell's reduced-motion and scroll-timeline guard, found as test/ui-design-tokens.test.mjs does.
function guardedRules() {
  const guard = '@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){';
  const at = style.indexOf(guard);
  assert.ok(at > 0, 'the shell has its guarded scroll block');
  return rules(style.slice(at + guard.length, style.indexOf('}}', style.indexOf('hb-reveal linear both', at)) + 1));
}
const revealRule = () => guardedRules().find(([selectors]) => selectors.includes(PANEL));

// A selector with every :where(...) group removed: what counts in its specificity.
function counted(selector) {
  let out = '';
  for (let i = 0; i < selector.length; i += 1) {
    if (!selector.startsWith(':where(', i)) { out += selector[i]; continue; }
    let depth = 0;
    for (i += 6; i < selector.length; i += 1) {
      if (selector[i] === '(') depth += 1;
      if (selector[i] === ')' && --depth === 0) break;
    }
  }
  return out.trim();
}

test('in Light and Dark every panel and a task pane section rise in with Metrics\' range', () => {
  const found = revealRule();
  assert.ok(found, `a guarded rule selects ${PANEL}`);
  const [selectors, body] = found;
  assert.ok(selectors.includes(PANE_SECTION), `the rule also selects ${PANE_SECTION}`);
  for (const s of selectors) assert.ok(s.startsWith(GREEN_GATE), `the rule skips Green: ${s}`);
  assert.match(body, /animation:hb-reveal linear both/, 'the rule runs hb-reveal');
  assert.match(body, /animation-timeline:view\(\)/, 'the rule follows the element entering the view');
  assert.ok(body.includes(RANGE), `the rule finishes 200 px in or once fully in: ${body}`);
});

test('a task pane\'s Description and History sections are direct children of div.detail in article.task-pane', () => {
  const show = {
    id: 'DH-5', owner: 'claude:owner', meta: { title: 'Pane title', priority: 'high', dependencies: [] },
    sections: { description: 'Short description.', acceptance: [], questions: '', notes: '' },
    derived: { stage: 'IMPLEMENTING', condition: null, advice: [], open: {} },
  };
  const read = (args) => (args[0] === 'list' ? { tasks: [] } : args[0] === 'show' ? show : args[0] === 'findings' ? { advice: [] } : { history: [] });
  const href = (over) => tasksHref('shop', { task: 'DH-5', layout: 'list', ...over });
  const html = tasksView(project, { read, selected: 'DH-5', ctx: { now: 0 }, href });
  // Walk the tags, keeping the open elements, and note the parents of each section by its heading.
  const VOID = new Set(['br', 'img', 'input', 'meta', 'link', 'hr', 'wbr', 'source', 'col', 'area']);
  const stack = [];
  const parents = new Map();
  for (const m of html.matchAll(/<(\/?)([a-z][a-z0-9]*)\b([^>]*)>(?:<h2>([^<]*)<\/h2>)?/g)) {
    const [, close, tag, attrs, heading] = m;
    if (close) { const i = stack.findLastIndex((e) => e.tag === tag); if (i >= 0) stack.length = i; continue; }
    if (tag === 'section' && heading) parents.set(heading, stack.map((e) => e.tag + (/class="([^"]*)"/.exec(e.attrs)?.[1].split(' ').map((c) => `.${c}`).join('') ?? '')));
    if (!VOID.has(tag) && !attrs.endsWith('/')) stack.push({ tag, attrs });
  }
  for (const heading of ['Description', 'History']) {
    const chain = parents.get(heading);
    assert.ok(chain, `the pane has a ${heading} section`);
    assert.equal(chain.at(-1), 'div.detail', `the ${heading} section is a direct child of div.detail`);
    assert.ok(chain.some((e) => /^article\..*\btask-pane\b/.test(e) || e === 'article.task-pane'), `the ${heading} section sits in article.task-pane: ${chain.join(' > ')}`);
  }
});

test('no view keeps its own copy of the panel reveal', () => {
  for (const [name, view] of [['Metrics', METRICS_VIEW], ['Overview', OVERVIEW_VIEW]]) {
    for (const [selectors, body] of rules(view.style)) {
      if (!/animation:hb-reveal\b/.test(body)) continue;
      for (const s of selectors) {
        assert.ok(!/\.(?:panel|ov-projects|ov-running|ov-quality)\b/.test(s), `${name} runs its own panel reveal on ${s}`);
      }
    }
  }
});

test('the shared panel selector leaves out the Step graph and counts one class, so views\' own panel effects win', () => {
  const found = revealRule();
  assert.ok(found, `a guarded rule selects ${PANEL}`);
  const panel = found[0].find((s) => s === PANEL);
  assert.match(panel, /:where\(:not\(\.graph-section\)\)/, 'the Step graph panel is left out');
  assert.equal(counted(panel), '.panel', 'the selector counts one class in specificity');
});

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }

test('a panel with 32 px in the window is fully readable, and with reduced motion it stands still', { skip: lookup.reason ?? false }, async (t) => {
  if (lookup.error) throw lookup.error;
  const browser = await openBrowser(lookup.binary);
  t.after(() => browser.close());
  const file = path.join(TEST_TMP, 'reveal.html');
  fs.writeFileSync(file, shell([project], project, 'tasks', '<div id="space" style="height:2000px"></div><section class="panel" style="height:400px"><h2>Late panel</h2></section><div style="height:2000px"></div>', { views: [], pagePort: 1, running: 0 }));
  const seen = async (width, scheme, motion) => inPage(browser, pathToFileURL(file).href, { width, scheme, motion }, async () => {
    const panel = document.querySelector('.panel');
    // offsetTop leaves out the panel's own transform.
    let top = 0;
    for (let e = panel; e; e = e.offsetParent) top += e.offsetTop;
    scrollTo(0, top + 32 - innerHeight);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const s = getComputedStyle(panel);
    return { opacity: s.opacity, filter: s.filter, moved: s.transform !== 'none', shown: panel.getBoundingClientRect().top < innerHeight };
  });
  for (const width of [1440, 390]) for (const scheme of ['light', 'dark']) {
    assert.deepEqual(await seen(width, scheme, 'no-preference'), { opacity: '1', filter: 'none', moved: true, shown: true }, `${width} ${scheme}`);
  }
  assert.deepEqual(await seen(390, 'light', 'reduce'), { opacity: '1', filter: 'none', moved: false, shown: true }, 'nothing moves');
});
