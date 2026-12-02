// DH-1371: hb ui on a phone. Below the 760 px breakpoint the sidebar folds behind a menu button, the Board shows one
// stage at a time, no text is under 12 px and the main links and toggles are at least 32 px tall. The page and the Board
// are rendered in-process; the style rules are read from the served <style> block.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BOARD_STYLE, boardView } from '../src/ui-board.mjs';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

const project = { key: 'shop', name: 'Shop', ledger: 'abc123', menu: [{ url: 'http://127.0.0.1:6591/', title: 'Docs' }], needsYou: [], agentQueue: [] };
const page = (content = '') => shell([project], project, 'board', content, { views: REGISTERED, pagePort: 4000, running: 0 });
const styleOf = (html) => html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));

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
// Each `selectors{declarations}` rule of a flat block, as [selector list, declarations].
const rules = (block) => [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => [sel.split(',').map((s) => s.trim()), body]);

test('narrow shell: a menu button before the navigation opens the sidebar content, which a narrow window hides', () => {
  const html = page();
  const button = /<button class="menu-button" type="button" aria-expanded="false" aria-controls="side-body"[^>]*>/.exec(html);
  assert.ok(button, 'the page has a menu button');
  assert.match(button[0], /onclick="[^"]*classList\.toggle\('open'\)/, 'pressing it toggles the open sidebar');
  const body = html.indexOf('<div class="side-body" id="side-body">');
  assert.ok(button.index < body && body < html.indexOf('<nav class="sections"'), 'the button comes before the navigation, which it controls');
  for (const part of ['<label class="project-switcher">', '<div class="menu">', '<footer class="side-foot">']) assert.ok(html.indexOf(part) > body, `${part} is in the folded content`);
  const css = styleOf(html);
  const small = narrow(css);
  assert.match(small, /(?:^|[}\n])\.side-body\{display:none[;}]/, 'a narrow window hides the sidebar content');
  assert.match(small, /\.sidebar\.open \.side-body\{display:flex[;}]/, 'and shows it once the menu is opened');
  assert.match(small, /\.menu-button\{display:inline-flex[;}]/, 'the button shows on a narrow window');
  const wide = css.replace(/@media \(max-width:760px\)\{[\s\S]*?\}\}/g, '');
  assert.match(wide, /\.menu-button\{display:none[;}]/, 'a wide window hides the button');
  assert.match(wide, /\.side-body\{display:contents\}/, 'and lays the sidebar out as before');
});

test('narrow board: one stage control per column, in order, and a narrow window shows only the selected column', () => {
  const tasks = [{ id: 'DH-1', title: 'One', stage: 'IDEA', ordinal: 1 }, { id: 'DH-2', title: 'Two', stage: 'READY', ordinal: 2 }];
  const body = boardView(project, { read: () => ({ tasks }), now: 0, dates: () => new Map() });
  const cols = [...body.matchAll(/<section class="stage-col" data-stage="([^"]+)">/g)].map((m) => m[1]);
  const tabs = /<nav class="stage-tabs" aria-label="Stages"[^>]*>([\s\S]*?)<\/nav>\s*<div class="stage-board">/.exec(body);
  assert.ok(tabs, 'the stage controls sit just before the board');
  const controls = [...tabs[1].matchAll(/<button type="button" data-stage="([^"]+)" aria-pressed="(true|false)">/g)];
  assert.deepEqual(controls.map((m) => m[1]), cols, 'one control per column, in the same order');
  assert.deepEqual(controls.map((m) => m[2]), cols.map((c) => String(c === 'needs-you')), 'Needs you is selected first');
  assert.equal(cols[0], 'needs-you');
  const small = narrow(BOARD_STYLE);
  assert.match(small, /(?:^|[}\n])\.stage-col\{display:none[;}]/, 'a narrow window hides the columns');
  assert.match(small, /\.stage-board:not\(\.picked\)>\.stage-col:first-child,\.stage-col\.shown\{display:block[;}]/, 'and shows the selected one, Needs you before any pick');
  assert.match(small, /(?:^|[}\n])\.stage-tabs\{display:flex[;}]/, 'the controls show on a narrow window');
  assert.match(BOARD_STYLE, /^\.stage-board\{display:flex;flex-wrap:nowrap;gap:12px;align-items:flex-start;overflow-x:auto;padding-bottom:8px\}$/m, 'the wide row is unchanged');
  assert.match(BOARD_STYLE, /^\.stage-tabs\{display:none\}$/m, 'a wide window hides the controls');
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
