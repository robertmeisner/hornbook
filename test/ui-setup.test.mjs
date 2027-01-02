// DH-1231: the read-only Setup view of hb ui. The page is a real one over real harness project fixtures: the release
// record, the manifest, the ledger's hb.json and the task script's start and brief are read as the page reads them. The
// doctor reader and the environment are injected, so no provider CLI, network or real Archon is used; the console is a
// fake child process.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { importCommits, setup, snapshot, task } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, startUi, until } from './ui-page-helpers.mjs';
import { said } from './ui-fun-fixture.mjs';
import { hb as clean, outcomeFixture } from './clean-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { savePreview } from '../src/clean-preview.mjs';
import { lockPath, statePath } from '../src/names.mjs';
import * as guideFile from '../src/guide-index.mjs';
import { dateText } from '../src/ui-components.mjs';
import { readOrigin, SETUP_VIEW } from '../src/ui-setup.mjs';
import { worktreeSpace } from '../src/ui-work-facts.mjs';
import { HARNESS_GITIGNORE, readJson, writeFile, writeJson } from '../src/util.mjs';

const SENTINEL = 'sk-SENTINEL-5f2c9e1a7d';
const ROBERT = { as: 'human:robert' };
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

// The guide holds three of the five linked files; getting-started.md lacks its heading and models.md is absent.
const GUIDE = {
  'docs/guide/updating.md': '# Updating\n\n### Keeping the harness up to date\n\nText.\n',
  'docs/guide/customising.md': '# Customising\n\n### Guards in workflow steps\n\nText.\n',
  'docs/guide/roles.md': '# Roles\n\n### Roles and the skill of each role\n\nText.\n',
  'docs/guide/getting-started.md': '# Getting started\n\n### Checks\n\nText.\n',
};

const fixture = () => snapshot('ui-setup', () => {
  const p = setup(1);
  task(p.project, ['role-default', 'implementer=pool:builders', '--channel', 'chat: builders build'], ROBERT);
  task(p.project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'claude:deputy', '--channel', 'chat: deputy accepts DH-1'], ROBERT);
  task(p.project, ['delegate', '*', '--role', 'po', '--delegate', 'claude:po', '--channel', 'chat: po approves'], ROBERT);
  task(p.project, ['set', 'fastLane', '{"enabled":true,"maxFiles":2,"maxLines":120}'], ROBERT);
  task(p.project, ['set', 'admission', 'declared'], ROBERT);
  task(p.project, ['set', 'pumpConfirm', 'false'], ROBERT);
  task(p.project, ['set', 'parallel.max', '5'], ROBERT);
  for (const [file, text] of Object.entries(GUIDE)) {
    fs.mkdirSync(path.join(p.project, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(p.project, file), text);
  }
  git(p.project, 'add', 'docs');
  git(p.project, 'commit', '-qm', 'guide');
  const hb = JSON.parse(git(p.remote, 'show', 'hb/backlog:hb.json'));
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': JSON.stringify({ ...hb, taskLimits: { large: { supportFiles: 60 } } }) } }]);
  git(p.project, 'fetch', '-q', 'origin');
  return p;
});

// A project with its own release record and manifest fields over the fixture.
function project(name, { release, manifest = {} }) {
  const dir = install(fixture(), { name, release: release.id });
  const file = statePath(dir, 'releases', release.id, 'release.json');
  const installed = readJson(file);
  writeJson(file, { ...installed, ...release, tools: { ...installed.tools, ...release.tools } });
  writeJson(path.join(dir, 'harness.json'), { name, version: '1.0.0', ...manifest });
  return dir;
}

const component = (kind, version, enabled = true) => ({ kind, enabled, version });
// DH-1391: the texts shop's release record carries for rtk; its other components carry none.
const RTK_INFO = { description: 'A CLI proxy that shortens command output.', rationale: 'Agents read less output, so steps cost less.', effect: 'Without it steps read full output & cost more.' };
const NONE = 'no description in this release';
const ABOUT_RTK = `What it is ${RTK_INFO.description} Why the harness uses it ${RTK_INFO.rationale} What it changes ${RTK_INFO.effect}`;
const RELEASES = {
  shop: {
    id: 'rel-shop-7', version: '1.4.0', builder: { version: '0.12.300' }, agents: ['claude', 'codex', 'pi'],
    tools: { rtk: { version: '1.3.0' } },
    components: { archon: component('tool', '0.14.0'), rtk: { ...component('tool', '1.3.0'), ...RTK_INFO }, ponytail: component('plugin', '5.3.3'), egm: component('plugin', '0.1.1'),
      'read-guard': component('plugin', 'local-aa11'), policy: component('policy', 'local-po11'), authoring: component('skills', 'local-sk11') },
    buildModels: { default: { model: 'opus', class: 'frontier' } },
    archon: { provider: 'claude', model: 'opus', effort: 'high', modelSource: 'set:mixed', models: {
      'hornbook-task': { implement: { provider: 'claude', model: 'opus', effort: 'high' }, review: { provider: 'codex', model: 'gpt-6.2-sol', effort: 'medium' } },
    } },
  },
  lab: {
    id: 'rel-lab-2', version: '0.9.0', builder: { version: '0.11.5' }, agents: ['claude'],
    tools: { rtk: { version: '1.2.0' } },
    components: { archon: component('tool', '0.14.0'), rtk: component('tool', '1.2.0'), egm: component('plugin', '0.1.0'), 'shell-guard': component('plugin', 'local-sg22', false) },
    archon: { provider: 'claude', model: 'sonnet', effort: 'low', models: { 'hornbook-groom': { draft: { provider: 'claude', model: 'deepseek-flash', effort: 'low' } } } },
  },
};

// A doctor report with the rows the view reads, and a sentinel in fields it must never show.
function doctorOf(name) {
  const shop = name === 'shop';
  return {
    project: `/x/${name}`, active: RELEASES[name].id, previous: shop ? 'rel-shop-6' : null, versions: { hb: shop ? '0.12.301' : '0.11.9' },
    components: shop ? [
      { id: 'archon', installed: true, authenticated: 'codex false, claude true (/home/x/.claude)', active: 'n/a' },
      { id: 'rtk', installed: true, authenticated: 'n/a', active: 'claude: hook current 1.3.0, codex: hook installed' },
      { id: 'read-guard', installed: true, authenticated: 'n/a', active: 'claude: loaded' },
      { id: 'policy', installed: 'n/a', authenticated: 'n/a', active: 'claude: session hook, codex: instructions file' },
    ] : [
      { id: 'archon', installed: true, authenticated: 'codex false, claude false', active: 'n/a' },
      { id: 'rtk', installed: false, authenticated: 'n/a', active: 'claude: hook missing, codex: hook not installed' },
    ],
    quota: { rows: [{ account: 'codex', unknown: true }, { account: 'claude', window: 'five_hour', reset: '2026-12-01T18:00:00.000Z', atLimit: true, usedPercent: null, remainingPercent: 0, observedAt: '2026-12-01T13:00:00.000Z' }] },
    ...(shop && { profiles: { status: 'ok', release: 'rel-shop-7', selectable: true, default: 'steady', allowed: ['steady', 'thrifty'],
      profiles: [{ id: 'thrifty', routes: [{ provider: 'deepseek', mode: 'api-key', reference: 'DEEPSEEK_API_KEY', state: 'unavailable', detail: 'DEEPSEEK_API_KEY is not set', reset: null }] }] } }),
    nextSteps: [], warnings: [`a value that must stay hidden: ${SENTINEL}`], env: { GEMINI_API_KEY: SENTINEL },
  };
}

// Starts the page over the named projects with counting readers; `extra` replaces any reader and `page` adds page options.
async function withPage(t, dirs, body, extra = {}, page = {}) {
  const out = output();
  const signals = new EventEmitter();
  const calls = { doctor: 0 };
  const setupReaders = {
    doctor: async (p) => { calls.doctor += 1; return doctorOf(p.name); },
    env: { GEMINI_API_KEY: SENTINEL, PATH: '/usr/bin' },
    ...extra,
  };
  const done = startUi(t, dirs, optionsFor(boxFor('setup'), out, { signals, extra: { setup: setupReaders, ...page } }));
  const url = await pageUrl(out);
  try { await body({ at: (rest) => new URL(rest, url).toString(), out, calls }); } finally { signals.emit('SIGINT'); await done; }
}

const get = async (url, init) => { const res = await fetch(url, init); return { status: res.status, body: await res.text() }; };
// DH-1415: the Setup view answers before its background reads settle, so a test that reads their values reads the view
// until `ready` holds for its body (by default: nothing is being computed); the bound only keeps a broken page from hanging.
async function settled(url, ready = (body) => !body.includes('being computed')) {
  for (const end = Date.now() + 120_000; ;) {
    const res = await get(url);
    if (ready(res.body) || Date.now() > end) return res;
    await new Promise((r) => setTimeout(r, 25));
  }
}
const main = (body) => /<main class="main">([\s\S]*)<\/main>/.exec(body)[1];
const partOf = (body, id) => {
  const m = new RegExp(`<section class="setup-part[^"]*" id="${id}"[\\s\\S]*?</section>`).exec(body);
  assert.ok(m, `the view has the ${id} part`);
  return m[0];
};
const rowOf = (html, name) => {
  const at = html.indexOf(name);
  assert.ok(at >= 0, `a row names ${name}`);
  return html.slice(html.lastIndexOf('<tr>', at), html.indexOf('</tr>', at));
};
// DH-1834: the one Sources and guides fold after the parts, and the row in it that names one part's sources and guides.
const foldOf = (body) => {
  const m = /<details class="setup-sources">[\s\S]*?<\/details>/.exec(body);
  assert.ok(m, 'the view has the Sources and guides fold');
  return m[0];
};
const sourcesOf = (body, title) => rowOf(foldOf(body), `<strong>${title}</strong>`);
// The names in a row of the fold that link nothing, in order.
const guideOf = (row) => [...row.matchAll(/<span class="guide-missing">([\s\S]*?)<\/span>/g)].map((m) => text(m[1])).join(' ');
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", mdash: '—', ldquo: '“', rdquo: '”', middot: '·' };
// DH-2883: the first line and each entry of the list under it, before the contents bar.
const topOf = (body) => {
  const top = /<div class="setup-first">([\s\S]*?)<\/div>/.exec(body.slice(0, body.indexOf('class="setup-contents"')))?.[1] ?? '';
  return { line: text(/<p class="setup-verdict">([\s\S]*?)<\/p>/.exec(top)?.[1] ?? 'no first line'), entries: [...top.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => text(m[1])) };
};
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&(#?\w+);/g, (m, e) => ENTITIES[e] ?? m).replace(/\s+/g, ' ').trim();

test('release case: each project names only its own release, builder and component rows with pinned versions and doctor states; an unreadable release record is named', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  const lab = project('lab', { release: RELEASES.lab });
  const broken = project('broken', { release: { id: 'rel-broken-1' } });
  fs.writeFileSync(statePath(broken, 'releases', 'rel-broken-1', 'release.json'), '{"id": "rel-broken-1",');
  await withPage(t, [shop, lab, broken], async ({ at, calls }) => {
    assert.equal(calls.doctor, 3, 'each project is read when the page starts, before its view is requested');
    const first = await settled(at('/p/shop/setup'));
    assert.equal(first.status, 200);
    const shopPage = main(first.body);
    const release = text(partOf(shopPage, 'release'));
    assert.match(release, /Active release rel-shop-7/);
    assert.match(release, /Release version 1\.4\.0/);
    assert.match(release, /Built by hb 0\.12\.300/);
    assert.match(release, /Previous release rel-shop-6/);
    const comps = partOf(shopPage, 'components');
    assert.deepEqual(text(rowOf(comps, '>rtk<')).split(' '), ['rtk', 'About', ...ABOUT_RTK.split(' '), 'tool', '1.3.0', 'true', 'claude:', 'hook', 'current', '1.3.0,', 'codex:', 'hook', 'installed', '—'], 'the Claude and Codex hook states sit on the rtk row');
    assert.ok(rowOf(comps, '>rtk<').includes('<dt>What it is</dt><dd>A CLI proxy that shortens command output.</dd>'), 'each text sits under its label');
    assert.ok(rowOf(comps, '>rtk<').includes('steps read full output &amp; cost more'), 'the texts are escaped');
    assert.equal(text(rowOf(comps, '>policy<')), `policy About ${NONE} policy local-po11 — claude: session hook, codex: instructions file —`, 'a component without texts says so');
    assert.match(text(rowOf(comps, '>archon<')), /^archon About no description in this release tool 0\.14\.0 true — codex false, claude true \(\/home\/x\/\.claude\)$/);
    for (const name of ['ponytail', 'egm', 'read-guard', 'authoring']) rowOf(comps, `>${name}<`);
    assert.match(text(rowOf(comps, '>egm<')), /^egm About no description in this release plugin 0\.1\.1 /);
    for (const other of ['rel-lab-2', '0.11.5', 'local-sg22', 'shell-guard', 'rel-broken-1']) assert.ok(!shopPage.includes(other), `shop's Setup names nothing of another project (${other})`);

    const labPage = main((await settled(at('/p/lab/setup'))).body);
    assert.match(text(partOf(labPage, 'release')), /Active release rel-lab-2 Release version 0\.9\.0 Built by hb 0\.11\.5/);
    const labComps = partOf(labPage, 'components');
    assert.match(text(rowOf(labComps, '>rtk<')), /^rtk About no description in this release tool 1\.2\.0 false claude: hook missing, codex: hook not installed —$/);
    assert.match(text(rowOf(labComps, '>shell-guard<')), /^shell-guard disabled About no description in this release plugin local-sg22 — — —$/, 'a disabled component doctor does not list has no doctor state');
    for (const other of ['rel-shop-7', '0.12.300', 'local-aa11', 'ponytail']) assert.ok(!labPage.includes(other), `lab's Setup names nothing of shop (${other})`);

    const brokenPage = main((await settled(at('/p/broken/setup'))).body);
    assert.match(text(partOf(brokenPage, 'release')), /the release record of rel-broken-1 cannot be read: .*JSON/, 'the unreadable record is named, not shown as absent');
    assert.match(text(partOf(brokenPage, 'components')), /the release record of rel-broken-1 cannot be read/);

    await get(at('/p/shop/setup'));
    assert.equal(calls.doctor, 3, 'each project is read once, when the page starts, and kept');
  });
});

test('accounts case: accounts and keys sit in two tables, each account signed in or out with its usage left, each key by name as present, not set or not used, and no response or log holds the key value', async (t) => {
  const archon = RELEASES.shop.archon;
  const verify = { provider: 'pi', model: 'openai/gpt-6.2-sol', effort: 'high', key: 'OPENAI_API_KEY' };
  const release = { ...RELEASES.shop, archon: { ...archon, modelSource: 'set:work-claude', models: { 'hornbook-task': { ...archon.models['hornbook-task'], verify } } } };
  const shop = project('shop', { release, manifest: { providers: { pi: { keys: { google: 'GEMINI_API_KEY', mistral: 'MISTRAL_API_KEY' } } } } });
  await withPage(t, [shop], async ({ at, out }) => {
    const res = await settled(at('/p/shop/setup'));
    const accounts = partOf(main(res.body), 'accounts');
    const [accountTable, keyTable] = accounts.split('<h3>Keys</h3>');
    assert.ok(accountTable.includes('<h3>Accounts</h3>') && keyTable, 'accounts and keys sit under their own headings');
    assert.equal((accountTable.match(/<table/g) ?? []).length, 1, 'one accounts table');
    assert.equal((keyTable.match(/<table/g) ?? []).length, 1, 'one keys table');
    assert.equal(text(rowOf(accountTable, '<strong>claude</strong>')), 'claude the usual sign-in signed in none left; resets 1 Dec 2026, 18:00 UTC');
    assert.equal(text(rowOf(accountTable, '<strong>codex</strong>')), 'codex the usual sign-in signed out no recent limit reading');
    assert.equal(text(rowOf(keyTable, 'GEMINI_API_KEY')), 'GEMINI_API_KEY pi (google) present');
    assert.equal(text(rowOf(keyTable, 'MISTRAL_API_KEY')), 'MISTRAL_API_KEY pi (mistral) not set, not used', 'a key only another provider choice needs');
    assert.equal(text(rowOf(keyTable, 'DEEPSEEK_API_KEY')), 'DEEPSEEK_API_KEY profile thrifty not set, not used', "a key the release's profiles need is named");
    assert.equal(text(rowOf(keyTable, 'OPENAI_API_KEY')), 'OPENAI_API_KEY the step hornbook-task.verify not set', "a key a step's pick carries is named");
    assert.equal(text(rowOf(keyTable, 'ANTHROPIC_API_KEY')), 'ANTHROPIC_API_KEY the model set work-claude not set', "a model set's route key is named");
    const head = await fetch(at('/p/shop/setup'), { method: 'HEAD' });
    assert.equal(head.status, 200);
    const bodies = [res.body, (await get(at('/p/shop/help'))).body, (await get(at('/p/shop/backlog'))).body];
    for (const body of bodies) assert.ok(!body.includes(SENTINEL), 'no response body holds the key value');
    assert.ok(![...out.said, ...out.noted].some((line) => line.includes(SENTINEL)), 'no captured log line holds the key value');
    const posted = await get(at('/p/shop/setup'), { method: 'POST', body: 'jev=false' });
    assert.equal(posted.status, 405, 'a POST to the Setup address is refused');
    assert.ok(!/<(form|input|button|select|textarea)\b/.test(main(res.body)), 'the view has no form or control');
  });
});

test('settings case: the step mapping, efforts, profiles and each setting match the fixture and name their source', async (t) => {
  const shop = project('shop', { release: RELEASES.shop, manifest: { jev: true, modelSet: 'mixed', limits: { stepUsd: 4, runUsd: 9998, dayUsd: 9999, runTokens: 1000000, dayTokens: 100000000000, someNewLimit: 7 }, checks: { test: 'npm test' }, lfs: { runs: 'pointers' } } });
  await withPage(t, [shop], async ({ at }) => {
    const body = main((await settled(at('/p/shop/setup'))).body);
    const models = partOf(body, 'models');
    const settings = partOf(body, 'settings');
    assert.equal(body.split('<strong>Building</strong>').length - 1, 1, 'the five jobs stand once on the page');
    assert.ok(partOf(body, 'work').includes('<strong>Building</strong>'), 'in How your work runs');
    assert.ok(models.indexOf('Model source') < models.indexOf('<details'), 'Models opens with the source and the default, before the fold with every step');
    assert.match(text(models), /Default, for steps not listed claude opus high/);
    assert.match(text(rowOf(models, '<strong>implement</strong>')), /^hornbook-task implement claude opus high$/);
    assert.match(text(rowOf(models, '<strong>review</strong>')), /^hornbook-task review codex gpt-6\.2-sol medium$/);
    assert.match(text(models), /Model source set:mixed/);
    assert.match(text(models), /Every step, from the release's mapping/, 'the folded table names its mapping');
    assert.match(text(partOf(body, 'profiles')), /Allowed: steady \(default\) thrifty ; a run may select one\./);
    const manifest = 'harness.json';
    const ledger = /the ledger's hb\.json at [0-9a-f]{12}/;
    const setting = (name) => text(rowOf(settings, `<strong>${name}</strong>`));
    assert.equal(setting('Jev mode'), `Jev mode jev on ${manifest}`);
    assert.equal(setting('Model set'), `Model set modelSet mixed ${manifest}`);
    assert.equal(setting('Spend limit of a step'), `Spend limit of a step limits.stepUsd 4 USD ${manifest}`);
    assert.equal(setting('Spend limit of a run'), `Spend limit of a run limits.runUsd 9,998 USD ${manifest}`);
    assert.equal(setting('Token limit of a run'), `Token limit of a run limits.runTokens 1,000,000 tokens ${manifest}`);
    // DH-2883: a limit nothing reaches says so, with its number on demand; one the page has no words for shows its key.
    assert.equal(setting('Spend limit of a day'), `Spend limit of a day limits.dayUsd practically no limit 9,999 USD ${manifest}`);
    assert.match(rowOf(settings, '<strong>Spend limit of a day</strong>'), /<details[^>]*><summary>practically no limit<\/summary>9,999 USD<\/details>/);
    assert.equal(setting('Token limit of a day'), `Token limit of a day limits.dayTokens practically no limit 100,000,000,000 tokens ${manifest}`);
    assert.equal(setting('limits.someNewLimit'), `limits.someNewLimit 7 ${manifest}`);
    assert.equal(setting('Checks'), `Checks checks test: npm test ${manifest}`);
    assert.equal(setting('Large files in runs'), `Large files in runs lfs.runs left as pointers ${manifest}`);
    assert.match(setting('Fast lane'), /^Fast lane fastLane on; auto selection off /);
    // The release's record of the model that builds gives the word, and the project's own numbers are marked.
    const size = rowOf(settings, '<strong>Task size</strong>');
    const fold = /<details class="about-fold">([\s\S]*?)<\/details>/.exec(size);
    assert.ok(fold, 'the numbers sit in a closed fold');
    assert.equal(text(size.replace(fold[0], '')), 'Task size taskSize large (from opus, the model that builds, class frontier) the release record of rel-shop-7');
    assert.deepEqual([...fold[1].matchAll(/<dt>.*?<\/dt><dd>.*?<\/dd>/g)].map(([row]) => text(row)), ['criteria 8', 'checks 40', 'planSteps 12', 'sourceFiles 2 (fastLane)', 'sourceLines 120 (fastLane)',
      'supportFiles 60 (own)', 'supportLines 1,800', 'characters 80,000 (advice above 40,000)']);
    assert.match(setting('Fast lane'), ledger);
    assert.match(setting('Builds at the same time'), /^Builds at the same time parallel\.max 5 /);
    assert.match(setting('Builds at the same time'), ledger);
    assert.equal(setting('Check before new work starts'), 'Check before new work starts admission by a typed declaration (stored) the task script brief --json');
    assert.equal(setting('Pump confirms rejected findings'), 'Pump confirms rejected findings pumpConfirm off (stored) the task script brief --json');
  });
});

test('roles case: every role holder and delegation matches the ledger with its role, delegate, delegator and scope', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  await withPage(t, [shop], async ({ at }) => {
    const roles = partOf(main((await settled(at('/p/shop/setup'))).body), 'roles');
    const holders = (role) => text(rowOf(roles, `<strong>${role}</strong></td>`));
    assert.equal(holders('owner'), 'owner human:robert');
    assert.equal(holders('po'), 'po human:robert');
    assert.equal(holders('coordinator'), 'coordinator claude:coord');
    assert.equal(holders('implementer'), 'implementer pool:agents pool:builders', "the task's field and the ledger's role default");
    const delegations = roles.slice(roles.indexOf('Delegations'));
    assert.match(text(delegations), /^Delegations 2 /);
    assert.match(delegations, /^Delegations <span class="badge">2<\/span><\/summary>/, 'the delegations fold behind their count');
    assert.match(text(rowOf(delegations, 'claude:deputy')), /^owner claude:deputy human:robert DH-1 \d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d UTC$/);
    assert.match(text(rowOf(delegations, 'claude:po')), /^po claude:po human:robert \* \d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d UTC$/);
    assert.ok(delegations.indexOf('claude:po') < delegations.indexOf('claude:deputy'), 'the newest delegation comes first');
  });
});

test('links case: each part links to a guide heading under /p/<project>/ that exists at the pinned commit, and a section the project lacks is named by its command', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  await withPage(t, [shop], async ({ at }) => {
    const body = main((await settled(at('/p/shop/setup'))).body);
    const linked = { 'Release and builder': 'docs/guide/updating.md#keeping-the-harness-up-to-date', Components: 'docs/guide/customising.md#guards-in-workflow-steps', 'Roles and delegations': 'docs/guide/roles.md#roles-and-the-skill-of-each-role' };
    for (const [id, target] of Object.entries(linked)) {
      const href = /<a class="guide-link" href="([^"]+)"/.exec(sourcesOf(body, id))?.[1];
      assert.equal(href, `/p/shop/docs/${target}`, `${id} links its guide section`);
      const [file, anchor] = href.split('#');
      const doc = await get(at(file));
      assert.equal(doc.status, 200, `${file} is served at the pinned commit`);
      assert.ok(doc.body.includes(`id="${anchor}"`), `${file} has the heading ${anchor}`);
    }
    const accounts = sourcesOf(body, 'Accounts and keys');
    assert.ok(!accounts.includes('class="guide-link"'));
    assert.equal(guideOf(accounts), 'Reading hb doctor: hb guide getting-started#reading-hb-doctor', 'the file lacks the heading');
    const models = sourcesOf(body, 'Models');
    assert.ok(!models.includes('class="guide-link"'), 'a guide file the project lacks is never linked');
    assert.equal(guideOf(models), 'Choosing the model for each step: hb guide models#choosing-the-model-for-each-step', 'the project lacks the file');
    assert.ok(!/Spend limits|Jev mode/.test(text(models)), 'the models part names only its own guide link');
    const settings = sourcesOf(body, 'Settings');
    assert.ok(!settings.includes('class="guide-link"'));
    assert.equal(guideOf(settings), 'Spend limits: hb guide models#spend-limits Jev mode: hb guide models#jev-mode');
    const named = [...foldOf(body).matchAll(/<code>hb guide ([a-z-]+)#([a-z-]+)<\/code>/g)];
    assert.ok(named.length >= 5, 'the fold names commands');
    for (const [command, page, section] of named) assert.ok(guideFile.guideSection(fs.readFileSync(new URL(`../docs/guide/${page}.md`, import.meta.url), 'utf8'), section), `${command} prints its section`);
  });
});

// DH-1375: the shell's `.main{overflow-wrap:anywhere}` let a table column shrink below one letter, so Setup headers and
// values broke inside a word. The Setup tables keep each column at least as wide as its longest word.
test('table wrap case: Setup table cells and headers wrap at word boundaries, never anywhere', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  await withPage(t, [shop], async ({ at }) => {
    const body = (await get(at('/p/shop/setup'))).body;
    const css = body.slice(body.indexOf('<style>'), body.indexOf('</style>'));
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .map(([, sel, decl]) => ({ sel: sel.split(',').map((s) => s.trim()), decl }))
      .filter((r) => r.sel.some((s) => s.includes('setup-table')));
    assert.ok(rules.some((r) => r.sel.includes('table.setup-table th') && r.sel.includes('table.setup-table td') && /(^|;)overflow-wrap:break-word(;|$)/.test(r.decl)),
      'one table.setup-table rule gives th and td overflow-wrap:break-word');
    assert.ok(!rules.some((r) => /overflow-wrap:anywhere/.test(r.decl)), 'no setup-table rule lets a word break anywhere');
  });
});

// DH-1475: Setup opens with a contents bar over its sections. DH-1752: the page opens with how your work runs, then
// accounts and keys, models and run profiles, each opening with its one-line definition.
const SECTIONS = ['work', 'accounts', 'models', 'profiles', 'release', 'components', 'settings', 'space', 'roles'];
const TITLES = ['How your work runs', 'Accounts and keys', 'Models', 'Run profiles', 'Release and builder', 'Components', 'Settings', 'Worktree space', 'Roles and delegations'];

test('contents case: a contents bar links each section, and each anchor is a section of the page', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  await withPage(t, [shop], async ({ at }) => {
    const body = main((await settled(at('/p/shop/setup'))).body);
    const nav = /<nav class="setup-contents"[\s\S]*?<\/nav>/.exec(body)?.[0];
    assert.ok(nav, 'the view has a contents bar');
    assert.ok(body.indexOf(nav) < body.indexOf('<section'), 'the contents bar comes before the sections');
    assert.deepEqual([...nav.matchAll(/<a href="#([^"]+)"/g)].map((m) => m[1]), SECTIONS, 'one link to each section, in page order');
    const ids = [...body.matchAll(/<section class="setup-part[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids, SECTIONS, 'each anchor is the id of a section on the page');
  });
});

test('parts case: the part titles read in order, accounts and keys sit in separate tables, profile routes only under Run profiles, and the first four parts open with a one-sentence definition', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  await withPage(t, [shop], async ({ at }) => {
    const body = main((await settled(at('/p/shop/setup'))).body);
    assert.deepEqual([...body.matchAll(/<h2 id="[^"]+-title">([^<]+)<\/h2>/g)].map((m) => m[1]), TITLES);
    const accounts = partOf(body, 'accounts');
    assert.equal((accounts.match(/<table/g) ?? []).length, 2, 'an accounts table and a keys table');
    for (const id of SECTIONS) {
      const has = partOf(body, id).includes('class="route-ref"');
      assert.equal(has, id === 'profiles', `the profile routes table is ${id === 'profiles' ? '' : 'not '}in the ${id} part`);
    }
    for (const id of SECTIONS.slice(0, 4)) {
      const m = /<\/a><\/div>\s*<p class="part-def">([^<]+)<\/p>/.exec(partOf(body, id));
      assert.ok(m, `the ${id} part opens with its definition`);
      assert.match(m[1], /^[A-Z][^.]+\.$/, `the ${id} definition is one sentence: ${m?.[1]}`);
    }
  });
});

// DH-1834: the explaining sentences the page no longer shows; the manual's Setup page says them.
const MOVED_NOTES = [
  'The pinned versions are shown. Updates on GitHub is checked at most once a day',
  'A key is named present or missing in the UI process, never shown; its presence does not prove API access.',
  "A key's presence in the UI process is configuration only; it does not prove API access.",
];
// The sources each part was read from, as the fold names them for shop's release.
const SOURCES = {
  'How your work runs': ['the release record of rel-shop-7', "the release's provider-profiles.json", 'the run journal runs.jsonl', 'hb doctor --json, read at', 'the page environment (names only)'],
  'Accounts and keys': ['the release record of rel-shop-7', 'harness.json', 'hb doctor --json, read at', 'the page environment (names only)'],
  Models: ['the release record of rel-shop-7', "the release's provider-profiles.json", 'the run journal runs.jsonl', 'hb doctor --json, read at'],
  'Run profiles': ['harness.json', 'hb doctor --json, read at', 'the run journal runs.jsonl', 'the page environment (names only)'],
  'Release and builder': ['the release record of rel-shop-7', "the release's bases.json", 'hb doctor --json, read at'],
  Components: ['the release record of rel-shop-7', "the release's plugin skill folders", 'hb doctor --json, read at'],
  Settings: ['harness.json', "the ledger's hb.json at", 'the task script brief --json'],
  'Worktree space': ['the saved estimate of hb clean'],
  'Roles and delegations': ['the task script start --json', 'the task script brief --json'],
};

test('one help link case: each part holds one How this works link and no guide label, its sources and guides sit in one closed fold after the last part, and no part is wide', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  await withPage(t, [shop], async ({ at }) => {
    const body = main((await settled(at('/p/shop/setup'))).body);
    for (const id of SECTIONS) {
      const part = partOf(body, id);
      assert.equal(part.split('class="how-link"').length - 1, 1, `the ${id} part holds one help link`);
      assert.ok(!/guide-link|guide-missing/.test(part), `the ${id} part holds no guide label`);
      assert.ok(!part.includes('<p class="source">'), `the ${id} part names no sources of its own`);
    }
    assert.deepEqual([...body.matchAll(/<section class="([^"]*)" id="/g)].map((m) => m[1]), SECTIONS.map(() => 'setup-part'), 'no part carries the wide class');
    const folds = body.match(/<details class="setup-sources"[^>]*>/g) ?? [];
    assert.deepEqual(folds, ['<details class="setup-sources">'], 'one Sources and guides fold, closed');
    const fold = foldOf(body);
    assert.ok(body.indexOf(fold) > body.lastIndexOf('</section>'), 'the fold comes after the last part');
    assert.match(fold, /^<details class="setup-sources"><summary>Sources and guides<\/summary>/);
    assert.equal((fold.match(/<tr>/g) ?? []).length - 1, TITLES.length, 'one row per part under the header row');
    for (const title of TITLES) {
      const row = text(sourcesOf(body, title));
      assert.ok(row.startsWith(title), `the row names ${title}`);
      for (const source of SOURCES[title]) assert.ok(row.includes(source), `the ${title} row names ${source}: ${row}`);
    }
    assert.match(sourcesOf(body, 'Components'), /<a class="guide-link" href="\/p\/shop\/docs\/docs\/guide\/customising\.md#guards-in-workflow-steps">/, 'a row links its guide section');
    assert.equal(guideOf(sourcesOf(body, 'Models')), 'Choosing the model for each step: hb guide models#choosing-the-model-for-each-step', 'a section the project lacks is named by its command');
  });
});

// DH-1834: the rules of the view's own style, each as its selectors and declarations; nested @container rules are read as rules.
const styleRules = () => [...SETUP_VIEW.style.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, decl]) => ({ sel: sel.split(',').map((x) => x.trim()), decl }));

test('table header case: Setup table headers and card labels use the header look of the Workflows list, with no upper case, letter spacing or grey band', () => {
  const rules = styleRules();
  const headers = rules.filter((r) => r.sel.some((x) => /^table\.setup-table (thead )?th$/.test(x) || /td\[data-label\]::before$/.test(x)));
  assert.ok(headers.some((r) => r.sel.includes('table.setup-table thead th')), 'a header rule exists');
  assert.ok(headers.some((r) => r.sel.some((x) => x.endsWith('td[data-label]::before'))), 'a card label rule exists');
  for (const r of headers) {
    for (const bad of ['text-transform:uppercase', 'letter-spacing', 'background:var(--panel-2)']) assert.ok(!r.decl.includes(bad), `${r.sel.join(',')} holds no ${bad}`);
  }
  for (const sel of ['table.setup-table thead th', 'table.setup-table td[data-label]::before']) {
    const decl = headers.filter((r) => r.sel.includes(sel)).map((r) => r.decl).join(';');
    assert.match(decl, /font-weight:600/, `${sel} has weight 600`);
    assert.match(decl, /color:var\(--muted\)/, `${sel} is muted`);
  }
});

test('one column case: the parts stack in one column at every width', () => {
  const setupRule = styleRules().filter((r) => r.sel.includes('div.setup'));
  assert.ok(setupRule.length, 'the view styles div.setup');
  assert.ok(!styleRules().some((r) => r.sel.includes('.setup')), 'no bare .setup rule, which would also lay out the Setup icon (class "icon setup")');
  for (const r of setupRule) assert.ok(!/repeat\(|auto-fit/.test(r.decl), `div.setup lays out one column: ${r.decl}`);
  assert.ok(!styleRules().some((r) => r.sel.includes('.setup-part.wide')), 'no rule spreads a wide part');
});

test('components case: each component is exactly one table row with its three explanations in a closed details element', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  await withPage(t, [shop], async ({ at }) => {
    const comps = partOf(main((await settled(at('/p/shop/setup'))).body), 'components');
    const rows = /<tbody>([\s\S]*)<\/tbody>/.exec(comps)[1].split('</tr>').filter((r) => r.includes('<tr>'));
    assert.deepEqual(rows.map((r) => /<strong>([^<]+)<\/strong>/.exec(r)[1]), Object.keys(RELEASES.shop.components), 'one row per component of the release');
    for (const row of rows) {
      const fold = /<details([^>]*)>([\s\S]*?)<\/details>/.exec(row);
      assert.ok(fold, 'the row holds a details element');
      assert.ok(!/\bopen\b/.test(fold[1]), 'the fold is closed');
      assert.match(fold[2], /^<summary>About<\/summary>/);
    }
    const fold = /<details[^>]*>([\s\S]*?)<\/details>/.exec(rowOf(comps, '>rtk<'))[1];
    for (const [label, value] of [['What it is', RTK_INFO.description], ['Why the harness uses it', RTK_INFO.rationale], ['What it changes', RTK_INFO.effect]]) {
      assert.ok(text(fold).includes(`${label} ${value}`), `${label} sits inside the fold`);
    }
  });
});

// DH-1752: nothing is hidden: no Setup table sits in a fixed-height box, every table turns into cards on a narrow window,
// the delegations fold behind their count, and an update lookup that needs sign-in says how to check by hand.
const SIGN_IN = { url: 'https://github.com/acme/hb', entry: { checkedAt: '2026-12-08T07:05:00.000Z', result: { reason: 'needs sign-in (a private repository or no access)' } } };
test('nothing hidden case: no fixed height, a narrow card rule on every table, folded delegations and the hand check for a lookup that needs sign-in', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  await withPage(t, [shop], async ({ at }) => {
    const page = (await settled(at('/p/shop/setup'))).body;
    const body = main(page);
    const css = page.slice(page.indexOf('<style>'), page.indexOf('</style>'));
    const style = css.slice(css.indexOf('.setup{'));
    assert.ok(!/max-height/.test(style), 'no Setup rule sets a fixed height');
    assert.ok(!body.includes('setup-table-wrap tall'), 'no tall wrapper');
    assert.match(style, /\.setup-table-wrap\{[^}]*container-type:inline-size/, 'every table wrapper is a size container');
    assert.match(style, /@container \(max-width:\d+px\)\{[^@]*table\.setup-table thead\{display:none\}/, 'a narrow wrapper hides the header row');
    assert.match(style, /@container \(max-width:\d+px\)\{[^@]*table\.setup-table td\{[^}]*display:block/, 'and shows each cell as a line of a card');
    const tables = body.match(/<table/g) ?? [];
    assert.ok(tables.length >= 8, `the page has its tables: ${tables.length}`);
    assert.equal((body.match(/<div class="setup-table-wrap[^"]*"><table class="setup-table">/g) ?? []).length, tables.length, 'every table sits in a wrapper the card rule reads');
    assert.ok(!body.includes('<td>'), 'every cell carries its column label for the card');
    const roles = partOf(body, 'roles');
    assert.match(roles, /<details class="setup-fold"><summary>Delegations <span class="badge">2<\/span><\/summary><div class="setup-table-wrap/, 'the delegations fold, closed, behind their count');
    const update = text(/<dt>Updates on GitHub<\/dt><dd>([\s\S]*?)<\/dd>/.exec(partOf(body, 'release'))?.[1] ?? '');
    assert.equal(update, 'unavailable The hb source repository could not be read without sign-in; to check by hand, run git ls-remote https://github.com/acme/hb HEAD where you are signed in to GitHub. checked 8 Dec 2026, 07:05 UTC');
  }, { updates: async () => SIGN_IN });
});

// DH-1752: every date on the page reads like "1 Dec 2026, 18:00 UTC", never as an ISO date.
test('dates case: the page text holds no YYYY-MM-DD date, and the fixture reset reads 1 Dec 2026, 18:00 UTC', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  await withPage(t, [shop], async ({ at }) => {
    const body = main((await settled(at('/p/shop/setup'))).body);
    assert.doesNotMatch(text(body), /\d{4}-\d{2}-\d{2}/);
    assert.match(text(partOf(body, 'accounts')), /resets 1 Dec 2026, 18:00 UTC/);
    assert.match(text(sourcesOf(body, 'Release and builder')), /hb doctor --json, read at \d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d UTC/);
  }, { updates: async () => SIGN_IN });
});

// DH-1752: the How your work runs part, over a release that holds provider profiles and a run journal whose newest
// profile line names claude-subscription, while the roster's default claude-api has no key in the UI process.
const SUBSCRIPTION = { provider: 'claude', model: 'opus', effort: 'high' };
const PROVIDER_PROFILES = { runtime: 'profile-selection', profiles: [
  { id: 'claude-api', models: { 'hornbook-task': { implement: SUBSCRIPTION } } },
  { id: 'claude-subscription', models: { 'hornbook-task': { implement: SUBSCRIPTION, review: SUBSCRIPTION, fix: SUBSCRIPTION }, 'hornbook-groom': { draft: SUBSCRIPTION }, 'hornbook-adjudicate': { propose: SUBSCRIPTION } } },
] };
const subscriptionDoctor = (name) => ({ ...doctorOf(name), profiles: { status: 'ok', release: 'rel-shop-7', selectable: true, default: 'claude-api', allowed: ['claude-api', 'claude-subscription'], profiles: [
  { id: 'claude-api', default: true, routes: [{ provider: 'claude', mode: 'api-key', reference: 'HARBOR_CLAUDE_API_KEY', state: 'unavailable', detail: 'HARBOR_CLAUDE_API_KEY is not set', reset: null }] },
  { id: 'claude-subscription', default: false, routes: [{ provider: 'claude', mode: 'config-dir', reference: '/home/x/.claude-work', state: 'ready', detail: 'signed in', reset: null }] },
] } });

test('a signed-in account without an identity needs a profile check, not another login', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  writeJson(statePath(shop, 'releases', RELEASES.shop.id, 'provider-profiles.json'), PROVIDER_PROFILES);
  fs.writeFileSync(statePath(shop, 'runs.jsonl'), JSON.stringify({ run: 'r1', workflow: 'hornbook-task', profile: { id: 'claude-subscription' } }) + '\n');
  const doctor = async (p) => {
    const report = subscriptionDoctor(p.name);
    Object.assign(report.profiles.profiles[1].routes[0], { state: 'unavailable', detail: 'signed in, but hb cannot confirm the account' });
    return report;
  };
  await withPage(t, [shop], async ({ at }) => {
    const body = main((await settled(at('/p/shop/setup'))).body);
    const row = text(rowOf(partOf(body, 'profiles'), '/home/x/.claude-work'));
    assert.match(row, /cannot confirm the account/);
    assert.doesNotMatch(row, /signed out/);
    const repairs = topOf(body).entries.join(' ');
    assert.match(repairs, /cannot confirm.*preflight/);
    assert.doesNotMatch(repairs, /signed out|claude auth login/);
    assert.match(text(rowOf(partOf(body, 'work'), '<strong>Building</strong>')), /problem/);
  }, { doctor });
});

test('problems case: the list at the top names the default that cannot run with its key, says runs use claude-subscription and shows each job on it', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  writeJson(statePath(shop, 'releases', RELEASES.shop.id, 'provider-profiles.json'), PROVIDER_PROFILES);
  const line = (run, profile) => JSON.stringify({ run, workflow: 'hornbook-task', ...(profile && { profile: { id: profile } }), at: '2026-12-09T10:00:00.000Z' });
  fs.writeFileSync(statePath(shop, 'runs.jsonl'), `${[line('r1', 'claude-api'), line('r2', 'claude-subscription'), line('r3'), 'not json'].join('\n')}\n`);
  await withPage(t, [shop], async ({ at }) => {
    const body = main((await settled(at('/p/shop/setup'))).body);
    const work = partOf(body, 'work');
    assert.deepEqual(topOf(body), { line: '1 thing needs repair hb doctor gave 1 warning; the command prints it.', entries: [
      'The default profile claude-api cannot run: its key HARBOR_CLAUDE_API_KEY is not set. Runs use claude-subscription. A person: to run on claude-api, set HARBOR_CLAUDE_API_KEY where hb runs.'] });
    assert.ok(!work.includes('cannot run'), 'the part does not say it again');
    assert.match(text(work), /Runs use the profile claude-subscription, named by the newest run in the run journal\./);
    assert.equal(text(rowOf(work, '<strong>Building</strong>')), 'Building claude opus high claude account /home/x/.claude-work ready');
    assert.equal(text(rowOf(work, '<strong>Grooming</strong>')), 'Grooming claude opus high claude account /home/x/.claude-work ready');
    assert.match(text(partOf(body, 'models')), /Every step, from the profile claude-subscription/);
    const profiles = partOf(body, 'profiles');
    assert.match(text(rowOf(profiles, '/home/x/.claude-work')), /^claude-subscription Used by recent runs CLI sign-in/);
    assert.match(text(rowOf(profiles, 'HARBOR_CLAUDE_API_KEY')), /^claude-api Default API key/);
  }, { doctor: async (p) => subscriptionDoctor(p.name) });
});

// DH-1370: a read the test settles by hand; the page must not wait for it. `signal` is the stop signal it was given.
function deferredDoctor() {
  const d = { calls: 0 };
  d.read = (project, opts) => { d.calls += 1; d.signal = opts?.signal; return new Promise((resolve, reject) => Object.assign(d, { resolve, reject })); };
  return d;
}
// A task-script reader that hands `start` and `brief` to their own readers.
const taskOf = (start, brief) => (project, args, opts) => (args[0] === 'start' ? start : brief).read(project, opts);
// One event-loop turn: every promise the settled doctor read chains has run by then.
const turn = () => new Promise((r) => setImmediate(r));
const REFRESH_TAG = '<meta http-equiv="refresh"';

test('pending doctor case: the view answers before hb doctor settles, notes each doctor place as being computed and refreshes itself, then shows the doctor values', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  const doctor = deferredDoctor();
  await withPage(t, [shop], async ({ at }) => {
    // The roles part is shown once the task script's reads settle, while the doctor places stay pending.
    const pending = await settled(at('/p/shop/setup'), (b) => !partOf(main(b), 'roles').includes('being computed'));
    assert.equal(pending.status, 200);
    const body = main(pending.body);
    assert.match(text(partOf(body, 'release')), /Release version 1\.4\.0/);
    assert.equal(text(rowOf(partOf(body, 'roles'), '<strong>owner</strong></td>')), 'owner human:robert');
    for (const id of ['work', 'accounts', 'profiles', 'release', 'components']) assert.match(text(partOf(body, id)), /being computed/, `the ${id} part notes the doctor part is being computed`);
    assert.match(text(sourcesOf(body, 'Models')), /hb doctor --json \(being computed\)/, 'the Models row of the fold notes the doctor read is being computed');
    assert.ok(body.includes(REFRESH_TAG), 'the pending view refreshes itself');
    assert.equal(topOf(body).line, 'Not known yet whether anything needs repair: hb doctor is still being read.');
    assert.equal(text(rowOf(partOf(body, 'components'), '>rtk<')), `rtk About ${ABOUT_RTK} tool 1.3.0 being computed being computed being computed`);
    for (const value of ['signed in', 'signed out', 'rel-shop-6', '0.12.301', 'resets', 'claude: hook current']) assert.ok(!body.includes(value), `no doctor value is shown while it is pending (${value})`);

    doctor.resolve(doctorOf('shop'));
    await turn();
    const done = main((await settled(at('/p/shop/setup'))).body);
    assert.match(text(partOf(done, 'release')), /Previous release rel-shop-6 hb reading it now 0\.12\.301/);
    assert.equal(text(rowOf(partOf(done, 'components'), '>rtk<')), `rtk About ${ABOUT_RTK} tool 1.3.0 true claude: hook current 1.3.0, codex: hook installed —`);
    const accounts = partOf(done, 'accounts');
    assert.equal(text(rowOf(accounts, '<strong>claude</strong>')), 'claude the usual sign-in signed in none left; resets 1 Dec 2026, 18:00 UTC');
    assert.equal(text(rowOf(accounts, '<strong>codex</strong>')), 'codex the usual sign-in signed out no recent limit reading');
    assert.equal(text(rowOf(accounts, 'DEEPSEEK_API_KEY')), 'DEEPSEEK_API_KEY profile thrifty not set, not used');
    assert.match(text(partOf(done, 'profiles')), /Allowed: steady \(default\) thrifty/);
    assert.equal(text(rowOf(partOf(done, 'work'), '<strong>Building</strong>')), 'Building claude opus high claude account ready');
    assert.ok(!done.includes(REFRESH_TAG), 'a settled view does not refresh itself');
    assert.ok(!done.includes('being computed'), 'nothing is being computed once the doctor settles');
    assert.equal(doctor.calls, 1, 'the doctor is read once');
  }, { doctor: doctor.read });
});

// DH-1686: the places that wait for the health check show the sliding bar, a clock from the doctor read's start and the
// countdown to the next look; the page clock is injected, so the clock reads 42s.
test('pending doctor places: the top line and each place that waits for hb doctor show the sliding bar, the clock and the countdown', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  const doctor = deferredDoctor();
  const clock = { at: Date.parse('2026-12-10T09:00:00Z') };
  await withPage(t, [shop], async ({ at }) => {
    await until(() => doctor.calls === 1, 'the doctor read the page starts', 30000);
    clock.at += 42_000;
    const body = main((await get(at('/p/shop/setup'))).body);
    const places = body.match(/<div class="waiting" role="status">[\s\S]*?<\/div>/g) ?? [];
    const sign = /^<div class="waiting" role="status"><span class="waiting-bar" aria-hidden="true"><\/span><p class="note">[^<]*: <time class="ticking" datetime="2026-12-10T09:00:00\.000Z">42 s<\/time> so far; this page looks again in <time class="countdown" datetime="PT5S">5 s<\/time>\.<\/p><\/div>$/;
    assert.match(places[0] ?? '', /Some parts are still being computed/, `the top line comes first: ${body}`);
    for (const place of places) assert.match(place, sign, 'the sliding bar, the clock from the read\'s start and the countdown');
    assert.match(partOf(body, 'profiles'), /<p class="part-def">[^<]*<\/p><div class="waiting"[^>]*>[\s\S]*?hb doctor is being computed/, 'the Run profiles place');
    assert.ok(body.includes(REFRESH_TAG), 'the page still reloads every 5 seconds');
    doctor.resolve(doctorOf('shop'));
    await turn();
    assert.ok(!main((await settled(at('/p/shop/setup'))).body).includes('class="waiting"'), 'a settled view shows no waiting place');
  }, { doctor: doctor.read }, { now: () => new Date(clock.at) });
});

test('failed doctor case: a doctor read that fails is named in each part that uses it, the refresh stops and the other parts render', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  const doctor = deferredDoctor();
  await withPage(t, [shop], async ({ at }) => {
    const pending = await get(at('/p/shop/setup'));
    assert.ok(pending.body.includes(REFRESH_TAG));
    doctor.reject(new Error('doctor exploded\nhb doctor stopped: no Archon home'));
    await turn();
    const body = main((await settled(at('/p/shop/setup'))).body);
    for (const id of ['work', 'accounts', 'models', 'profiles', 'release', 'components']) {
      assert.match(text(partOf(body, id)), /hb doctor --json cannot be read: hb doctor stopped: no Archon home/, `the ${id} part names the failed doctor read`);
    }
    assert.ok(!body.includes(REFRESH_TAG), 'a failed doctor read stops the refresh');
    assert.deepEqual(topOf(body), { line: 'Not known whether anything needs repair: hb doctor could not be read.', entries: [] });
    assert.ok(!body.includes('being computed'));
    assert.match(text(partOf(body, 'release')), /Release version 1\.4\.0/);
    assert.equal(text(rowOf(partOf(body, 'roles'), '<strong>owner</strong></td>')), 'owner human:robert');
    assert.match(text(rowOf(partOf(body, 'models'), '<strong>implement</strong>')), /^hornbook-task implement claude opus high$/);
    assert.equal(doctor.calls, 1);
  }, { doctor: doctor.read });
});

// DH-1415: role holders and settings the stub task script reports for `start` and `brief`.
const START = { named: { owner: ['human:robert'], po: ['human:robert'], coordinator: ['claude:coord'], implementer: ['pool:agents'] } };
const BRIEF = { settings: { admission: { value: 'declared', source: 'stored' }, pumpConfirm: { value: false, source: 'stored' } }, delegations: [] };
// Readers that answer at once and count their calls; `fail` makes the doctor read fail.
function counting(state = { doctor: 0, start: 0, brief: 0, fail: false }) {
  state.reads = [];
  const settle = (value) => { const read = Promise.resolve(value); state.reads.push(read.catch(() => {})); return read; };
  return {
    state,
    readers: {
      doctor: (project) => { state.doctor += 1; return settle(state.fail ? Promise.reject(new Error('doctor failed on purpose')) : doctorOf(project.name)); },
      task: (project, args) => { state[args[0]] += 1; return settle(args[0] === 'start' ? START : BRIEF); },
    },
  };
}

test('first screen case: the Setup view answers at once from the release record, the manifest and hb.json while start, brief and doctor are being computed', async (t) => {
  const shop = project('shop', { release: RELEASES.shop, manifest: { jev: true, providers: { pi: { keys: { google: 'GEMINI_API_KEY' } } } } });
  const [doctor, start, brief] = [deferredDoctor(), deferredDoctor(), deferredDoctor()];
  await withPage(t, [shop], async ({ at }) => {
    // DH-2640: the three reads never settle during the request, so a page that waited for them fails at any limit; this
    // one only ends such a hang, and is long enough for a busy computer.
    const first = await get(at('/p/shop/setup'), { signal: AbortSignal.timeout(60_000) });
    assert.equal(first.status, 200);
    const body = main(first.body);
    assert.match(text(partOf(body, 'release')), /^Release and builder .*Active release rel-shop-7 Release version 1\.4\.0 Built by hb 0\.12\.300 /);
    assert.equal(text(rowOf(partOf(body, 'components'), '>rtk<')), `rtk About ${ABOUT_RTK} tool 1.3.0 being computed being computed being computed`);
    assert.equal(text(rowOf(partOf(body, 'accounts'), 'GEMINI_API_KEY')), 'GEMINI_API_KEY pi (google) present');
    const models = partOf(body, 'models');
    assert.match(text(rowOf(models, '<strong>implement</strong>')), /^hornbook-task implement claude opus high$/);
    const settings = partOf(body, 'settings');
    assert.equal(text(rowOf(settings, '<strong>Jev mode</strong>')), 'Jev mode jev on harness.json');
    assert.match(text(rowOf(settings, '<strong>Builds at the same time</strong>')), /^Builds at the same time parallel\.max 5 the ledger's hb\.json at [0-9a-f]{12}$/);
    assert.equal(text(rowOf(settings, '<strong>Check before new work starts</strong>')), 'Check before new work starts admission being computed the task script brief --json');
    assert.equal(text(rowOf(settings, '<strong>Pump confirms rejected findings</strong>')), 'Pump confirms rejected findings pumpConfirm being computed the task script brief --json');
    const roles = partOf(body, 'roles');
    assert.match(text(roles), /being computed/, 'the roles part says it is being computed');
    assert.ok(!roles.includes('human:robert'), 'no role holder is shown before start settles');
    assert.ok(body.includes(REFRESH_TAG), 'the first screen refreshes itself');
  }, { doctor: doctor.read, task: taskOf(start, brief) });
});

test('start reads case: the page starts the doctor, start and brief reads when it starts, and the first visit after they settle is complete', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  const { state, readers } = counting();
  await withPage(t, [shop], async ({ at }) => {
    assert.deepEqual([state.doctor, state.start, state.brief], [1, 1, 1], 'each read starts with the page, before any request');
    await Promise.all(state.reads);
    await turn();
    const body = main((await get(at('/p/shop/setup'))).body);
    assert.ok(!body.includes('being computed'), 'nothing is being computed on the first visit');
    assert.ok(!body.includes(REFRESH_TAG), 'the first visit does not refresh itself');
    assert.equal(text(rowOf(partOf(body, 'roles'), '<strong>owner</strong></td>')), 'owner human:robert');
    assert.match(text(partOf(body, 'release')), /Previous release rel-shop-6/);
    assert.deepEqual([state.doctor, state.start, state.brief], [1, 1, 1], 'the visit starts no read again');
  }, readers);
});

// Starts the page over one project, reads its Setup view's first answer and its settled answer, and stops the page.
async function startOnce(t, dir, readers) {
  let first, done;
  await withPage(t, [dir], async ({ at }) => {
    first = main((await get(at('/p/shop/setup'))).body);
    done = main((await settled(at('/p/shop/setup'))).body);
  }, readers);
  return { first, done };
}
const stored = (dir) => statePath(dir, 'ui-doctor.json');

test('doctor cache case: a restart reuses the stored doctor result, names when it was read and stores no key value', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  const { state, readers } = counting();
  await startOnce(t, shop, readers);
  assert.equal(state.doctor, 1);
  const kept = readJson(stored(shop));
  assert.ok(!fs.readFileSync(stored(shop), 'utf8').includes(SENTINEL), 'the stored file holds no key value');
  assert.match(HARNESS_GITIGNORE, /^ui-doctor\.json$/m, 'a project state folder ignores the stored doctor result, so the checkout stays clean');
  const { first } = await startOnce(t, shop, counting(state).readers);
  assert.equal(state.doctor, 1, 'the restart reads no doctor');
  for (const id of ['work', 'release', 'components', 'accounts', 'profiles']) assert.ok(!text(partOf(first, id)).includes('being computed'), `the ${id} part has its doctor places at once`);
  assert.match(text(partOf(first, 'release')), /Previous release rel-shop-6 hb reading it now 0\.12\.301/);
  assert.match(text(rowOf(partOf(first, 'accounts'), '<strong>claude</strong>')), /^claude the usual sign-in signed in none left/);
  assert.ok(text(sourcesOf(first, 'Release and builder')).includes(`hb doctor --json, read at ${dateText(kept.at)} UTC`), 'the view names when the doctor was read');
});

test('cache bounds case: a changed lock file or release record, an old entry and a failed read each make the next start read doctor again', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  const { state, readers } = counting();
  const start = () => startOnce(t, shop, counting(state).readers);
  await startOnce(t, shop, readers);
  await start();
  assert.equal(state.doctor, 1, 'control: an unchanged key and a young entry are reused');
  fs.writeFileSync(lockPath(shop), `${JSON.stringify({ changed: 1 })}\n`);
  await start();
  assert.equal(state.doctor, 2, 'a changed lock file reads doctor again');
  const release = statePath(shop, 'releases', RELEASES.shop.id, 'release.json');
  writeJson(release, { ...readJson(release), version: '1.4.1' });
  await start();
  assert.equal(state.doctor, 3, 'a changed release record reads doctor again');
  writeJson(stored(shop), { ...readJson(stored(shop)), at: new Date(Date.now() - 16 * 60 * 1000).toISOString() });
  await start();
  assert.equal(state.doctor, 4, 'an entry older than 15 minutes reads doctor again');
  await start();
  assert.equal(state.doctor, 4, 'control: the fresh entry is reused');
  const before = fs.readFileSync(stored(shop), 'utf8');
  fs.writeFileSync(lockPath(shop), `${JSON.stringify({ changed: 2 })}\n`);
  state.fail = true;
  const failed = await start();
  assert.equal(state.doctor, 5);
  assert.match(text(partOf(failed.done, 'release')), /hb doctor --json cannot be read: doctor failed on purpose/);
  assert.equal(fs.readFileSync(stored(shop), 'utf8'), before, 'a failed read stores nothing');
  state.fail = false;
  const after = await start();
  assert.equal(state.doctor, 6, 'the start after a failed read reads doctor again');
  assert.match(text(partOf(after.done, 'release')), /Previous release rel-shop-6/);
});

// DH-1562: a profiled release whose routes are of every kind, with the sentinel in route and profile fields the view
// must never read. The doctor said ANTHROPIC_WORK_KEY was set, but the UI process has no such variable.
const LONG_DIR = '/home/x/.claude-accounts/work-account-with-a-rather-long-folder-name-for-wrapping';
const ROUTES = [
  { id: 'work', default: true, email: SENTINEL, routes: [
    { provider: 'claude', mode: 'config-dir', reference: LONG_DIR, state: 'ready', detail: 'signed in', reset: '2026-12-05T20:00:00.000Z', token: SENTINEL, account: SENTINEL },
    { provider: 'codex', mode: 'config-dir', reference: '/home/x/.codex-work', state: 'unavailable', detail: 'signed out', reset: null, email: SENTINEL },
  ] },
  { id: 'spare', default: false, routes: [
    { provider: 'claude', mode: 'api-key', reference: 'ANTHROPIC_WORK_KEY', state: 'ready', detail: 'ANTHROPIC_WORK_KEY is set; configuration only', reset: null, token: SENTINEL },
    { provider: 'pi', mode: 'api-key', reference: 'GEMINI_API_KEY', vendor: 'google', state: 'ready', detail: 'GEMINI_API_KEY is set; configuration only', reset: null },
  ] },
  { id: 'lab', default: false, routes: [
    { provider: 'claude', mode: 'config-dir', reference: '/home/x/.claude-lab', state: 'unknown', detail: 'the claude probe did not answer', reset: null },
    { provider: 'pi', mode: 'keyless', reference: 'ollama', state: 'ready', detail: 'keyless vendor; the pi command answers', reset: null },
  ] },
];
const routesDoctor = (name, profiles = {}) => ({ ...doctorOf(name), profiles: { status: 'ok', release: 'rel-shop-7', selectable: true, default: 'work', allowed: ['work', 'spare', 'lab'], token: SENTINEL, profiles: ROUTES, ...profiles } });
// DH-1752: the profile routes sit in the Run profiles part.
const authOf = (body) => partOf(body, 'profiles');
const bodyRows = (html) => (/<tbody>([\s\S]*?)<\/tbody>/.exec(html)?.[1] ?? '').split('</tr>').filter((r) => r.includes('<tr>'));
// DoD 3: the sentinel is in no response body, captured log line or stored doctor file.
function assertHidden(bodies, out, dirs) {
  for (const body of bodies) assert.ok(!body.includes(SENTINEL), 'no response body holds the sentinel');
  assert.ok(![...out.said, ...out.noted].some((line) => line.includes(SENTINEL)), 'no captured log line holds the sentinel');
  for (const dir of dirs) if (fs.existsSync(stored(dir))) assert.ok(!fs.readFileSync(stored(dir), 'utf8').includes(SENTINEL), 'the stored doctor file holds no sentinel');
}

test('authentication case: one row per profile route with its type, reference and readiness under Run profiles, the default named on the default profile only', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  await withPage(t, [shop], async ({ at, out }) => {
    const res = await settled(at('/p/shop/setup'));
    const auth = authOf(main(res.body));
    const rows = bodyRows(auth).map(text);
    assert.deepEqual(rows, [
      `work Default CLI sign-in claude ${LONG_DIR} signed in resets 5 Dec 2026, 20:00 UTC`,
      'work Default CLI sign-in codex /home/x/.codex-work signed out',
      'spare API key claude ANTHROPIC_WORK_KEY key not found',
      'spare API key pi google GEMINI_API_KEY key found Pi runtime not probed',
      'lab CLI sign-in claude /home/x/.claude-lab unknown the claude probe did not answer',
      'lab Keyless pi ollama Pi runtime ready',
    ], 'one row per route: profile, type, reference and readiness; an API key is read from the environment hb ui was started in, not from the stored doctor state');
    // DH-1930: the hover on a key's label says where hb ui looked and what a missing key means for runs.
    const missing = /<span class="state" title="([^"]*)">key not found<\/span>/.exec(rowOf(auth, 'ANTHROPIC_WORK_KEY'))?.[1] ?? '';
    for (const words of ['ANTHROPIC_WORK_KEY', 'the environment hb ui was started in', 'refused before Archon starts']) assert.ok(missing.includes(words), `the key not found title says "${words}": ${missing}`);
    assert.match(rowOf(auth, '/home/x/.codex-work'), /<span class="state bad">signed out</, 'an account of the profile in use is needed now, so its sign stays amber');
    const found = /<span class="state ok" title="([^"]*)">key found<\/span>/.exec(rowOf(auth, 'GEMINI_API_KEY'))?.[1] ?? '';
    assert.ok(found.includes('GEMINI_API_KEY') && found.includes('does not prove API access'), `the key found title says its presence does not prove API access: ${found}`);
    assert.equal(auth.split('>Default</span>').length - 1, 2, 'the label sits only on the default profile\'s rows');
    assert.ok(!auth.includes('Used by recent runs'), 'with no run journal no profile is marked as the one recent runs use');
    for (const note of MOVED_NOTES) assert.ok(!text(main(res.body)).includes(note), `DH-1834: the manual, not the page, says "${note}"`);
    assert.ok(text(auth).includes('Next ready fallback: none. Skipped: spare (unavailable), lab (unverified).'), 'DH-1565: the block names no ready fallback and why each profile after the default was skipped');
    for (const word of ['subscription', 'fall back', 'falls back']) assert.ok(!text(auth).toLowerCase().includes(word), `the part never says "${word}"`);
    assert.ok(auth.includes('<div class="setup-table-wrap auth"><table class="setup-table">'), 'the block is a Setup table');
    assert.ok(rowOf(auth, LONG_DIR).includes(`<code class="route-ref">${LONG_DIR}</code>`), 'the reference is wrappable code');
    assertHidden([res.body, (await get(at('/p/shop/help'))).body], out, [shop]);
  }, { doctor: async (p) => routesDoctor(p.name) });
});

test('no roster case: no profiles name the conventional route, an unavailable roster its reason, and a manifest-only profile is told apart from the default', async (t) => {
  const manifest = { providerProfiles: { profiles: { work: { modelSet: 'mixed' }, nightly: { modelSet: 'mixed' } }, allowed: ['work', 'nightly'] } };
  const dirs = { bare: project('bare', { release: RELEASES.lab }), down: project('down', { release: RELEASES.shop }),
    extra: project('extra', { release: RELEASES.shop, manifest }), roster: project('roster', { release: RELEASES.shop }) };
  const doctors = {
    bare: doctorOf('lab'),
    down: { ...doctorOf('shop'), profiles: { status: 'unavailable', release: 'rel-shop-7', reason: 'release rel-shop-7 does not match its content hash', token: SENTINEL } },
    extra: routesDoctor('shop', { allowed: ['work'], profiles: [ROUTES[0]] }),
    roster: routesDoctor('shop', { selectable: false }),
  };
  await withPage(t, Object.values(dirs), async ({ at, out }) => {
    const bodies = [];
    const accountsOf = async (name) => { const res = await settled(at(`/p/${name}/setup`)); bodies.push(res.body); return main(res.body); };
    const bare = authOf(await accountsOf('bare'));
    assert.match(text(bare), /No provider profile roster: runs use the release's own mapping and the accounts and keys under Accounts and keys\./);
    assert.ok(!bare.includes('<table'), 'no authentication table without a roster');
    assert.match(text(authOf(await accountsOf('down'))), /Provider profiles unavailable: release rel-shop-7 does not match its content hash/);
    const extra = text(authOf(await accountsOf('extra')));
    assert.match(extra, /In the manifest, not in the active release: nightly\b/);
    assert.ok(!/not in the active release: [^.]*\bwork\b/.test(extra), 'the verified default is not listed as manifest-only');
    assert.match(extra, /work Default CLI sign-in/);
    const roster = authOf(await accountsOf('roster'));
    assert.match(text(roster), /This release's profiles are a roster only: runs use the release's own mapping and the accounts and keys under Accounts and keys\./);
    assert.ok(!roster.includes('>Default</span>'), 'a roster-only release names no default');
    assert.equal(bodyRows(roster).length, 6, 'its routes are still listed');
    assert.ok(!roster.includes('Next ready fallback'), 'DH-1565: a roster-only release names no fallback');
    assertHidden(bodies, out, Object.values(dirs));
  }, { doctor: async (p) => doctors[p.name] });
});

test('redaction and cache case: only the plain route fields are stored, and a stored result of the earlier shape is read again while a current one is reused', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  const calls = { doctor: 0 };
  const readers = { doctor: async (p) => { calls.doctor += 1; return routesDoctor(p.name); } };
  const logs = [];
  const startLogged = async () => {
    let page;
    await withPage(t, [shop], async ({ at, out }) => { page = (await settled(at('/p/shop/setup'))).body; logs.push(out); }, readers);
    return page;
  };
  const first = await startLogged();
  assert.equal(calls.doctor, 1);
  const kept = readJson(stored(shop));
  const profiles = kept.result.profiles;
  assert.deepEqual(Object.keys(profiles.profiles[0]).sort(), ['default', 'id', 'routes'], 'a profile keeps only its id, default and routes');
  assert.deepEqual(Object.keys(profiles.profiles[0].routes[0]).sort(), ['detail', 'mode', 'provider', 'reference', 'reset', 'state'], 'a route keeps only its plain fields');
  assert.deepEqual(Object.keys(profiles.profiles[1].routes[1]).sort(), ['detail', 'mode', 'provider', 'reference', 'state', 'vendor'], 'a Pi route keeps its vendor; an unknown (null) reset is not kept');
  const second = await startLogged();
  assert.equal(calls.doctor, 1, 'control: a current stored entry is reused');
  assert.equal(text(bodyRows(authOf(main(second)))[0]), `work Default CLI sign-in claude ${LONG_DIR} signed in resets 5 Dec 2026, 20:00 UTC`, 'the reused entry shows the routes');
  const old = { ...kept, result: { ...kept.result, profiles: { ...profiles, profiles: profiles.profiles.map((p) => ({ id: p.id, routes: p.routes.map((r) => ({ mode: r.mode, reference: r.reference })) })) } } };
  writeJson(stored(shop), old);
  await startLogged();
  assert.equal(calls.doctor, 2, 'a stored result whose routes lack state is read again');
  await startLogged();
  assert.equal(calls.doctor, 2, 'the entry stored after it is reused');
  // DH-2883: the steps doctor gave are kept as plain values and its warnings only as a count.
  const { warnings, nextSteps } = readJson(stored(shop)).result;
  assert.deepEqual([warnings, nextSteps], [1, []]);
  const { nextSteps: gone, ...older } = readJson(stored(shop)).result;
  writeJson(stored(shop), { ...readJson(stored(shop)), result: older });
  assert.doesNotMatch(topOf(main(await startLogged())).line, /Not known/);
  assert.equal(calls.doctor, 3, 'a stored result without the steps is of the earlier shape and is read again');
  for (const out of logs) assertHidden([first, second], out, [shop]);
});

// DH-2883: what the project's work needs now carries an amber sign and stands in the list at the top; anything else does not.
const TOOL_STEP = (id, what, actor, doing) => ({ id, what, why: 'a reason', actor, step: doing, check: 'a check' });
const signedInDoctor = (extra) => ({ ...doctorOf('shop'), components: doctorOf('shop').components.map((c) => (c.id === 'archon' ? { ...c, authenticated: 'codex true, claude true' } : c)), ...extra });

test('keys case: a needed key only a step outside the five jobs uses is amber and in the list; an unused one and one set after doctor was read are neither', async (t) => {
  const key = (name) => ({ provider: 'pi', model: 'x/y', effort: 'high', key: name });
  const release = { ...RELEASES.shop, archon: { ...RELEASES.shop.archon, models: { ...RELEASES.shop.archon.models, 'hornbook-retro': { report: key('NEEDED_KEY'), check: key('LATER_KEY') } } } };
  const shop = project('shop', { release, manifest: { providers: { pi: { keys: { mistral: 'UNUSED_KEY' } } } } });
  const doctor = deferredDoctor();
  const env = {};
  const keyRow = (body, name) => rowOf(partOf(body, 'accounts'), name);
  await withPage(t, [shop], async ({ at }) => {
    const pending = main((await get(at('/p/shop/setup'))).body);
    for (const name of ['NEEDED_KEY', 'LATER_KEY', 'UNUSED_KEY']) assert.match(keyRow(pending, name), /<span class="state">not set, need not known yet</, 'grey while doctor is being read');
    const steps = ['NEEDED_KEY', 'LATER_KEY', 'UNUSED_KEY'].map((name) => TOOL_STEP(`${name}-key`, `${name} is not set`, 'person', `set ${name}`));
    doctor.resolve(signedInDoctor({ nextSteps: steps }));
    await turn();
  }, { doctor: doctor.read, env });
  // The stored result still has a step for each; the page now runs where one of them is set.
  await withPage(t, [shop], async ({ at }) => {
    const body = main((await settled(at('/p/shop/setup'))).body);
    assert.match(keyRow(body, 'NEEDED_KEY'), /<span class="state bad">not set</);
    assert.equal(text(keyRow(body, 'NEEDED_KEY')), 'NEEDED_KEY the step hornbook-retro.report not set');
    assert.match(keyRow(body, 'UNUSED_KEY'), /<span class="state">not set, not used</);
    assert.equal(text(keyRow(body, 'UNUSED_KEY')), 'UNUSED_KEY pi (mistral) not set, not used', 'it says who would need it');
    assert.match(keyRow(body, 'LATER_KEY'), /present/);
    assert.deepEqual(topOf(body).entries, ['The step hornbook-retro.report cannot run: the key NEEDED_KEY is not set. A person: set NEEDED_KEY where hb runs.']);
  }, { doctor: () => Promise.reject(new Error('the stored result is reused')), env: { LATER_KEY: 'x' } });
});

test('component signs case: a tool on another version than the pinned one and a hook that waits for trust carry the words of the top list; a component in order carries no sign', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  const version = 'the Claude Code user hook runs rtk 1.2.0, not the pinned 1.3.0';
  const doctor = async () => signedInDoctor({ nextSteps: [TOOL_STEP('claude-rtk-version', version, 'person', 'hb tools --global')], rtk: { codexHook: 'project hook (needs /hooks trust)', hookVersion: '1.3.0', pin: '1.3.0' } });
  await withPage(t, [shop], async ({ at }) => {
    const body = main((await settled(at('/p/shop/setup'))).body);
    const signs = (id) => [...rowOf(partOf(body, 'components'), `<strong>${id}</strong>`).matchAll(/<span class="to-repair">([\s\S]*?)<\/span>/g)].map((m) => text(m[1]));
    assert.deepEqual(signs('rtk'), [`T${version.slice(1)}`, "The project's Codex hook for RTK waits for a person's trust"]);
    const { line, entries } = topOf(body);
    assert.match(line, /^2 things need repair /);
    for (const sign of signs('rtk')) assert.equal(entries.filter((e) => e.startsWith(`${sign}.`)).length, 1, sign);
    for (const id of ['archon', 'egm', 'policy']) assert.deepEqual(signs(id), [], `${id} is in order`);
  }, { doctor });
});

test('stop case: stopping the page aborts the doctor, start and brief reads it gave its stop signal and does not wait for them', async (t) => {
  const shop = project('shop', { release: RELEASES.shop });
  const [doctor, start, brief] = [deferredDoctor(), deferredDoctor(), deferredDoctor()];
  const out = output();
  const signals = new EventEmitter();
  const done = startUi(t, [shop], optionsFor(boxFor('setup'), out, { signals, extra: { setup: { doctor: doctor.read, task: taskOf(start, brief), env: {} } } }));
  const url = await pageUrl(out);
  // A visit makes even a page that starts no read at start call the readers; one that waits for them is cut off.
  await get(new URL('/p/shop/setup', url), { signal: AbortSignal.timeout(1000) }).catch(() => null);
  signals.emit('SIGINT');
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, 5000, 'late'); });
  assert.equal(await Promise.race([done, late]), 0, 'the page stops within 5 s');
  clearTimeout(timer);
  for (const [name, read] of Object.entries({ doctor, start, brief })) assert.equal(read.signal?.aborted, true, `the ${name} read's signal is aborted`);
});

test('Setup sections rely on the shared scroll padding alone', () => {
  const parts = styleRules().filter(({ sel }) => sel.includes('.setup-part'));
  assert.ok(parts.length);
  for (const { decl } of parts) assert.doesNotMatch(decl, /scroll-margin-top\s*:/);
});

// DH-2181: the code beside hb's version is named a fingerprint, and the row marks an hb newer or older than the release's builder.
test('hb reading it now case: the code is named a fingerprint and an hb newer or older than the builder is marked', async (t) => {
  const orders = ['same', 'newer', 'older', 'unknown'];
  const dirs = orders.map((name) => project(name, { release: RELEASES.shop }));
  const doctor = async (p) => ({ ...doctorOf('shop'), versions: { hb: '0.12.539 (dcc3634773f4)', order: p.name } });
  await withPage(t, dirs, async ({ at }) => {
    for (const order of orders) {
      const release = partOf(main((await settled(at(`/p/${order}/setup`))).body), 'release');
      const row = text(release.slice(release.indexOf('hb reading it now'), release.indexOf('</dd>', release.indexOf('hb reading it now'))));
      assert.match(row, /0\.12\.539 fingerprint dcc3634773f4/, `${order}: the code is named a fingerprint`);
      assert.ok(!release.includes('(dcc3634773f4)'), `${order}: no bare code in brackets`);
      assert.equal(/newer than the builder/.test(row), order === 'newer', `${order}: the newer mark`);
      assert.equal(/older than the builder/.test(row), order === 'older', `${order}: the older mark`);
    }
  }, { doctor });
});

// DH-2190: one line under the heading names the project's folder and its origin remote, a web address as a link
// without its user info; with no origin the line names the folder alone. hb ui fetches each ledger from origin when it
// starts, so the page reads the addresses from a stand-in keyed by project; the next case reads them with real Git.
test('where case: the line under the heading names the folder and the origin address, a web address as a link without its user info', async (t) => {
  const origins = { web: 'https://example.test/acme/web.git', token: 'https://user:secret@example.test/acme/repo', scp: 'git@example.test:acme/scp.git', bare: null };
  const dirs = Object.keys(origins).map((name) => project(name, { release: RELEASES.shop }));
  const dirOf = (name) => dirs[Object.keys(origins).indexOf(name)];
  const origin = (p) => { assert.equal(p.dir, dirOf(p.name), 'the reader is asked for the project folder'); return origins[p.name]; };
  await withPage(t, dirs, async ({ at }) => {
    const whereOf = async (name) => {
      const res = await get(at(`/p/${name}/setup`));
      assert.equal(res.status, 200, `${name}: the page answers`);
      const body = main(res.body);
      const m = /<h1>Setup<\/h1>[\s\S]*?(<p class="setup-where">[\s\S]*?<\/p>)/.exec(body);
      assert.ok(m, `${name}: a line sits under the heading`);
      assert.ok(body.indexOf(m[1]) < body.indexOf('class="setup-contents"'), `${name}: the line comes before the contents bar`);
      return { body, line: m[1] };
    };
    const web = await whereOf('web');
    assert.ok(text(web.line).includes(dirOf('web')), 'the line holds the folder path');
    assert.ok(web.line.includes(`<a href="${origins.web}">${origins.web}</a>`), 'a web address is a link to it');
    const token = await whereOf('token');
    assert.ok(token.line.includes('<a href="https://example.test/acme/repo">https://example.test/acme/repo</a>'), 'the address is shown without its user info');
    assert.ok(!token.body.includes('secret') && !token.body.includes('user:'), 'the password never reaches the page');
    const scp = await whereOf('scp');
    assert.ok(text(scp.line).includes(origins.scp) && !scp.line.includes('<a '), 'any other form is plain text');
    const bare = await whereOf('bare');
    assert.equal(text(bare.line), `Folder ${dirOf('bare')}`, 'with no origin the line names the folder alone');
    assert.ok(partOf(bare.body, 'release'), 'the rest of the page still renders');
  }, { origin });
});

test('origin reader case: the address is read with git remote get-url origin in the project folder, and a project with no origin reads none', () => {
  const dir = project('reader', { release: RELEASES.shop });
  git(dir, 'remote', 'set-url', 'origin', 'https://user:secret@example.test/acme/repo');
  assert.equal(readOrigin({ dir }), 'https://user:secret@example.test/acme/repo');
  git(dir, 'remote', 'remove', 'origin');
  assert.equal(readOrigin({ dir }), null);
});

// DH-2566: the Built on row of the release part, and the skills in each component's fold.
const releaseFile = (dir, id, ...rel) => statePath(dir, 'releases', id, ...rel);
const writeBases = (dir, id, bases) => writeJson(releaseFile(dir, id, 'bases.json'), bases);
const base = (version) => ({ version, tag: `v${version}`, commit: 'a'.repeat(40) });
const NO_GIT_BASE = 'no harness from a Git address is recorded; a harness taken from a folder is not recorded in a release';
const builtOn = (body) => text(/<dt>Built on<\/dt><dd>([\s\S]*?)<\/dd>/.exec(partOf(main(body), 'release'))?.[1] ?? 'no Built on row');

test('built on case: each base harness is named with its version, a release that records none says so, and a record that cannot be read gives its reason once', async (t) => {
  const names = ['built', 'plain', 'broken', 'odd', 'gone'];
  const dirs = names.map((name) => project(name, { release: RELEASES.shop }));
  const [built, , broken, odd, gone] = dirs;
  writeBases(built, 'rel-shop-7', { 'git:acme/<studio>@1.2': base('1.2.5'), 'git:acme/core': base('0.4.0') });
  fs.writeFileSync(releaseFile(broken, 'rel-shop-7', 'bases.json'), '{"git:acme/studio":');
  writeBases(odd, 'rel-shop-7', ['git:acme/studio']);
  fs.rmSync(releaseFile(gone, 'rel-shop-7'), { recursive: true });
  await withPage(t, dirs, async ({ at }) => {
    const read = async (name) => (await get(at(`/p/${name}/setup`))).body;
    assert.equal(builtOn(await read('built')), 'git:acme/<studio>@1.2 version 1.2.5 git:acme/core version 0.4.0');
    assert.equal(builtOn(await read('plain')), NO_GIT_BASE);
    const page = await read('broken');
    assert.match(builtOn(page), /^cannot be read: .*JSON/);
    assert.equal(text(partOf(main(page), 'release')).split('cannot be read').length - 1, 1, 'the reason is shown once');
    assert.equal(builtOn(await read('odd')), 'cannot be read: bases.json is not an object');
    assert.equal(builtOn(await read('gone')), 'cannot be read: release rel-shop-7 is not installed here', 'a missing release is not shown as no base');
  }, { doctor: async () => doctorOf('shop') });
});

// DH-2640: a release records no harness taken from a folder, so the row says so instead of naming none.
test('folder harness case: a project that extends a folder is told that only harnesses from a Git address are recorded', async (t) => {
  const dir = project('folder', { release: RELEASES.shop, manifest: { extends: '../studio' } });
  await withPage(t, [dir], async ({ at }) => {
    assert.equal(builtOn((await get(at('/p/folder/setup'))).body), NO_GIT_BASE);
  });
});

test('helper folder case: a recorded name whose folder in the release holds no SKILL.md is not listed as a skill, with or without a component', async (t) => {
  const dir = project('helper', { release: { ...RELEASES.shop, skills: {
    'shop-write': { component: 'authoring' }, 'shop-shared': { component: 'authoring' }, 'README.md': { component: 'authoring' }, 'hb-guide': {}, loose: {} } } });
  for (const file of ['shop-write/SKILL.md', 'shop-shared/words.txt', 'README.md', 'hb-guide/SKILL.md', 'loose/notes.txt']) {
    writeFile(releaseFile(dir, 'rel-shop-7', 'skills', file), 'x');
  }
  await withPage(t, [dir], async ({ at }) => {
    const comps = partOf(main((await get(at('/p/helper/setup'))).body), 'components');
    assert.match(text(rowOf(comps, '<strong>authoring</strong>')), /Skills it brings shop-write skills /);
    assert.match(text(comps.slice(comps.indexOf('</table>'))), /Skills the release names no component for: hb-guide$/);
  });
});

test('skills case: each component lists the skills it brings, skills without a component show once below the table, and each project keeps its own harness and skills after a release change', async (t) => {
  const skill = (component) => ({ surfaces: ['codex'], ...(component && { component }) });
  const shop = project('shop', { release: { ...RELEASES.shop, plugins: [{ id: 'egm', dir: 'hb-egm', name: 'egm' }, { id: 'ponytail', dir: 'hb-ponytail', name: 'ponytail' }],
    skills: { ponytail: skill('ponytail'), 'shop-write': skill('authoring'), 'shop-draw': skill('authoring'), 'hb-guide': skill(), stray: skill('removed') } } });
  // The record names only a plugin's Codex copies; its Claude skills are folders of the same release.
  for (const file of ['hb-egm/skills/egm-review/SKILL.md', 'hb-ponytail/skills/ponytail/SKILL.md', 'hb-ponytail/skills/ponytail-review/SKILL.md', 'hb-ponytail/skills/notes/README.md']) {
    fs.mkdirSync(path.dirname(releaseFile(shop, 'rel-shop-7', 'claude', file)), { recursive: true });
    fs.writeFileSync(releaseFile(shop, 'rel-shop-7', 'claude', file), 'x');
  }
  writeBases(shop, 'rel-shop-7', { 'git:acme/shop-base': base('2.0.1') });
  const lab = project('lab', { release: { ...RELEASES.lab, skills: { 'lab-measure': skill('egm') } } });
  writeBases(lab, 'rel-lab-2', { 'git:acme/lab-base': base('3.1.0') });
  const skillsOf = (comps, id) => text(/<dt>Skills it brings<\/dt><dd>([\s\S]*?)<\/dd>/.exec(rowOf(comps, `<strong>${id}</strong>`))?.[1] ?? 'no skills line');
  await withPage(t, [shop, lab], async ({ at }) => {
    const shopBody = (await get(at('/p/shop/setup'))).body;
    const comps = partOf(main(shopBody), 'components');
    assert.equal(skillsOf(comps, 'authoring'), 'shop-draw , shop-write');
    assert.equal(skillsOf(comps, 'egm'), 'egm-review', 'a skill only the Claude plugin holds is listed');
    assert.equal(skillsOf(comps, 'ponytail'), 'ponytail , ponytail-review', 'a skill in both places is listed once, and a folder without SKILL.md is none');
    for (const id of ['rtk', 'policy', 'read-guard']) assert.equal(skillsOf(comps, id), 'no skills line', `${id} brings none and gets no line`);
    const below = comps.slice(comps.indexOf('</table>'));
    assert.match(text(below), /Skills the release names no component for: hb-guide , stray$/);
    for (const name of ['hb-guide', 'stray']) assert.equal(comps.split(`<code>${name}</code>`).length - 1, 1, `${name} shows once`);
    assert.equal(builtOn(shopBody), 'git:acme/shop-base version 2.0.1');
    assert.doesNotMatch(shopBody, /lab-measure|lab-base/, "shop's Setup names nothing of lab");

    const labSetup = async () => {
      const { body } = await get(at('/p/lab/setup'));
      const labComps = partOf(main(body), 'components');
      assert.equal(skillsOf(labComps, 'egm'), 'lab-measure');
      assert.doesNotMatch(labComps, /names no component for/, 'no line when every skill has its component');
      assert.equal(builtOn(body), 'git:acme/lab-base version 3.1.0');
      assert.doesNotMatch(body, /shop-base|shop-write|egm-review|lab-next/, "lab's Setup names nothing of shop or of a release activated later");
    };
    await labSetup();
    writeJson(releaseFile(lab, 'rel-lab-3', 'release.json'), { ...RELEASES.lab, id: 'rel-lab-3', skills: { 'lab-next': skill('egm') } });
    writeBases(lab, 'rel-lab-3', { 'git:acme/lab-next': base('4.0.0') });
    writeJson(statePath(lab, 'active.json'), { release: 'rel-lab-3', content: 'rel-lab-3-content', history: [] });
    await labSetup();
  });
});

// DH-2866: a release on a ready-made harness records its layers; Setup shows them with what each part contains.
test('layers case: a film project shows its harness layers and what each part brings, and a plain project beside it shows nothing of them', async (t) => {
  const does = { brings: [], replaces: [], changes: [], switchesOn: [], switchesOff: [], leavesOut: [] };
  const film = project('film', { release: { ...RELEASES.shop,
    plugins: [{ id: 'egm', dir: 'hb-egm', name: 'egm' }], skills: { 'shop-write': { component: 'authoring' }, 'hb-guide': {} },
    workflows: { 'film-cut': { component: 'authoring', description: 'Cuts <one> scene. It asks first.' }, 'film-bare': { component: 'authoring', description: null } },
    layers: [
      { ...does, name: 'my-film', version: '1.0.0', origin: 'project', brings: ['policy'], switchesOff: ['egm'] },
      { ...does, name: 'film <studio>', version: '2.1.0', origin: 'folder', brings: ['authoring'], replaces: ['ponytail'], changes: ['policy'], switchesOn: ['read-guard'], leavesOut: ['pi'] },
      { ...does, name: null, version: '0.4.0', origin: 'git:acme/core@0.4' },
      { ...does, name: 'default', version: '0.12.300', origin: 'shipped', brings: ['archon', 'rtk', 'pi'] },
    ] } });
  const skillText = (sentence) => `---\nname: x\ndescription: ${sentence} Use when a test asks.\n---\n\n# x\n`;
  writeFile(releaseFile(film, 'rel-shop-7', 'skills/shop-write/SKILL.md'), skillText('Writes <shop> texts.'));
  writeFile(releaseFile(film, 'rel-shop-7', 'claude/hb-egm/skills/egm-review/SKILL.md'), skillText('Reviews a plan.'));
  const plain = project('plain', { release: { ...RELEASES.shop, skills: { 'shop-write': { component: 'authoring' } } } });
  writeFile(releaseFile(plain, 'rel-shop-7', 'skills/shop-write/SKILL.md'), skillText('Writes <shop> texts.'));
  await withPage(t, [film, plain], async ({ at }) => {
    const { body } = await get(at('/p/film/setup'));
    const comps = partOf(main(body), 'components');
    assert.ok(comps.includes('<th scope="col">Layer</th>'), 'the part has a layers table');
    const layers = comps.slice(0, comps.indexOf('</table>'));
    const rows = [...layers.matchAll(/<tr>(<td[\s\S]*?)<\/tr>/g)].map(([, row]) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) => text(cell).replaceAll(' ,', ',')));
    assert.deepEqual(rows, [
      ['my-film', '1.0.0', 'this project', 'Brings policy Switches off egm'],
      ['film <studio>', '2.1.0', 'a folder', 'Brings authoring Replaces ponytail with its own Changes policy Switches on read-guard Leaves out pi'],
      ['no name', '0.4.0', 'git:acme/core@0.4', 'Changes no component'],
      ['default', '0.12.300', 'shipped with hb', 'Brings 3 components'],
    ]);
    assert.ok(layers.includes('film &lt;studio&gt;') && !body.includes('<studio>'), 'a harness name is shown as text');
    const parts = comps.slice(comps.indexOf('</table>') + 1);
    const fold = (id) => text(/<details[\s\S]*<\/details>/.exec(rowOf(parts, `<strong>${id}</strong>`))[0]);
    assert.match(fold('authoring'), /Skills it brings shop-write Writes <shop> texts\. Workflows it brings film-bare film-cut Cuts <one> scene\.$/);
    assert.match(fold('egm'), /Skills it brings egm-review Reviews a plan\.$/, 'a plugin skill and its first sentence, and no line for workflows it lacks');
    assert.doesNotMatch(fold('rtk'), /it brings/);
    assert.equal(builtOn(body), 'no Built on row');
    assert.doesNotMatch(rowOf(foldOf(body), '<strong>Release and builder</strong>'), /bases\.json/, 'the part names no source it does not show');

    const plainBody = (await get(at('/p/plain/setup'))).body;
    assert.equal(builtOn(plainBody), NO_GIT_BASE);
    const plainComps = partOf(main(plainBody), 'components');
    assert.equal(plainComps.split('<table').length - 1, 1, 'the plain project has the component table alone');
    assert.match(text(rowOf(plainComps, '<strong>authoring</strong>')), /Skills it brings shop-write skills /, 'its skills keep their names alone');
    assert.doesNotMatch(plainBody, /Layer<|shipped with hb|film-cut|studio|Writes/);
  }, { doctor: async () => doctorOf('shop') });
});

test('DH-2959: Setup says how much space worktrees keep, how old that estimate is and which command renews it', async (t) => {
  const shop = project('shop', { release: RELEASES.shop }), lab = project('lab', { release: RELEASES.lab }), at = Date.now();
  savePreview(shop, { successful: { count: 3, bytes: 4096 }, failed: { count: 1, bytes: 2048 } });
  await withPage(t, [shop, lab], async ({ at: rel }) => {
    const [own, none] = await Promise.all(['shop', 'lab'].map(async (p) => said(partOf((await settled(rel(`/p/${p}/setup`))).body, 'space'))));
    assert.match(own, /Successful runs keep 3 worktrees, 4 KB; failed runs keep 1 worktree, 2 KB\. Estimated 2 h ago\./);
    assert.match(none, /Estimate unavailable\./);
    for (const part of [own, none]) assert.match(part, /hb clean --completed-worktrees-only --save-preview/);
  }, {}, { now: () => new Date(at + 2 * 3600000 + 60000) });
});

test('the space of worktrees is told from the saved estimate alone, and one that is damaged or of another project is none', async (t) => {
  const f = outcomeFixture(), file = statePath(f.project, 'retrospective/clean-preview.json');
  assert.equal(await worktreeSpace(f.project, 0), 'Estimate unavailable.');
  assert.equal(clean(f, ['--completed-worktrees-only', '--save-preview', '--json']).status, 0);
  const raw = fs.readFileSync(file, 'utf8'), data = JSON.parse(raw);
  assert.equal(clean(f, ['--json']).status, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), raw, 'a look at what can be removed saves nothing');
  const [open, write, scan] = ['open', 'writeFile', 'readdir'].map((name) => t.mock.method(fs.promises, name));
  assert.match(await worktreeSpace(f.project, data.capturedAt + 120000), /^Successful runs keep 1 worktree, .*2 min ago/);
  for (const bad of ['{', 'x'.repeat(5000), JSON.stringify({ ...data, project: 'foreign' }), raw.replace('"count": 1', '"count": "<script>unsafe"')]) {
    fs.writeFileSync(file, bad);
    assert.equal(await worktreeSpace(f.project, data.capturedAt), 'Estimate unavailable.', bad.slice(0, 60));
  }
  assert.ok(open.mock.callCount() > 0);
  for (const { arguments: [target, flags] } of open.mock.calls) {
    assert.equal(target, file);
    assert.equal(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC), 0);
  }
  assert.deepEqual([write.mock.callCount(), scan.mock.callCount()], [0, 0], 'nothing is written and no folder is looked through');
});

test('saving an estimate through a linked parent folder cannot replace the one of another project', () => {
  const estimates = { successful: { count: 1, bytes: 42 }, failed: { count: 0, bytes: 0 } }, folder = (name) => fs.mkdtempSync(path.join(TEST_TMP, name));
  const owner = folder('owner-'), target = statePath(owner, 'retrospective/clean-preview.json');
  savePreview(owner, estimates);
  const original = fs.readFileSync(target, 'utf8');
  for (const parent of ['retrospective', '']) {
    const other = folder('other-'), link = statePath(other, parent);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(statePath(owner, parent), link, 'junction');
    assert.throws(() => savePreview(other, estimates), /linked directory/);
    assert.equal(fs.readFileSync(target, 'utf8'), original);
  }
});
