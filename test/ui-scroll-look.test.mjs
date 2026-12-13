// DH-1936: hb ui's scroll bars are thin and in theme colours, and a running row's light streak stays inside its row while
// keeping its look. Read in-process from a rendered `shell` page and the Workflows view style; no server or browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { palettes } from './ui-palette.mjs';

const project = { key: 'p', name: 'P' };
const page = shell([project], project, 'tasks', '', { views: REGISTERED, pagePort: 1, running: 0 });
const pageStyle = page.slice(page.indexOf('<style>') + 7, page.indexOf('</style>'));
const wfStyle = WORKFLOWS_VIEW.style;

// Every innermost rule of `css` as { selectors, body, heads }, `heads` the at-rule heads that enclose it.
function blocks(css) {
  const out = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '{') { stack.push({ head: css.slice(start, i).trim(), at: i }); start = i + 1; }
    else if (css[i] === '}') {
      const open = stack.pop();
      const body = css.slice(open.at + 1, i);
      if (!body.includes('{')) out.push({ selectors: open.head.split(/,(?![^(]*\))/).map((s) => s.trim()), body, heads: stack.map((h) => h.head) });
      start = i + 1;
    } else if (css[i] === ';' && !stack.length) start = i + 1;
  }
  return out;
}
// The last value `body` gives `name`, as the cascade takes it.
const decl = (body, name) => [...body.matchAll(new RegExp(`(?:^|;)\\s*${name}:([^;]*)`, 'g'))].at(-1)?.[1].trim();
// The declarations of every rule naming `selector`, later rules winning, with the heads around each.
function rulesFor(css, selector) {
  const found = blocks(css).filter((b) => b.selectors.includes(selector));
  return { body: found.map((b) => b.body).join(';'), found };
}
function keyframes(css, name) {
  const head = `@keyframes ${name}{`;
  const at = css.indexOf(head);
  assert.ok(at >= 0, `${name} keyframes exist`);
  let depth = 1;
  let i = at + head.length;
  for (; depth && i < css.length; i++) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
  return css.slice(at + head.length, i - 1);
}
const animationName = (value) => value?.split(/\s+/).find((t) => t.startsWith('hb-'));
const ROW = 'table.runs tbody tr:has(.sign-running)::after';
const MOTION = '@media (prefers-reduced-motion: no-preference)';

test('every element has a thin scroll bar in theme colours', () => {
  const every = blocks(pageStyle).filter((b) => !b.heads.length && b.selectors.includes('*') && decl(b.body, 'scrollbar-width'));
  assert.equal(every.length, 1, 'one top-level rule for every element sets the scroll bar');
  const { body } = every[0];
  assert.equal(decl(body, 'scrollbar-width'), 'thin');
  const color = decl(body, 'scrollbar-color');
  assert.ok(color, 'the rule sets scrollbar-color');
  assert.doesNotMatch(color, /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i, `${color} holds no raw colour`);
  const tokens = [...color.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]);
  assert.ok(tokens.length, `${color} names a theme token`);
  for (const [name, set] of palettes(pageStyle).PALETTES) {
    for (const t of tokens) assert.ok(set[t], `${t} is defined in the ${name} palette`);
  }
  // Left once tokens, the colour mix, percentages and `transparent` are taken out: nothing.
  const rest = color.replace(/var\(--[\w-]+\)/g, '').replace(/color-mix\(in srgb/g, '').replace(/\d+(?:\.\d+)?%/g, '')
    .replace(/\btransparent\b/g, '').replace(/[(),\s]/g, '');
  assert.equal(rest, '', `${color} names only theme tokens and transparent`);
});

test("a running row's streak stays inside its row", () => {
  const { body } = rulesFor(wfStyle, ROW);
  assert.equal(decl(body, 'inset'), '0', 'the streak box keeps the row edges');
  assert.doesNotMatch(body.replace(/animation:[^;]*/g, ''), /(?:^|;)\s*(?:transform|translate|left|right|width):/, 'the box is not moved or sized');
  const name = animationName(decl(body, 'animation'));
  assert.ok(name, 'the streak runs an animation');
  assert.doesNotMatch(keyframes(wfStyle, name), /transform|translate/, `${name} moves no box`);
});

test('the streaks keep their look', () => {
  const { body, found } = rulesFor(wfStyle, ROW);
  assert.equal(Number(decl(body, 'opacity')), 0.2, 'only a faint highlight crosses the row');
  assert.equal(decl(rulesFor(wfStyle, ROW.split('::')[0]).body, 'opacity'), undefined, 'row contents stay at full strength');
  assert.equal(decl(body, 'pointer-events'), 'none');
  assert.equal(decl(body, 'animation'), 'hb-wf-row-streak 4.5s steps(18) infinite');
  const image = decl(body, 'background') ?? decl(body, 'background-image');
  const args = /linear-gradient\((.*)\)/.exec(image)?.[1].split(/,(?![^(]*\))/).map((s) => s.trim());
  assert.ok(args, 'the row streak is a linear gradient');
  const stops = args.slice(1).map((s) => { const [colour, at] = s.split(/\s+(?=[\d.]+%$)/); return { colour, at: parseFloat(at) }; });
  assert.deepEqual(stops.map((s) => s.colour), ['transparent', 'var(--ca-2)', 'var(--sheen)', 'var(--ca-1)', 'transparent']);
  const width = parseFloat(decl(body, 'background-size') ?? '100%') / 100;
  const band = (stops.at(-1).at - stops[0].at) * width;
  assert.ok(Math.abs(band - 40) <= 1, `the bright band covers ${band.toFixed(2)}% of the row, not 40% ± 1`);
  const animation = decl(body, 'animation');
  assert.match(animation, /(?:^|\s)4\.5s(?:\s|$)/);
  assert.match(animation, /(?:^|\s)steps\(18\)(?:\s|$)/, 'the row streak changes in 18 steps, 8 times a second');
  assert.ok(found.length && found.every((b) => b.heads.includes(MOTION)), 'the row streak is inside the reduced-motion rule');
  const steps = rulesFor(wfStyle, ':is(.flow-bar,.time-bar,.fl-step).sign-running::after');
  assert.ok(steps.found.length && steps.found.every((b) => b.heads.includes(MOTION)), 'the step bar streaks are inside the reduced-motion rule');
  for (const selector of [':is(.flow-bar,.time-bar,.fl-step).sign-running::after', '.bar .fill.sign-running::after', '.run-steps>span::after']) {
    assert.equal(animationName(decl(rulesFor(wfStyle, selector).body, 'animation')), 'hb-wf-streak', `${selector} keeps hb-wf-streak`);
  }
});
