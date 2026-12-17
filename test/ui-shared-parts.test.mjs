// DH-1880: the shared parts of hb ui (panel, label, tabs, badge, fold, task link). Their helpers write one markup, their
// rules in the shell's base style take size, weight, spacing and corners from the tokens alone, and no src/ui-*.mjs file
// adds a raw px font size beyond its entry in the ceiling map below.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import { badge, details, fold, label, panel, tabs, taskLink } from '../src/ui-components.mjs';
import { shell } from '../src/ui-shell.mjs';

const HOSTILE = '<script>"&';
const SAFE = '&lt;script&gt;&quot;&amp;';

test('panel, label and tabs draw their part in one call and escape plain text', () => {
  assert.equal(panel('Runs', '<p>body</p>'), '<section class="panel"><h2>Runs</h2><p>body</p></section>');
  assert.equal(panel('Runs', '', 'line'), '<section class="panel line"><h2>Runs</h2></section>', 'a view adds its own hook class');
  assert.equal(panel('Log', '', 'run-detail', { id: 'log', 'data-run': HOSTILE }),
    `<section class="panel run-detail" id="log" data-run="${SAFE}"><h2>Log</h2></section>`, 'a view adds its own attributes, escaped');
  assert.equal(label('Lead time'), '<span class="label">Lead time</span>');
  assert.equal(tabs('Metrics views', [['/a', 'Cohorts'], ['/b', 'Steps']], '/b'),
    '<nav class="tabs" aria-label="Metrics views"><a class="tab" href="/a">Cohorts</a><a class="tab" href="/b" aria-current="page">Steps</a></nav>');
  assert.ok(!tabs('Views', [['/a', 'A']], '/x').includes('aria-current'), 'no tab is current when none matches');
  for (const [what, html] of [['panel', panel(HOSTILE, '')], ['label', label(HOSTILE)], ['tabs name', tabs(HOSTILE, [], '')],
    ['tab text', tabs('V', [['/a', HOSTILE]], '')], ['tab href', tabs('V', [[`/${HOSTILE}`, 'A']], '')]]) {
    assert.ok(html.includes(SAFE) && !html.includes('<script>'), `${what} escapes a hostile value: ${html}`);
  }
});

test('badge, details, fold and taskLink keep their markup', () => {
  assert.equal(badge('3'), '<span class="badge">3</span>');
  assert.equal(details('More', '<p>x</p>'), '<details class="more"><summary>More</summary><p>x</p></details>');
  assert.equal(fold([1, 2], String, 1), '1<details class="more"><summary>Show 1 more</summary>2</details>');
  assert.equal(taskLink('p', 'DH-1'), '<a class="task-link" href="/p/p/task/DH-1">DH-1</a>');
});

// The base style, read from the page `shell` renders with no view styles added, as [selectors, declarations] rules.
const project = { key: 'p', name: 'P' };
const page = shell([project], project, 'backlog', '', { views: [], pagePort: 1, running: 0 });
const style = page.slice(page.indexOf('<style>') + 7, page.indexOf('</style>')).replace(/\/\*[^]*?\*\//g, '');
const rules = [...style.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim().split(/,(?![^(]*\))/).map((s) => s.trim()), m[2]]);
const PARTS = ['.panel', '.panel>h2', '.label', '.tabs', '.tab', '.tab:hover', '.tab[aria-current=page]', '.badge', 'details.more>summary',
  'details.more[open]>summary', '.fold>summary', '.task-link', '.card .task-link'];
const WEIGHTS = new Set(['var(--weight-text)', 'var(--weight-strong)', 'var(--weight-title)']);

// The declarations that hold a px size, spacing or corner, or a weight other than the three weight tokens.
function offToken(body) {
  return body.split(';').filter((d) => {
    const prop = d.slice(0, d.indexOf(':')).trim();
    const value = d.slice(d.indexOf(':') + 1).trim();
    if (prop === 'font-weight') return !WEIGHTS.has(value);
    return /^(?:font|font-size|padding(?:-[a-z]+)?|gap|row-gap|column-gap|margin(?:-[a-z]+)?|border(?:-[a-z]+)*-radius)$/.test(prop) && /\d(?:\.\d+)?px\b/.test(value);
  });
}

test('every shared part takes its size, weight, spacing and corners from the tokens', () => {
  for (const [name, value] of [['--weight-text', '400'], ['--weight-strong', '600'], ['--weight-title', '700']]) {
    assert.ok(new RegExp(`:root\\{[^}]*${name}:${value};`).test(style), `${name} is ${value} in the shared tokens`);
  }
  for (const part of PARTS) {
    const own = rules.filter(([selectors]) => selectors.includes(part));
    assert.ok(own.length, `the base style has a rule for ${part}`);
    for (const [, body] of own) assert.deepEqual(offToken(body), [], `${part} holds raw values`);
  }
  assert.match(style, /\n\.tab\[aria-current=page\]\{/, 'the current tab is styled by its aria-current mark');
});

test('the token check refuses the badge rule as it was before the shared parts', () => {
  assert.deepEqual(offToken('display:inline-block;margin-left:8px;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:650'),
    ['margin-left:8px', 'padding:2px 10px', 'border-radius:999px', 'font-size:12px', 'font-weight:650']);
  assert.deepEqual(offToken('font-size:var(--text-xs);font-weight:var(--weight-strong);border:1px solid var(--line)'), []);
});

// A raw px font size is a `font-size:` declaration whose value holds a px number, counted once per declaration (the same
// pattern as `grep -oE 'font-size:[^;}"]*[0-9]px'`). Each sibling task that moves its views onto the size tokens removes
// its group's entries. A file may hold the larger of its entry and its count at the merge base of HEAD with
// origin/<integration branch>, so only growth the change itself makes fails (DH-2269); when git cannot read that base, the
// ceiling map applies alone, and a file without an entry may hold none.
const RAW_SIZE = /font-size:[^;}"]*[0-9]px/g;
const CEILING = {
  // The page frame keeps only the Green h1 size test/ui-design-tokens.test.mjs pins (DH-1884)
  'ui-shell.mjs': 1,
};
const rawSizes = (text) => (text.match(RAW_SIZE) ?? []).length;
const allowance = (file, base) => Math.max(CEILING[file] ?? 0, base ?? 0);
const overCeiling = (file, text, base) => rawSizes(text) > allowance(file, base);
const SRC = new URL('../src/', import.meta.url);
const UI_FILES = fs.readdirSync(SRC).filter((f) => /^ui-.*\.mjs$/.test(f));

// Each ui file's raw size count at the merge base, in two git processes (merge-base, then one cat-file --batch); a file
// missing there counts 0, and any git failure gives null.
function baseCounts(files) {
  try {
    const git = (args, input) => execFileSync('git', args, { cwd: SRC, input, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1 << 28, windowsHide: true });
    const base = git(['merge-base', 'HEAD', `origin/${process.env.HB_INTEGRATION_BRANCH || 'main'}`]).toString().trim();
    const out = git(['cat-file', '--batch'], files.map((f) => `${base}:src/${f}\n`).join(''));
    const counts = {};
    let at = 0;
    for (const f of files) {
      const nl = out.indexOf(10, at);
      const [, type, size] = out.toString('utf8', at, nl).split(' ');
      at = nl + 1;
      if (type === 'missing') { counts[f] = 0; continue; }
      if (type !== 'blob') return null;
      counts[f] = rawSizes(out.toString('utf8', at, at + Number(size)));
      at += Number(size) + 1;
    }
    return counts;
  } catch {
    return null;
  }
}
const BASE = baseCounts(UI_FILES);

test('no src/ui-*.mjs file holds more raw px font sizes than its ceiling', () => {
  const files = UI_FILES;
  assert.ok(files.length >= 20, 'the ui files are read');
  for (const f of Object.keys(CEILING)) assert.ok(files.includes(f), `the ceiling map names an existing file: ${f}`);
  for (const f of files) {
    const text = fs.readFileSync(new URL(f, SRC), 'utf8');
    const base = BASE?.[f];
    const from = (base ?? 0) > (CEILING[f] ?? 0) ? `its count at the merge base, ${base}` : `its ceiling of ${CEILING[f] ?? 0}`;
    assert.ok(!overCeiling(f, text, base), `${f} holds ${rawSizes(text)} raw px font sizes, over ${from}; use a --text-* token`);
  }
});

test('the ceiling catches one added raw font size', () => {
  const text = fs.readFileSync(new URL('ui-tasks.mjs', SRC), 'utf8');
  const base = BASE?.['ui-tasks.mjs'];
  assert.ok(!overCeiling('ui-tasks.mjs', text, base), 'the file as it is stays within its allowance');
  assert.ok(overCeiling('ui-tasks.mjs', `${text}\n.x{font-size:15px}`, base), 'one added font-size:15px is caught');
  assert.ok(overCeiling('ui-new.mjs', '.x{font-size:15px}'), 'a file without an entry may hold none');
  assert.equal(rawSizes('h1{font-size:clamp(24px,1.2vw + 13px,30px)}.y{font-size:var(--text-sm)}'), 1, 'a declaration counts once, a token not at all');
});

test('a file may hold as many raw font sizes as it held at the merge base, and one more fails', () => {
  const three = '.a{font-size:11px}.b{font-size:12px}.c{font-size:13px}';
  assert.ok(!overCeiling('ui-new.mjs', three, 3), 'a file with ceiling 0 and a merge-base count of 3 may hold 3');
  assert.ok(overCeiling('ui-new.mjs', `${three}.d{font-size:14px}`, 3), 'a fourth size is caught');
});
