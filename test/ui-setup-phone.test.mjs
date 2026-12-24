// DH-2883: hb ui's Setup view drawn in a headless browser over a project as large as Hornbook itself: 13 components, 9
// profile routes, 15 settings and two repairs in the list at the top. A phone shows a label and its value on one line and the first rows of a
// long table; a wide window shows every row. Every reader is injected: no provider CLI, network or real Archon is used.
// Without a browser the cases are skipped with the lookup's reason.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test, { after, before, describe } from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { drawn, findBrowser, inPage, openBrowser } from './ui-drawn-browser.mjs';
import { boxFor, install, optionsFor, output, readyUrl } from './ui-page-helpers.mjs';
import { openUi } from '../src/ui.mjs';

const OPUS = { provider: 'claude', model: 'opus', effort: 'high' };
const CODEX = { provider: 'codex', model: 'gpt-6.2-sol', effort: 'medium' };
const MODELS = {
  'hornbook-task': { implement: OPUS, review: CODEX, fix: OPUS, verify: OPUS },
  'hornbook-groom': { draft: OPUS, grill: CODEX }, 'hornbook-adjudicate': { propose: OPUS },
};
// rtk, the component with a repair, stands far below the fold.
const COMPONENTS = ['archon', 'pi', 'ponytail', 'egm', 'core', 'read-guard', 'shell-guard', 'delivery', 'policy', 'backlog', 'rtk', 'workflows', 'authoring'];
const ABOUT = { description: 'What this part of the harness is.', rationale: 'Why the harness uses it.', effect: 'What a run lacks without it.' };
const route = (provider, mode, reference, state = 'ready') => ({ provider, mode, reference, state });
const PROFILES = [
  ['main', [route('claude', 'config-dir', '/srv/accounts/.claude-main'), route('codex', 'config-dir', '/srv/accounts/.codex')]],
  ['second', [route('claude', 'config-dir', '/srv/accounts/.claude-second'), route('codex', 'config-dir', '/srv/accounts/.codex')]],
  ['third', [route('claude', 'config-dir', '/srv/accounts/.claude-third'), route('codex', 'config-dir', '/srv/accounts/.codex')]],
  ['claude-api', [route('claude', 'api-key', 'HB_T2883_CLAUDE_KEY', 'unavailable')]],
  ['pi-mistral', [route('pi', 'api-key', 'HB_T2883_MISTRAL_KEY', 'unavailable')]],
  ['thrifty', [route('deepseek', 'api-key', 'HB_T2883_DEEPSEEK_KEY', 'unavailable')]],
];
const DOCTOR = {
  previous: 'rel-0', versions: { hb: '0.12.757 (4af0c1d2e3)', order: 'same' }, drift: [], warnings: ['one advice'],
  rtk: { codexHook: 'project hook (trusted)', hookVersion: '1.4.0', pin: '1.4.0' },
  nextSteps: [
    { id: 'codex-trust', what: 'the project is not trusted by Codex', why: 'r', actor: 'person', step: 'accept the Codex trust prompt and approve the hooks with /hooks', check: 'c' },
    { id: 'tool-rtk', what: 'pinned tool rtk is not installed', why: 'r', actor: 'agent', step: 'hb tools', check: 'c' }],
  components: COMPONENTS.map((id) => ({ id, installed: id === 'rtk' ? '1.3.0' : true, authenticated: id === 'archon' ? 'codex true, claude true' : 'n/a', active: id === 'rtk' ? 'claude: hook current 1.3.0, codex: hook installed' : 'claude: loaded, codex: loaded' })),
  quota: { rows: [{ account: 'claude', window: 'five_hour', reset: '2026-12-01T18:00:00.000Z', atLimit: false, usedPercent: 40 }] },
  profiles: { status: 'ok', selectable: true, default: 'main', allowed: PROFILES.map(([id]) => id), profiles: PROFILES.map(([id, routes]) => ({ id, default: id === 'main', routes })) },
};
const readers = {
  doctor: async () => DOCTOR,
  release: () => ({ id: 'rel-1', version: '0.12.757', agents: ['claude', 'codex', 'pi'], builder: { version: '0.12.757', revision: '4af0c1d2e3f4' }, tools: { rtk: { version: '1.4.0' } },
    components: Object.fromEntries(COMPONENTS.map((id) => [id, { kind: 'plugin', enabled: true, version: '1.4.0', ...ABOUT }])), archon: { ...OPUS, models: MODELS } }),
  profiles: () => ({ profiles: PROFILES.map(([id]) => ({ id, models: MODELS })) }),
  manifest: () => ({ jev: false, modelSet: 'mixed', limits: { runUsd: 9999, runTokens: 1e11, stepUsd: 12, dayUsd: 9999, dayTokens: 1e12, deriveStepCaps: false }, checks: { test: 'npm test', build: 'npm run build' }, lfs: { runs: 'pointers' } }),
  settings: () => ({ fastLane: { enabled: true, maxFiles: 2, maxLines: 120 }, parallel: { max: 6 } }),
  bases: () => [], pluginSkills: () => [], origin: () => 'https://git.example/acme/shop.git', journal: () => null,
  task: async (project, [command]) => (command === 'start' ? { named: { owner: ['human:owner'], po: ['human:owner'], coordinator: ['claude:coordinator'], implementer: ['pool:builders'] } }
    : { settings: { admission: { value: 'auto', source: 'default' }, pumpConfirm: { value: true, source: 'default' } }, delegations: [] }),
  env: {},
};

let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
let browser = null;
let page = null;

// What a person sees of the drawn page: per part's tables the rows and the fold control, and the page's height.
const seen = () => {
  const visible = (el) => el.checkVisibility() && el.getBoundingClientRect().height > 0;
  const tables = Object.fromEntries(['components', 'profiles', 'settings'].map((id) => {
    const wrap = document.querySelector(`#${id} .setup-table-wrap`);
    const rows = [...wrap.querySelectorAll('tbody > tr')];
    const more = wrap.querySelector('details.more-rows > summary');
    return [id, { all: rows.length, shown: rows.filter(visible).map((r) => r.querySelector('strong').textContent), more: more && visible(more) ? more.textContent : null }];
  }));
  // A one-line cell is no higher than one line of its text beside its padding.
  const cell = [...document.querySelectorAll('#components tbody tr:first-child td')].find((td) => td.dataset.label === 'Pinned');
  const box = getComputedStyle(cell);
  const lines = (cell.clientHeight - parseFloat(box.paddingTop) - parseFloat(box.paddingBottom)) / parseFloat(box.lineHeight);
  const first = document.querySelector('.setup-first');
  return { tables, lines, height: Math.round(document.documentElement.scrollHeight), firstRepair: first ? Math.round(first.querySelector('li').getBoundingClientRect().bottom) : null };
};

describe('the Setup view, drawn', { skip: lookup.reason ?? false }, () => {
  before(async () => {
    if (lookup.error) throw lookup.error;
    browser = await openBrowser(lookup.binary);
    const out = output();
    const signals = new EventEmitter();
    const dir = install(snapshot('ui-setup-phone', () => setup(0)), { name: 'shop' });
    const done = openUi([dir], optionsFor(boxFor('setup-phone'), out, { signals, extra: { setup: readers } }));
    done.catch((e) => { out.failed = e; });
    page = { signals, done, url: new URL('/p/shop/setup', await readyUrl(out)).toString() };
    // The first view answers before the background reads settle.
    while ((await (await fetch(page.url)).text()).includes('being computed')) await new Promise((r) => setTimeout(r, 25));
  });
  after(async () => {
    if (page) { page.signals.emit('SIGTERM'); await page.done.catch(() => {}); }
    await browser?.close();
  });

  test('on a phone a label and its short value share a line, a long table shows five rows, each row with a sign and how many more', async (t) => {
    const { tables, lines, height, firstRepair } = await inPage(browser, page.url, { width: 390, scheme: 'light' }, seen);
    t.diagnostic(`the page is ${height} px high at 390 px`);
    assert.ok(lines < 1.6, `Pinned and its value take one line, not ${lines.toFixed(1)}`);
    assert.deepEqual(tables.components, { all: 13, shown: [...COMPONENTS.slice(0, 5), 'rtk'], more: '7 more rows' }, 'rtk carries a sign, so it is never folded away');
    assert.equal(tables.profiles.all, 9);
    assert.equal(tables.profiles.shown.length, 5);
    assert.equal(tables.profiles.more, '4 more rows');
    assert.deepEqual([tables.settings.all, tables.settings.shown.length, tables.settings.more], [15, 5, '10 more rows']);
    assert.ok(firstRepair < 844, `the first repair and its step end at ${firstRepair} px, on the first screen of a phone`);
  });

  test('the control on a phone shows the rest of the table', async () => {
    const shown = await inPage(browser, page.url, { width: 390, scheme: 'light' }, () => {
      document.querySelector('#components details.more-rows > summary').click();
      return [...document.querySelectorAll('#components tbody > tr')].filter((r) => r.checkVisibility()).length;
    });
    assert.equal(shown, 13);
  });

  test('a wide window shows every row and no control', async (t) => {
    const { tables, height } = await inPage(browser, page.url, { width: 1440, scheme: 'light' }, seen);
    t.diagnostic(`the page is ${height} px high at 1440 px`);
    for (const [id, { all, shown, more }] of Object.entries(tables)) assert.deepEqual([shown.length, more], [all, null], id);
  });

  test('the page with repairs at its top breaks no drawn-page rule at 1440 and 390 px in light and dark', async () => {
    assert.deepEqual((await drawn(browser, 'Setup', page.url)).map((d) => d.line), []);
  });
});
