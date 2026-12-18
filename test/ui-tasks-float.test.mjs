// DH-2345: above 1100 px the Tasks view's board or Links diagram keeps the full width and the chosen task's pane floats
// over its right edge, narrow and compact; the board's box gets end room so no column stays under the pane; the pane
// closes with Close or Esc on Board and Links; at 1100 px and below the pane still comes first and static. The style is
// read from the view's own style block and the page shell's tokens; the pages are rendered in-process.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { shell } from '../src/ui-shell.mjs';
import { ESC_SCRIPT, TASKS_VIEW } from '../src/ui-tasks.mjs';

const css = TASKS_VIEW.style.replace(/\/\*[^]*?\*\//g, '');

// Every `@media <query>{...}` block as { query, body, whole }; braces are balanced, so nested rules stay inside.
function mediaBlocks(text) {
  const out = [];
  for (const m of text.matchAll(/@media ([^{]+)\{/g)) {
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}' && (depth -= 1) === 0) { out.push({ query: m[1].trim(), body: text.slice(m.index + m[0].length, i), whole: text.slice(m.index, i + 1) }); break; }
    }
  }
  return out;
}

// The style a window `width` pixels wide reads: the base rules with each width block that applies put in its place.
function styleAt(width) {
  return mediaBlocks(css).reduce((c, b) => {
    const min = /min-width:(\d+)px/.exec(b.query), max = /max-width:(\d+)px/.exec(b.query);
    if (!min && !max) return c;
    const applies = (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
    return c.replace(b.whole, applies ? b.body : '');
  }, css);
}

// The last value of `prop` among the rules whose selector list holds exactly `selector`, as the cascade picks it.
function value(text, selector, prop) {
  let last;
  for (const [, sel, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!sel.split(',').map((s) => s.trim()).includes(selector)) continue;
    for (const decl of body.split(';')) {
      const at = decl.indexOf(':');
      if (at > 0 && decl.slice(0, at).trim() === prop) last = decl.slice(at + 1).trim();
    }
  }
  return last;
}

// The page shell's design tokens, as `--name` → value.
const shellCss = shell([{ key: 'shop', name: 'shop' }], { key: 'shop', name: 'shop' }, 'tasks', '', { views: [TASKS_VIEW], pagePort: 4000, running: 0 });
const token = (name) => new RegExp(`${name}:([^;'"}]+)`).exec(shellCss)?.[1] ?? assert.fail(`the shell defines ${name}`);
// The pixel lengths a value names, with each `var(--token)` resolved first.
const pixels = (text) => [...String(text).replace(/var\((--[\w-]+)\)/g, (_, name) => token(name)).matchAll(/(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));

const WIDE = 1440;
const PANE = '.tasks-view.on-board>.task-pane';

test('criterion 1: above 1100 px the on-board tasks view is one column and its pane floats at the right, at most 360 px wide with at most 14 px padding', () => {
  for (const width of [1101, WIDE]) {
    const wide = styleAt(width);
    const tracks = value(wide, '.tasks-view.on-board', 'grid-template-columns') ?? assert.fail(`${width}: the on-board view sets its columns`);
    assert.equal(tracks.replace(/\([^()]*\)/g, '()').trim().split(/\s+/).length, 1, `${width}: one column, not ${tracks}`);
    assert.match(value(wide, PANE, 'position') ?? '', /^(absolute|fixed)$/, `${width}: the pane floats`);
    assert.ok(value(wide, PANE, 'right') !== undefined, `${width}: the pane sits at the right`);
    const w = pixels(value(wide, PANE, 'width'));
    assert.ok(w.length && Math.max(...w) <= 360, `${width}: the pane is at most 360 px wide: ${value(wide, PANE, 'width')}`);
    const pad = pixels(value(wide, PANE, 'padding'));
    assert.ok(pad.length && Math.max(...pad) <= 14, `${width}: the pane's padding is at most 14 px: ${value(wide, PANE, 'padding')}`);
    assert.match(value(wide, PANE, 'overflow') ?? '', /auto/, `${width}: the pane scrolls on its own`);
  }
});

test('criterion 2: above 1100 px the stage box in an on-board view has end padding and scroll padding of at least the pane width plus its gap', () => {
  const wide = styleAt(WIDE);
  const room = Math.max(...pixels(value(wide, PANE, 'width'))) + Math.max(...pixels(value(wide, '.tasks-view', 'gap')));
  for (const prop of ['padding-inline-end', 'scroll-padding-inline-end']) {
    const got = pixels(value(wide, '.tasks-view.on-board .stage-scroll', prop) ?? '');
    assert.ok(got.length && got[0] >= room, `the stage box's ${prop} is at least ${room} px: ${got}`);
  }
  // The board on its own, with no pane open, keeps its plain padding.
  assert.equal(value(wide, '.stage-scroll', 'padding-inline-end'), undefined, 'no end room without a pane');
});

const TASKS = [{ id: 'DH-2', title: 'Two', stage: 'READY', ordinal: 2 }, { id: 'DH-3', title: 'Three', stage: 'IDEA', ordinal: 3 }];
const route = (q) => TASKS_VIEW.route({ project: { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [] }, parts: ['p', 'shop', 'tasks'], query: new URLSearchParams(q), ctx: {},
  read: async (_, args) => (args[0] === 'list' ? { tasks: TASKS } : args[0] === 'show' ? { id: args[1], meta: { title: `Shown ${args[1]}` } } : {}) });
const paneOf = (body) => /<article class="task-pane[^"]*">([\s\S]*?)<\/article>/.exec(body)?.[1] ?? assert.fail('a detail pane');

test('criterion 3: the Links pane carries Close to the Links address without the task, and the 1100 px block keeps the pane first and static', async () => {
  assert.match(paneOf(await route('task=DH-2')), /<a class="pane-close" href="\/p\/shop\/tasks">Close<\/a>/, 'Close on Links');
  assert.match(paneOf(await route('task=DH-2&layout=board')), /<a class="pane-close" href="\/p\/shop\/tasks\?layout=board">Close<\/a>/, 'Close on the board stays');
  const narrow = mediaBlocks(css).find((b) => b.query === '(max-width:1100px)') ?? assert.fail('a max-width:1100px block');
  assert.equal(value(narrow.body, '.tasks-view>.task-pane', 'order'), '-1', 'the pane comes first');
  assert.equal(value(narrow.body, '.tasks-view.on-board>.task-pane', 'position'), 'static', 'and is static');
  for (const width of [390, 1100]) assert.equal(value(styleAt(width), PANE, 'width'), undefined, `${width}: no floating width`);
});

// The Esc script run against a stub page: `focus` is the element a key press comes from.
function escPage({ close = true } = {}) {
  const listeners = [];
  const clicked = [];
  const document = {
    addEventListener: (type, fn) => { assert.equal(type, 'keydown'); listeners.push(fn); },
    querySelector: (sel) => { assert.equal(sel, '.pane-close'); return close ? { click: () => clicked.push(sel) } : null; },
  };
  vm.runInNewContext(ESC_SCRIPT, { document });
  const press = (key, target = { tagName: 'BODY' }, more = {}) => {
    let prevented = false;
    const ev = { key, target, ctrlKey: false, metaKey: false, altKey: false, ...more, get defaultPrevented() { return prevented; }, preventDefault() { prevented = true; } };
    for (const fn of listeners) fn(ev);
    return prevented;
  };
  return { press, clicked };
}

test('Esc outside a text field clicks the pane\'s Close; in a text field, with a modifier or another key it does nothing', () => {
  const page = escPage();
  assert.equal(page.press('Escape'), true, 'Esc is taken');
  assert.deepEqual(page.clicked, ['.pane-close'], 'and clicks Close');
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) page.press('Escape', { tagName });
  page.press('Escape', { tagName: 'DIV', isContentEditable: true });
  page.press('Escape', { tagName: 'BODY' }, { ctrlKey: true });
  page.press('Enter');
  assert.deepEqual(page.clicked, ['.pane-close'], 'nothing else clicks Close');
  assert.equal(escPage({ close: false }).press('Escape'), false, 'with no pane Esc is left alone');
});

test('the Esc script is on the Board and Links pages, not on the List', async () => {
  const esc = /<script id="pane-esc">/;
  assert.match(await route('task=DH-2'), esc, 'Links');
  assert.match(await route('task=DH-2&layout=board'), esc, 'Board');
  assert.doesNotMatch(await route('task=DH-2&layout=list'), esc, 'List');
});
