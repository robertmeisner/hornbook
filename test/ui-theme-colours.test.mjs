// DH-1845: every hb ui theme has depth and readable colours, and links read as links. The page style is read in-process
// from a `shell` page rendered with every registered view's style; no server or browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { STAGES } from '../src/ui-components.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';
import { HEX, contrast, palettes, rules } from './ui-palette.mjs';

const project = { key: 'p', name: 'P' };
const page = shell([project], project, 'tasks', '', { views: REGISTERED, pagePort: 1, running: 0 });
const style = page.slice(page.indexOf('<style>') + 7, page.indexOf('</style>'));
const { PALETTES } = palettes(style);
const ALL = rules(style);
const STAGE_KEYS = [...STAGES, 'CLOSED'];
const token = (stage) => `--stage-${stage.toLowerCase()}`;
// The colour a `var(--name)` value names in a palette.
const colour = (set, value) => set[/^var\((--[\w-]+)\)$/.exec(value ?? '')?.[1]];

test('every palette shows a page ground behind its panels', () => {
  for (const [name, set] of PALETTES) {
    const ratio = contrast(set['--bg'], set['--panel']);
    assert.ok(ratio >= 1.05, `${name} --bg ${set['--bg']} against --panel ${set['--panel']} is ${ratio.toFixed(3)}:1, under 1.05:1`);
  }
});

test('each palette has nine distinct stage colours readable as text on its ground and panels', () => {
  for (const [name, set] of PALETTES) {
    const values = STAGE_KEYS.map((s) => set[token(s)]);
    assert.equal(new Set(values).size, 9, `${name} sets nine distinct stage colours: ${values.join(', ')}`);
    for (const [i, stage] of STAGE_KEYS.entries()) {
      assert.ok(HEX.test(values[i] ?? ''), `${name} ${token(stage)} (${values[i]}) is a hex colour`);
      for (const ground of ['--bg', '--panel']) {
        const ratio = contrast(values[i], set[ground]);
        assert.ok(ratio >= 4.5, `${name} ${token(stage)} on ${ground} is ${ratio.toFixed(2)}:1, under 4.5:1`);
      }
    }
  }
});

test('every stage rule takes its dot colour from its stage token', () => {
  const set = ALL.filter(([selectors, body]) => selectors.some((s) => s.includes('[data-stage=')) && /(?:^|;)--dot:/.test(body));
  const covered = new Set();
  for (const [selectors, body] of set) {
    const value = /(?:^|;)--dot:([^;]*)/.exec(body)[1].trim();
    for (const s of selectors) {
      const stage = /\[data-stage=([\w-]+)\]/.exec(s)?.[1];
      // A view's own groups (needs-you, with-agents) are not backlog stages; they too take a token.
      if (!STAGE_KEYS.includes(stage)) { assert.match(value, /^var\(--[\w-]+\)$/, `${s} sets --dot from a token, not ${value}`); continue; }
      assert.equal(value, `var(${token(stage)})`, `${s} sets --dot from ${token(stage)}, not ${value}`);
      covered.add(stage);
    }
  }
  assert.deepEqual([...covered].sort(), [...STAGE_KEYS].sort(), 'every stage has its rule');
});

test('the count badge shows on the ground and panels, with a readable number', () => {
  const body = ALL.find(([selectors]) => selectors.length === 1 && selectors[0] === '.badge')?.[1] ?? '';
  const fill = /(?:^|;)background:([^;]*)/.exec(body)?.[1];
  const ink = /(?:^|;)color:([^;]*)/.exec(body)?.[1];
  // An edge, where the badge has one: a border or an inset ring of one token colour.
  const edge = /(?:^|;)(?:border:\d+px solid |box-shadow:inset 0 0 0 \d+px )(var\(--[\w-]+\))/.exec(body)?.[1];
  for (const [name, set] of PALETTES) {
    const [f, e, c] = [colour(set, fill), colour(set, edge), colour(set, ink)];
    assert.ok(HEX.test(f ?? '') && HEX.test(c ?? ''), `${name} badge fill ${fill} (${f}) and number ${ink} (${c}) are token colours`);
    const shown = e ?? f;
    for (const ground of ['--bg', '--panel']) {
      const ratio = contrast(shown, set[ground]);
      assert.ok(ratio >= 1.2, `${name} badge ${e ? 'edge' : 'fill'} ${shown} on ${ground} is ${ratio.toFixed(2)}:1, under 1.2:1`);
    }
    const ratio = contrast(c, f);
    assert.ok(ratio >= 4.5, `${name} badge number ${c} on its fill ${f} is ${ratio.toFixed(2)}:1, under 4.5:1`);
  }
});

test('no theme underlines every link in the page content', () => {
  const blanket = ALL.filter(([, body]) => /(?:^|;)text-decoration(?:-line)?:[^;]*underline/.test(body))
    .flatMap(([selectors]) => selectors.filter((s) => s.includes('data-theme=') && /(?:^|\s)a(?::[\w-]+)?$/.test(s)));
  assert.deepEqual(blanket, [], 'no rule scoped to one theme underlines every link');
});

test('task id links keep their underline outside cards', () => {
  const plain = ALL.filter(([, body]) => /(?:^|;)text-decoration(?:-line)?:none/.test(body))
    .flatMap(([selectors]) => selectors.filter((s) => s.includes('.task-link') && !/\.[\w-]*card/.test(s)));
  assert.deepEqual(plain, [], 'no rule outside a card drops a task id link underline');
  const carded = ALL.filter(([, body]) => /(?:^|;)text-decoration:none/.test(body)).flatMap(([selectors]) => selectors.filter((s) => s.includes('.task-link')));
  assert.ok(carded.includes('.card .task-link'), `a task id heading a card keeps its look: ${carded}`);
});
