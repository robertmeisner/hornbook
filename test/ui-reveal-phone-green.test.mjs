// DH-1942: at 1100 px and below the board's task pane stops being its own scroll container, so its sections' view()
// reveal follows the page scroll, while the wide pane keeps its own scroll; Help's hb-focus effect is gated out of
// Green like the shell's shared reveal rule. Both view styles are read in-process.
import assert from 'node:assert/strict';
import test from 'node:test';
import { HELP_VIEW } from '../src/ui-help.mjs';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';
import { rules } from './ui-palette.mjs';

const PANE = '.tasks-view.on-board>.task-pane';
const GREEN_GATE = ':where(:root:not([data-theme=green]))';
const GUARD = '@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){';

// The body of each block starting at `head` in `css`, found by brace counting, and `css` with those blocks cut out.
function blocks(css, head) {
  const bodies = [];
  let rest = '';
  let from = 0;
  for (let at = css.indexOf(head); at >= 0; at = css.indexOf(head, from)) {
    rest += css.slice(from, at);
    const open = css.indexOf('{', at) + 1;
    let depth = 1;
    let i = open;
    for (; depth > 0 && i < css.length; i++) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
    assert.equal(depth, 0, `the block ${head} closes`);
    bodies.push(css.slice(open, i - 1));
    from = i;
  }
  return { bodies, rest: rest + css.slice(from) };
}
const decl = (body, name) => [...body.matchAll(new RegExp(`(?:^|;)\\s*${name}\\s*:([^;]+)`, 'g'))].map((m) => m[1].trim());
const paneRules = (css) => rules(css).filter(([selectors]) => selectors.includes(PANE));

test('at 1100 px and below the stacked task pane no longer clips its own overflow', () => {
  const narrow = blocks(TASKS_VIEW.style, '@media (max-width:1100px){').bodies.flatMap(paneRules);
  assert.ok(narrow.length > 0, 'a max-width:1100px rule selects the board pane');
  const overflow = narrow.flatMap(([, body]) => decl(body, 'overflow'));
  assert.equal(overflow.at(-1), 'visible', 'the narrow pane sets overflow:visible');
  const list = blocks(TASKS_VIEW.style, '@media (max-width:1100px){').bodies.flatMap((b) => rules(b))
    .filter(([selectors]) => selectors.includes('.task-list')).flatMap(([, body]) => decl(body, 'overflow'));
  assert.deepEqual(list, [], 'the task list keeps its own overflow');
});

// DH-2345: above 1100 px the pane floats over the board, bounded like the board's box, and scrolls by itself.
test('on a wide window the board pane floats, bounded, and scrolls by itself', () => {
  const wide = blocks(TASKS_VIEW.style, '@media (min-width:1101px){').bodies.flatMap(paneRules);
  assert.ok(wide.length > 0, 'a min-width:1101px rule selects the board pane');
  assert.deepEqual(paneRules(blocks(TASKS_VIEW.style, '@media').rest), [], 'no rule outside the width blocks selects the board pane');
  const body = wide.map(([, b]) => b).join(';');
  assert.equal(decl(body, 'position').at(-1), 'absolute');
  assert.equal(decl(body, 'max-height').at(-1), 'max(360px,calc(100vh - 220px))');
  assert.equal(decl(body, 'overflow').at(-1), 'auto');
});

// The Help rule running hb-focus, with its guard.
function focusRule() {
  const { bodies } = blocks(HELP_VIEW.style, GUARD);
  assert.ok(bodies.length > 0, 'Help has its reduced-motion and scroll-timeline guard');
  const found = bodies.flatMap((b) => rules(b)).filter(([, body]) => /animation:\s*hb-focus/.test(body));
  assert.equal(found.length, 1, 'one guarded Help rule runs hb-focus');
  const outside = rules(blocks(HELP_VIEW.style, GUARD).rest).filter(([, body]) => /animation:\s*hb-focus/.test(body));
  assert.deepEqual(outside, [], 'no Help rule runs hb-focus outside the guard');
  return found[0];
}

test('in Green, Help cards and boxes stand still: every hb-focus selector carries the Green gate', () => {
  const [selectors] = focusRule();
  assert.ok(selectors.length >= 2);
  for (const s of selectors) assert.ok(s.startsWith(GREEN_GATE), `${s} starts with the Green gate`);
  for (const target of ['.help-card', '.help-box']) {
    assert.ok(selectors.some((s) => s.endsWith(` ${target}`)), `${target} still has the focus effect`);
  }
});

test('in Light and Dark, Help cards keep the guarded hb-focus animation and range', () => {
  const [, body] = focusRule();
  assert.match(body, /(?:^|;)animation:hb-focus linear both(?:;|$)/);
  assert.match(body, /(?:^|;)animation-timeline:view\(\)(?:;|$)/);
  assert.match(body, /(?:^|;)animation-range:entry 0% entry min\(160px,100%\)(?:;|$)/);
});
