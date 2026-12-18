// DH-1371: hb ui on a phone. Below the 760 px breakpoint the sidebar folds behind a menu button, the Tasks board shows
// one stage at a time, no text is under 12 px and the main links and toggles are at least 32 px tall. The page and the board
// are rendered in-process; the style rules are read from the served <style> block.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BOARD_STYLE, boardView } from '../src/ui-board.mjs';
import { shell } from '../src/ui-shell.mjs';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

const project = { key: 'shop', name: 'Shop', ledger: 'abc123', menu: [{ url: 'http://127.0.0.1:6591/', title: 'Docs' }], needsYou: [], agentQueue: [] };
const page = (content = '') => shell([project], project, 'tasks', content, { views: REGISTERED, pagePort: 4000, running: 0 });
// The served style without its comments, so a comment above a rule is never read as part of its selector.
const styleOf = (html) => html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>')).replace(/\/\*[^]*?\*\//g, '');

// The bodies of every `@media (max-width:760px){...}` block; braces are balanced, so nested rules stay inside.
function narrowBlocks(css) {
  const out = [];
  for (let at = css.indexOf('@media (max-width:760px){'); at >= 0; at = css.indexOf('@media (max-width:760px){', at + 1)) {
    let depth = 0;
    const start = css.indexOf('{', at);
    for (let i = start; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}' && (depth -= 1) === 0) { out.push(css.slice(start + 1, i)); break; }
    }
  }
  return out;
}
const narrow = (css) => narrowBlocks(css).join('\n');
// The style with every 760 px block removed: what a wide window reads.
const wideOf = (css) => narrowBlocks(css).reduce((c, b) => c.replace(`@media (max-width:760px){${b}}`, ''), css);
// Each `selectors{declarations}` rule of a flat block, as [selector list, declarations].
const rules = (block) => [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => [sel.split(',').map((s) => s.trim()), body]);
// Every `@media <query>{...}` block of a style as { query, body, whole }.
function mediaBlocks(css) {
  const out = [];
  for (const m of css.matchAll(/@media ([^{]+)\{/g)) {
    let depth = 0;
    const start = m.index + m[0].length - 1;
    for (let i = start; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}' && (depth -= 1) === 0) { out.push({ query: m[1].trim(), body: css.slice(start + 1, i), whole: css.slice(m.index, i + 1) }); break; }
    }
  }
  return out;
}
// The values of one property in the rules naming a selector.
const values = (block, sel, prop) => rules(block).filter(([sels]) => sels.includes(sel)).map(([, decl]) => new RegExp(`(?:^|;)${prop}:([^;]+)`).exec(decl)?.[1]).filter(Boolean);

test('narrow shell: a menu button before the navigation opens the sidebar content, which a narrow window hides', () => {
  const html = page();
  const button = /<button class="menu-button" type="button" aria-expanded="false" aria-controls="side-body"[^>]*>/.exec(html);
  assert.ok(button, 'the page has a menu button');
  assert.match(button[0], /onclick="[^"]*classList\.toggle\('open'\)/, 'pressing it toggles the open sidebar');
  const body = html.indexOf('<div class="side-body" id="side-body">');
  assert.ok(button.index < body && body < html.indexOf('<nav class="sections"'), 'the button comes before the navigation, which it controls');
  for (const part of ['<div class="menu">', '<footer class="side-foot">']) assert.ok(html.indexOf(part) > body, `${part} is in the folded content`);
  const css = styleOf(html);
  const ground = 'background:linear-gradient(var(--glass),var(--glass)),var(--bg)';
  assert.ok(/\.side-foot\{([^}]*)\}/.exec(css)[1].includes(ground));
  assert.ok(/\.side-body\{([^}]*)\}/.exec(narrow(css))[1].includes(ground), 'the phone menu matches its opaque footer');
  const small = narrow(css);
  assert.match(small, /(?:^|[}\n])\.side-body\{display:none[;}]/, 'a narrow window hides the sidebar content');
  assert.match(small, /\.sidebar\.open \.side-body\{display:flex[;}]/, 'and shows it once the menu is opened');
  assert.match(small, /\.menu-button\{display:inline-flex[;}]/, 'the button shows on a narrow window');
  const wide = css.replace(/@media \(max-width:760px\)\{[\s\S]*?\}\}/g, '');
  assert.match(wide, /\.menu-button\{display:none[;}]/, 'a wide window hides the button');
  assert.match(wide, /\.side-body\{display:contents\}/, 'and lays the sidebar out as before');
});

// DH-1604, DH-1844: a phone keeps one header row, so the project switcher sits in the menu content, after the button.
test('narrow shell: the project switcher sits in the menu content, and no narrow rule hides it', () => {
  const html = page();
  const aside = html.slice(html.indexOf('<aside class="sidebar">'), html.indexOf('</aside>'));
  const at = aside.indexOf('<label class="project-switcher">');
  const body = aside.indexOf('<div class="side-body" id="side-body">');
  assert.ok(at > 0 && body > 0, 'the sidebar holds the switcher and the folded content');
  assert.ok(body < at && at < aside.indexOf('<nav class="sections"'), 'the switcher is in the menu content, before the views');
  const hides = rules(narrow(styleOf(html))).filter(([sels, decl]) => sels.some((s) => /(?:^|[\s>])(?:\.project-switcher|#project-switcher)$/.test(s))
    && /(?:^|;)(?:display:none|visibility:hidden)(?:;|$)/.test(decl));
  assert.deepEqual(hides, [], 'below 760px no rule hides the switcher');
});

test('stage chips: one per column, in order, at every width; a narrow window shows only the selected column', () => {
  const tasks = [{ id: 'DH-1', title: 'One', stage: 'IDEA', ordinal: 1 }, { id: 'DH-2', title: 'Two', stage: 'READY', ordinal: 2 }];
  const body = boardView(project, { read: () => ({ tasks }), now: 0, dates: () => new Map() });
  const cols = [...body.matchAll(/<section class="stage-col(?: shown)?" data-stage="([^"]+)"[^>]*>/g)].map((m) => m[1]);
  const tabs = /<nav class="stage-tabs" aria-label="Stages"[^>]*>([\s\S]*?)<\/nav>\s*<div class="stage-scroll"[^>]*>/.exec(body);
  assert.ok(tabs, 'the stage chips sit just before the board box');
  const controls = [...tabs[1].matchAll(/<a href="#stage-([^"]+)" data-stage="\1"( aria-current="true")?>/g)];
  assert.deepEqual(controls.map((m) => m[1]), cols, 'one chip per column, in the same order, linking its column');
  assert.deepEqual(controls.map((m) => Boolean(m[2])), cols.map((c) => c === 'IDEA'), 'with nothing waiting and no VERIFY task, the first stage holding a task is marked first (DH-1480)');
  assert.equal(cols[0], 'with-agents', 'nothing needs you, so With agents comes first (DH-1840)');
  const small = narrow(BOARD_STYLE);
  assert.match(small, /(?:^|[}\n])\.stage-col\{display:none[;}]/, 'a narrow window hides the columns');
  assert.match(small, /(?:^|[}\n])\.stage-col\.shown\{display:block[;}]/, 'and shows the selected one');
  assert.match(small, /(?:^|[}\n])\.stage-tabs \[aria-current=true\]\{/, 'a narrow window marks the current chip');
  const wide = wideOf(BOARD_STYLE);
  assert.match(wide, /^\.stage-scroll\{[^}]*overflow-x:auto[;}]/m, 'the wide row scrolls in its box (DH-1480)');
  // DH-1750 criterion 2: the chips show on a wide window too.
  assert.match(wide, /^\.stage-tabs\{display:flex[;}]/m, 'the chips show on a wide window');
  const hides = rules(wide).filter(([sels, decl]) => sels.some((s) => /(?:^|[\s>])\.stage-tabs$/.test(s)) && /(?:^|;)(?:display:none|visibility:hidden)(?:;|$)/.test(decl));
  assert.deepEqual(hides, [], 'outside the 760 px block no rule hides the chips');
  assert.ok(!rules(wide).some(([sels]) => sels.some((s) => s.includes('aria-current'))), 'a wide window marks no chip current');
});

test('font floor: the base style and every registered view hold no font size under 12px', () => {
  const sources = [['page', styleOf(page())], ...REGISTERED.map((v) => [v.id, v.style ?? ''])];
  const under = [];
  for (const [id, css] of sources) {
    for (const m of css.matchAll(/font-size:\s*([\d.]+)px|font:\s*(?:[a-z-]+\s+|\d{3}\s+)*([\d.]+)px/g)) {
      if (Number(m[1] ?? m[2]) < 12) under.push(`${id}: ${m[0]}`);
    }
  }
  assert.deepEqual(under, []);
});

test('tap targets: a narrow window gives each main link, the project select and the summary toggles 32px or more', () => {
  const small = rules(narrow(styleOf(page())));
  for (const sel of ['.section-link', '.foot-link', '.console-link', '.menu-link', '.task-link', '#project-switcher', 'summary']) {
    const tall = small.some(([sels, decl]) => sels.some((s) => (sel === 'summary' ? /(?:^|[\s>])summary$/.test(s) : s === sel))
      && Number(/(?:^|;)min-height:(\d+)px/.exec(decl)?.[1] ?? 0) >= 32);
    assert.ok(tall, `${sel} has a min-height of at least 32px below 760px`);
  }
});

// DH-1388: on a short view (Board, Metrics) the 100vh grid spread its free height over both rows, so the folded sidebar
// row grew into a blank band above the top bar; a narrow window packs the rows at the top instead.
test('narrow shell: the page grid packs its rows at the top below 760px only', () => {
  const css = styleOf(page());
  const packs = ([sels, decl]) => sels.includes('.app') && /(?:^|;)align-content:start(?:;|$)/.test(decl);
  assert.ok(rules(narrow(css)).some(packs), 'the 760 px block gives .app align-content:start');
  assert.ok(!rules(wideOf(css)).some(([sels, decl]) => sels.includes('.app') && /(?:^|;)align-content:/.test(decl)), 'a wide window keeps the grid as before');
});

// DH-1388: `.main{overflow-wrap:anywhere}` let an auto table column break an id ('DH-13 / 79') and its header ('Tas / k').
test('tables: a task id link in a cell stays on one line and a header word is not cut', () => {
  const all = rules(styleOf(page()));
  const has = (match, decl) => all.some(([sels, body]) => sels.some(match) && body.split(';').includes(decl));
  assert.ok(has((s) => /(?:^|\s|>)td(?:\s+|\s*>\s*)\.task-link$/.test(s), 'white-space:nowrap'), 'a task link inside a table cell does not wrap');
  assert.ok(has((s) => s === 'th', 'overflow-wrap:normal'), 'a table header breaks only between words');
});

// DH-1502: a data cell inherited `overflow-wrap:anywhere`, so Running now split step names ('revie / w') at 390 px, and a
// run page's 'How this works' link wrapped between its words; DH-1846 made it one "?", still kept on one line.
test('words stay whole: a table data cell breaks only an over-long word and the manual link does not wrap', () => {
  const all = rules(styleOf(page()));
  const has = (sel, decl) => all.some(([sels, body]) => sels.includes(sel) && body.split(';').includes(decl));
  assert.ok(has('td', 'overflow-wrap:break-word'), 'a table data cell is never narrower than its longest word');
  assert.ok(has('.how-link', 'white-space:nowrap'), 'the manual link stays on one line');
});

// DH-1388 repair: `.dash-charts` kept a 420 px track minimum, so the Metrics chart panels stayed 420 px wide and a
// 390 px phone (354 px of content inside `.main`'s 18 px padding) scrolled the page sideways.
test('metrics charts: the chart grid track shrinks to a 390 px phone', () => {
  const metrics = REGISTERED.find((v) => v.id === 'metrics');
  const tracks = rules(metrics.style).filter(([sels]) => sels.includes('.dash-charts')).map(([, decl]) => /(?:^|;)grid-template-columns:([^;]+)/.exec(decl)?.[1]).filter(Boolean);
  assert.ok(tracks.length > 0, 'the Metrics style sets the chart grid columns');
  // A bare `minmax(Npx,` floor is fixed; one wrapped as `minmax(min(Npx,100%),` gives way to a narrower box.
  const fixed = tracks.flatMap((t) => [...t.matchAll(/minmax\((\d+)px/g)].map((m) => Number(m[1]))).filter((px) => px > 354);
  assert.deepEqual(fixed, [], 'no chart track has a fixed minimum wider than a phone');
});

// DH-1441, DH-2345: above 1100 px the Tasks board or diagram keeps one full-width column and the selected task's pane
// floats over it; at 1100 px and below, the breakpoint the list layout already uses, they stack with a static pane. No
// other breakpoint touches the pane.
test('tasks pane: floating over a one-column board above 1100px, one column with a static pane at 1100px, and no other pane breakpoint', () => {
  const css = TASKS_VIEW.style;
  const blocks = mediaBlocks(css);
  const wide = blocks.reduce((c, b) => c.replace(b.whole, ''), css);
  assert.deepEqual(values(wide, '.tasks-view.on-board', 'grid-template-columns'), [], 'no on-board column rule outside the width blocks');
  const pane = blocks.filter((b) => /\.task-pane|\.tasks-view/.test(b.body));
  assert.deepEqual(pane.map((b) => b.query), ['(min-width:1101px)', '(max-width:1100px)'], 'one pane breakpoint, at 1100px');
  assert.deepEqual(values(pane[0].body, '.tasks-view.on-board', 'grid-template-columns'), ['minmax(0,1fr)'], 'one column above 1100px');
  assert.deepEqual(values(pane[0].body, '.tasks-view.on-board>.task-pane', 'position'), ['absolute'], 'a floating pane above 1100px');
  assert.deepEqual(values(pane[1].body, '.tasks-view.on-board', 'grid-template-columns'), ['1fr'], 'one column at 1100px');
  assert.deepEqual(values(pane[1].body, '.tasks-view.on-board>.task-pane', 'position'), ['static'], 'a static pane at 1100px');
});

// DH-1471, DH-1844: a phone header is one row: the Theme switch lives in the sidebar content behind the Menu button, at
// every width, and below 760 px the top bar keeps the menu button and the counters on one row.
test('compact header: the Theme group sits in the sidebar content, not the top bar, and a narrow top bar does not wrap', () => {
  const html = page();
  const group = '<div class="theme-switch" role="group" aria-label="Theme">';
  const bar = /<header class="topbar">[\s\S]*?<\/header>/.exec(html)?.[0] ?? '';
  assert.ok(bar, 'the page has a top bar');
  assert.ok(!bar.includes(group), 'the top bar holds no Theme group');
  const side = html.slice(html.indexOf('<div class="side-body" id="side-body">'), html.indexOf('</aside>'));
  assert.ok(side.includes(group), 'the sidebar content the Menu button opens holds the Theme group');
  assert.equal(html.split(group).length, 2, 'the page holds one Theme group');
  const small = narrow(styleOf(html));
  for (const sel of ['.topbar', '.counters']) {
    const wraps = values(small, sel, 'flex-wrap');
    assert.ok(wraps.length && wraps.every((v) => v === 'nowrap'), `${sel} is flex-wrap:nowrap below 760px: ${wraps}`);
  }
});
