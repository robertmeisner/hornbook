// DH-1860: every view's own style takes its colours from the shared tokens, so a theme reaches every view: no view style
// holds a raw hex, rgb or hsl colour. The view styles are the ones the page adds after the shell's base style
// (src/ui-shell.mjs, which defines the tokens).
import assert from 'node:assert/strict';
import test from 'node:test';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

// The declarations of a style, without its selectors, so an id such as #add is never read as a colour.
const values = (style) => [...style.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).join(';');

test('no view style holds a raw hex, rgb or hsl colour', () => {
  const styled = REGISTERED.filter((v) => v.style);
  assert.ok(styled.length >= 10, 'the views carry their styles');
  for (const v of styled) {
    const raw = values(v.style).match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi) ?? [];
    assert.deepEqual(raw, [], `${v.id}: raw colours in its style`);
  }
});

test('the check reads colours in declarations and not in selectors', () => {
  assert.equal(values('#add .x{color:var(--text)}@media (max-width:760px){.y{background:#fff}}'), 'color:var(--text);background:#fff');
});

// DH-1904: every page gets one stylesheet holding every view's style, so a view's rule whose selector names only classes
// and ids that the shell's style or another view's style also names reaches parts on other pages (DH-1903's
// `.panel svg`). Such a rule is scoped with a class or id of its own view. The rules of that kind a view held when this
// check came are on its KNOWN entry; the list may only shrink, so a rule cleaned up later leaves it.

// A style's selectors in order: rules inside @media and @supports count, @keyframes steps and other at-rules do not.
function selectorsOf(css) {
  const out = [];
  const heads = [];
  let text = '';
  for (const ch of css.replace(/\/\*[^]*?\*\//g, '')) {
    if (ch === '{') {
      const head = text.trim();
      const parent = heads.at(-1) ?? '';
      if (!head.startsWith('@') && !parent.startsWith('@keyframes')) out.push(...splitList(head));
      heads.push(head);
      text = '';
    } else if (ch === '}') {
      heads.pop();
      text = '';
    } else if (ch === ';') text = '';
    else text += ch;
  }
  return out;
}

// A selector list split at the commas outside parentheses, nested ones included.
function splitList(list) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of list) {
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    cur += ch;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

// The classes and ids a selector names, outside any :not(...).
function namesOf(selector) {
  let kept = '';
  for (let i = 0; i < selector.length;) {
    if (!selector.startsWith(':not(', i)) { kept += selector[i++]; continue; }
    let depth = 0;
    let j = i + 4;
    for (; j < selector.length; j++) {
      if (selector[j] === '(') depth++;
      if (selector[j] === ')' && --depth === 0) break;
    }
    i = j + 1;
  }
  return [...kept.matchAll(/[.#]-?[A-Za-z_][\w-]*/g)].map((m) => m[0]);
}

const stylesNames = (styles) => new Set(styles.flatMap((s) => selectorsOf(s).flatMap(namesOf)));

// The distinct selectors of `style` that name no class or id outside `others` (the names the other styles use).
function crossPage(style, others) {
  return [...new Set(selectorsOf(style).filter((s) => namesOf(s).every((n) => others.has(n))))];
}

// What a view's reported selectors and its known entry disagree on, one line each, naming the view and the selector.
function compare(id, reported, known = []) {
  return [
    ...reported.filter((s) => !known.includes(s)).map((s) => `${id}: "${s}" reaches other pages; scope it with a class or id of this view`),
    ...known.filter((s) => !reported.includes(s)).map((s) => `${id}: "${s}" is no longer present; remove it from KNOWN`),
  ];
}

const p = { key: 'p', name: 'P' };
const shellPage = shell([p], p, 'backlog', '', { views: [], pagePort: 1, running: 0 });
// The shell's parts: its style without the guarded scroll-motion block, whose rules only set a view's own parts (such as
// the Tasks pane's sections, DH-1938) moving and create no part on other pages. The block ends as
// test/ui-design-tokens.test.mjs finds it.
const SHELL_FULL = shellPage.slice(shellPage.indexOf('<style>') + 7, shellPage.indexOf('</style>'));
const GUARD = '@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){';
const GUARD_AT = SHELL_FULL.indexOf(GUARD);
const SHELL_STYLE = SHELL_FULL.slice(0, GUARD_AT) + SHELL_FULL.slice(SHELL_FULL.indexOf('}}', SHELL_FULL.indexOf('hb-reveal linear both', GUARD_AT)) + 2);

// Each view's reported selectors against the shell and every other registered view.
function reportAll(views) {
  return Object.fromEntries(views.map((v) => [v.id,
    crossPage(v.style ?? '', stylesNames([SHELL_STYLE, ...views.filter((o) => o !== v).map((o) => o.style ?? '')]))]));
}

// The selectors each view held on DH-1904's baseline that reach other pages, keyed by view id, in the order its style
// holds them. This list may only shrink: a new rule is scoped with a class or id of its own view instead of added here,
// and a rule cleaned up later leaves its entry.
const KNOWN = {
  overview: ['.ov-nowrap', '.ov-usual'],
  tasks: ['.pane-head', '.timeline .tl-stage', '.timeline .tl-stage::before', '.timeline .tl-heading', '.tl-entry.mark',
    'details.question>summary'],
  workflows: ['.sub', 'details.fold', '.when time[title]', '.dash', '.bar'],
  docs: ['.doc', '.doc::before', '.doc>:first-child', '.doc h1', '.doc h2', '.doc h3', '.doc h4', '.doc h5', '.doc h6', '.doc h2::after',
    '.doc p', '.doc ul', '.doc ol', '.doc blockquote', '.doc pre', '.doc code', '.doc pre code', '.doc table', '.doc th', '.doc td',
    '.doc hr', '.doc-unlinked'],
  metrics: ['p.more', '.panel', '.panel .question', '.finding', '.panel .finding', '.trend-line', '.trend-series',
    '.trend-point', '.trend-release', '.trend-finding', '.trend-note'],
  help: ['.help-inner>h2::after'],
};

test('no registered view style gains a rule that reaches other pages', () => {
  const ids = REGISTERED.map((v) => v.id);
  assert.deepEqual(Object.keys(KNOWN).filter((id) => !ids.includes(id)), [], 'every KNOWN key names a registered view');
  const reported = reportAll(REGISTERED);
  assert.deepEqual(ids.flatMap((id) => compare(id, reported[id], KNOWN[id])), []);
});

test('the check catches a rule for a shared part and accepts the same rule scoped to its page', () => {
  const others = stylesNames([SHELL_STYLE]);
  assert.ok(others.has('.panel'), 'the shell styles the shared panel');
  assert.ok(GUARD_AT > 0 && !others.has('.task-pane'), 'a view part the shell only sets moving is not a shell part');
  assert.deepEqual(compare('fixture', crossPage('.panel svg{width:100%}', others)),
    ['fixture: ".panel svg" reaches other pages; scope it with a class or id of this view']);
  assert.deepEqual(compare('fixture', crossPage('.fixture-own .panel svg{width:100%}', others)), []);
});

test('a listed selector the style no longer has is reported, so the list only shrinks', () => {
  const others = stylesNames([SHELL_STYLE]);
  assert.deepEqual(compare('fixture', crossPage('.fixture-own{color:var(--text)}', others), ['.gone']),
    ['fixture: ".gone" is no longer present; remove it from KNOWN']);
});

test('the check reads @media and @supports rules, skips @keyframes steps and ignores names inside :not()', () => {
  const others = new Set(['.panel', '.tab']);
  const style = '@media (max-width:760px){.panel,.own{gap:0}}@supports (display:grid){.tab{display:grid}}'
    + '@keyframes spin{from{opacity:0}50%{opacity:.5}to{opacity:1}}:is(.panel,.tab):not(.own,:has(.x)){margin:0}.panel:not(.own){color:red}';
  assert.deepEqual(crossPage(style, others), ['.panel', '.tab', ':is(.panel,.tab):not(.own,:has(.x))', '.panel:not(.own)']);
});
