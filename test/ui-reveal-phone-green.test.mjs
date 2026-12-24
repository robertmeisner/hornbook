// DH-1942: at 1100 px and below the board's task pane stops being its own scroll container, so its sections' view()
// reveal follows the page scroll, while the wide pane keeps its own scroll. Help's cards stand still (DH-2898). Both view
// styles are read in-process.
import assert from 'node:assert/strict';
import test from 'node:test';
import { HELP_VIEW } from '../src/ui-help.mjs';
import { TASKS_VIEW } from '../src/ui-tasks.mjs';
import { rules } from './ui-palette.mjs';

const PANE = '.tasks-view.on-board>.task-pane';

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

// DH-2898: a card in Help was blurred and pale until it had scrolled in, so the lower edge of the page could not be read.
test('no card or box in Help is moved, blurred or faded, in any theme', () => {
  const cards = [...HELP_VIEW.style.matchAll(/([^{}]*\.help-(?:card|box)[^{}]*)\{([^{}]*)\}/g)];
  assert.ok(cards.length >= 2, 'Help draws its cards and boxes');
  for (const [, selector, body] of cards) assert.doesNotMatch(body, /animation|filter|opacity/, selector);
  assert.doesNotMatch(HELP_VIEW.style, /@keyframes/);
});
