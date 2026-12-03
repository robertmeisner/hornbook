// DH-1228: the hb page's read-only Decisions view, which shows the project decisions only (DH-1395). Fixtures are real
// harness projects whose installed backlog script reads their own ledger; receipts the commands cannot write (an owner
// acceptance in a person's words, an answered question) are committed to the ledger by hand, as DH-1114's tests do, to
// show the view leaves them out. All words are synthetic. The console is a fake child process; no network, browser or
// real Archon.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, refine, setup, snapshot, task, writeJsonFile } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { noMetrics, noSetup } from './ui-page-helpers.mjs';
import { stateName, statePath } from '../src/names.mjs';
import { toolPath } from '../src/tools.mjs';
import { DECISIONS_VIEW } from '../src/ui-decisions.mjs';
import { openUi } from '../src/ui.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const PLATFORM = `${process.platform}-${process.arch}`;
const ANN = 'human:ann';
const CO = 'claude:coord';
const VERSION = 'a'.repeat(64);
const archonTool = (version) => ({ version, bin: { [PLATFORM]: 'archon' } });

const actor = (id) => ({ id, kind: id.startsWith('human:') ? 'human' : 'agent', host: id.split(':')[0], session: 's1', model: 'm' });
const receipt = (taskId, type, at, by, fields) => ({ task: taskId, type, at, actor: actor(by), role: type === 'owner-decision' ? 'owner' : 'po', harness: { release: 'test', scriptHash: 'test' }, ...fields });
const stamp = (at) => at.replace(/[-:.]/g, '');

// Commits files to the ledger by hand and pushes them, the way the interpretation tests do. `files` maps a ledger path to
// its text; a receipt object is written as JSON.
function commitToLedger(project, files, message = 'hand-written receipts') {
  const ledger = path.join(project, 'backlog');
  git(ledger, 'pull', '-q', '--ff-only', 'origin', 'hb/backlog');
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(ledger, file)), { recursive: true });
    fs.writeFileSync(path.join(ledger, file), typeof body === 'string' ? body : `${JSON.stringify(body, null, 2)}\n`);
  }
  git(ledger, 'add', '-A');
  git(ledger, 'commit', '-qm', message);
  git(ledger, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
}
const handReceipt = (r, tag = 'aaaa1111') => [`receipts/${r.task}/${stamp(r.at)}-${r.type}-${tag}.json`, r];

function install(project, name) {
  const dir = project.project ?? project;
  const state = stateName(dir);
  writeJson(path.join(dir, 'harness.json'), { name, version: '1.0.0' });
  writeJson(statePath(dir, 'active.json'), { release: 'rel-1', content: 'rel-1-content', history: [] });
  writeJson(statePath(dir, 'releases', 'rel-1', 'release.json'), { id: 'rel-1', tools: { archon: archonTool('0.14.0') } });
  writeFile(toolPath('archon', archonTool('0.14.0')), 'fake archon');
  const files = {};
  for (const rel of walk(statePath(dir, 'bin'))) files[`${state}/bin/${rel}`] = hashFile(path.join(statePath(dir, 'bin'), rel));
  writeJson(statePath(dir, 'ledger.json'), { files, preexisting: {}, reused: {} });
  return dir;
}

// Opens the page over the named projects and hands `fn` a reader for its paths; the page is stopped afterwards.
async function withPage(dirs, fn) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'ui-decisions-'));
  const said = [];
  const signals = new EventEmitter();
  const options = {
    port: 0, cwd: root, signals, consoleEnv: {}, archonHome: path.join(root, 'archon-home'), consolePort: async () => 6600,
    health: async () => null, consoleSpawn: () => Object.assign(new EventEmitter(), { pid: 70001 }), endImpl: async () => {},
    say: (line) => said.push(line), note: () => {}, consoleWaitMs: 5, pollMs: 2, metrics: noMetrics, setup: noSetup,
  };
  const run = openUi(dirs, options);
  run.catch(() => {});
  try {
    for (let i = 0; !said.some((l) => l.startsWith('hb: ui: ')); i++) {
      if (i > 500) throw new Error('timed out waiting for the page URL');
      await new Promise((r) => setTimeout(r, 10));
    }
    const base = said.find((l) => l.startsWith('hb: ui: ')).slice('hb: ui: '.length);
    const read = async (route, status = 200) => {
      const res = await fetch(new URL(route, base));
      assert.equal(res.status, status, route);
      return res.text();
    };
    await fn(read);
  } finally {
    signals.emit('SIGTERM');
    await run;
  }
}

const dir = () => fs.mkdtempSync(path.join(TEST_TMP, 'ui-decisions-doc-'));
const decide = (project, args) => {
  const d = dir();
  const put = (name, text) => { fs.writeFileSync(path.join(d, name), text); return path.join(d, name); };
  const more = args.consequences ? ['--consequences', put('consequences.txt', args.consequences)] : [];
  return task(project, ['decision', 'record', '--title', args.title, '--context', put('context.txt', args.context), '--decision', put('decision.txt', args.decision), ...more, ...(args.extra ?? [])], { as: CO });
};

// DH-1 to DH-3 with PO and owner human:ann, DH-1 approved in the person's words, project decisions (the second one
// supersedes the first and records no task), an owner acceptance in a person's words, a rejection one actor recorded for
// another person, a channel-only decline, and two interpretations: one answer against an earlier task version and a
// done text. `mark` makes every value of the project its own.
const ledgerFixture = (mark) => snapshot(`ui-decisions ${mark}`, () => {
  const p = setup(3);
  const project = p.project;
  for (const id of ['DH-1', 'DH-2', 'DH-3']) refine(project, id, ANN, { po: ANN, owner: ANN, coordinator: CO, description: `${mark} description of ${id}` });
  const d = fs.mkdtempSync(path.join(TEST_TMP, 'hb-f-'));
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(d, 'g.json', { findings: [] })], { as: 'codex:reviewer', env: { HB_SESSION: 's-review' } });
  task(project, ['ready', 'DH-1', '--person', ANN, '--words', `${mark} approve <i>now</i> & go`, '--source', 'chat 2026-11-27 (synthetic)'], { as: CO });
  decide(project, { title: `${mark} first <b>choice</b>`, context: 'First context.', decision: 'Use the first way.', extra: ['--task', 'DH-1'] });
  decide(project, { title: `${mark} second <b>choice</b> & more`, context: 'Second context line one.\nSecond context line two <u>kept</u>.', decision: 'Use the second way.', consequences: 'Fewer <i>retries</i>.', extra: ['--supersedes', 'decision-1'] });
  commitToLedger(project, Object.fromEntries([
    handReceipt(receipt('DH-2', 'owner-decision', '2026-11-27T10:00:00.000Z', CO, { outcome: 'accept', verify: 'receipts/DH-2/v.json', taskVersion: VERSION, channel: 'chat: accepted', said: { person: ANN, words: `${mark} accepted, thank you`, source: 'chat 2026-11-27 (synthetic)' } }), 'bbbb2222'),
    handReceipt(receipt('DH-3', 'owner-decision', '2026-11-27T11:00:00.000Z', 'codex:scribe', { outcome: 'reject', returnTo: 'IMPLEMENTING', channel: 'chat: rejected', said: { person: 'human:bob', words: `${mark} not like this`, source: 'chat 2026-11-27 (synthetic, bob)' } }), 'cccc3333'),
    handReceipt(receipt('DH-3', 'po-decision', '2026-11-27T09:00:00.000Z', ANN, { outcome: 'decline', taskVersion: VERSION, channel: `chat: ${mark} not yet <b>please</b>` }), 'dddd4444'),
    handReceipt(receipt('DH-1', 'interpretation', '2026-11-27T12:00:00.000Z', ANN, { taskVersion: VERSION, run: 'run-1', question: `coordinator: ${mark} which option?`, criterion: 1, answer: `${mark} use option A` }), 'eeee5555'),
    handReceipt(receipt('DH-2', 'interpretation', '2026-11-27T12:30:00.000Z', ANN, { taskVersion: VERSION, run: 'run-2', question: `coordinator: ${mark} is it done?`, done: `${mark} nothing more to do` }), 'ffff6666'),
    // Another receipt type is not part of this view.
    handReceipt(receipt('DH-1', 'answer', '2026-11-27T13:00:00.000Z', ANN, { receipt: 'receipts/DH-1/x.json', finding: 'F1', note: `${mark} finding answer` }), '99990000'),
  ]));
  return p;
});

const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
const section = (html, title) => { const at = html.indexOf(`<h2>${title}</h2>`); return html.slice(at, html.indexOf('</section>', at)); };

test('project decisions show their stored text escaped, link their task and predecessor, and no task for a taskless one', async () => {
  const p = ledgerFixture('alpha');
  await withPage([install(p, 'shop')], async (read) => {
    const list = await read('/p/shop/decisions');
    assert.match(list, /<a class="section-link on" href="\/p\/shop\/decisions">/, 'Decisions is in the shared navigation and marked on');
    assert.ok(list.includes('alpha first &lt;b&gt;choice&lt;/b&gt;'), 'a title with markup is escaped');
    assert.ok(!list.includes('<b>choice</b>'));
    assert.ok(list.includes('href="/p/shop/decision/decision-1"') && list.includes('href="/p/shop/decision/decision-2"'));
    const first = await read('/p/shop/decision/decision-1');
    assert.match(first, /<span class="type">Status<\/span>superseded/, 'the predecessor shows its stored superseded status');
    assert.ok(hrefs(first).includes('/p/shop/task/DH-1'), 'the recorded task is linked');
    assert.ok(hrefs(first).includes('/p/shop/decision/decision-2'), 'the decision that superseded it is linked');
    const second = await read('/p/shop/decision/decision-2');
    assert.match(second, /<span class="type">Status<\/span>accepted/);
    assert.ok(second.includes('<h1>alpha second &lt;b&gt;choice&lt;/b&gt; &amp; more</h1>'), 'the title is escaped');
    assert.ok(second.includes('Second context line one.\nSecond context line two &lt;u&gt;kept&lt;/u&gt;.'), 'the section text stays intact and escaped');
    assert.ok(second.includes('<h2>Consequences</h2><p>Fewer &lt;i&gt;retries&lt;/i&gt;.</p>'));
    assert.ok(hrefs(second).includes('/p/shop/decision/decision-1'), 'the predecessor is linked');
    assert.ok(!hrefs(second).some((h) => h.startsWith('/p/shop/task/')), 'a decision with no task has no task link');
    assert.ok(first.includes('<a class="section-link on" href="/p/shop/decisions">'));
    await read('/p/shop/decision/decision-9', 404);
  });
});

// DH-1395: the fixture's PO approval, owner acceptance, rejection, decline and answers plus 101 more PO approvals, enough
// for a second page under the old 100-row paging.
test('DH-1395: the Decisions list shows the project decisions only, with a task link only from a decision\'s own task', async () => {
  const p = ledgerFixture('alpha');
  commitToLedger(p.project, Object.fromEntries(Array.from({ length: 101 }, (_, i) => handReceipt(receipt('DH-2', 'po-decision', new Date(Date.UTC(2026, 10, 28, 0, i)).toISOString(), ANN, { outcome: 'approve', taskVersion: VERSION, channel: `chat: paged-${i}` }), String(i).padStart(8, '0')))));
  await withPage([install(p, 'shop')], async (read) => {
    const html = await read('/p/shop/decisions');
    assert.ok(!html.includes('Approvals, acceptances, rejections and answers'), 'no receipt section');
    assert.ok(!html.includes('<li class="record'), 'no receipt row');
    assert.ok(!hrefs(html).some((h) => h.includes('?page=')), 'no pager');
    for (const words of ['alpha approve', 'alpha accepted, thank you', 'alpha not like this', 'alpha not yet', 'alpha which option?', 'alpha nothing more to do', 'paged-']) {
      assert.ok(!html.includes(words), `no receipt text: ${words}`);
    }
    assert.equal(html.split('<li class="card decision-card"').length - 1, 2, 'both decision cards still show');
    assert.ok(html.includes('alpha first &lt;b&gt;choice&lt;/b&gt;') && html.includes('alpha second &lt;b&gt;choice&lt;/b&gt;'));
    assert.deepEqual(hrefs(html).filter((h) => h.startsWith('/p/shop/task/')), ['/p/shop/task/DH-1'], 'only decision-1 names a task; the taskless decision-2 links none');
  });
});

test('the Decisions list shows the pinned revision after the ledger advances', async () => {
  const p = ledgerFixture('alpha');
  await withPage([install(p, 'shop')], async (read) => {
    const before = await read('/p/shop/decisions');
    // The ledger moves on after the page's pin: a new decision reaches the remote and this checkout.
    decide(p.project, { title: 'after-the-pin decision', context: 'c', decision: 'd' });
    git(p.project, 'fetch', '-q', 'origin');
    const html = await read('/p/shop/decisions');
    assert.equal(html, before, 'the page keeps its pinned revision');
    assert.ok(!html.includes('after-the-pin'));
  });
});

test('two projects with colliding task and decision ids stay separate', async () => {
  const a = ledgerFixture('alpha');
  const b = ledgerFixture('bravo');
  await withPage([install(a, 'shop'), install(b, 'lab')], async (read) => {
    const shop = await read('/p/shop/decisions');
    const lab = await read('/p/lab/decisions');
    assert.ok(shop.includes('alpha first') && !shop.includes('bravo'));
    assert.ok(lab.includes('bravo first') && !lab.includes('alpha'));
    for (const [html, key, other] of [[shop, 'shop', 'lab'], [lab, 'lab', 'shop']]) {
      const links = hrefs(html).filter((h) => /\/(?:task|decision)\//.test(h));
      assert.ok(links.length > 4 && links.every((h) => h.startsWith(`/p/${key}/`) && !h.startsWith(`/p/${other}/`)), `${key} links stay inside ${key}`);
      assert.ok(html.includes(`<option value="/p/${key}/decisions" selected>`), 'the switcher keeps the Decisions view');
    }
    assert.ok((await read('/p/shop/decision/decision-1')).includes('alpha first') && (await read('/p/lab/decision/decision-1')).includes('bravo first'), 'the same decision id reads its own project');
  });
});

// The HTML outside every details element, nested ones included: what shows before anything is opened.
function outsideDetails(html) {
  let depth = 0;
  return html.split(/(<details\b[^>]*>|<\/details>)/).filter((part) => {
    if (part.startsWith('<details')) { depth += 1; return false; }
    if (part === '</details>') { depth -= 1; return false; }
    return depth === 0;
  }).join('');
}

// In-process: 30 decisions, as readDecisionData gives them, at a known ledger revision.
const many = () => ({
  decisions: Array.from({ length: 30 }, (_, i) => ({ id: `decision-${i + 1}`, fields: { title: `Choice ${i + 1}`, status: 'accepted' }, sections: {} })),
  unavailable: [], taskIds: new Set(['DH-1']),
});
// A route over preloaded data: a folder with no state reads no task script and verifies no drift.
const route = (data, parts) => DECISIONS_VIEW.route({ project: { key: 'shop', name: 'shop', ledger: 'abc123def4567890', dir: path.join(TEST_TMP, 'ui-decisions-no-project'), decisionData: data }, parts: ['p', 'shop', ...parts] });
const decisionsView = (data) => route(data, ['decisions']);

test('fold: of 30 decisions 8 show, the rest in a closed Show 22 more toggle', async () => {
  const html = await decisionsView(many());
  const row = '<li class="card decision-card"';
  const part = section(html, 'Project decisions');
  assert.equal(outsideDetails(part).split(row).length - 1, 8, 'at most 8 decisions outside a details element');
  const fold = /<details class="fold"><summary>Show 22 more<\/summary>([\s\S]*)<\/details>$/.exec(part);
  assert.ok(fold, 'one Show 22 more toggle');
  assert.equal(fold[1].split(row).length - 1, 22, 'the toggle holds the other 22');
  assert.ok(!html.includes('<details class="fold" open'), 'the toggle is closed');
});

test('lead: one plain line with no read-when-started text, and the ledger revision only inside a details element', async () => {
  const html = await decisionsView(many());
  const lead = /<p class="lead">([^<]*)<\/p>/.exec(html);
  assert.ok(lead, 'the lead is one plain line');
  assert.ok(!html.includes('read when this page started'), 'no read-when-started text');
  assert.ok(!outsideDetails(html).includes('abc123def456'), 'no ledger hash outside a details element');
  assert.ok(html.includes('abc123def456'), 'the ledger revision stays inside the toggle');
});

test('DH-1377: the list fills the content width while the single decision keeps the capped .detail', async () => {
  const html = await decisionsView(many());
  assert.ok(html.includes('<div class="detail full">'), 'the list wrapper is marked full');
  assert.match(DECISIONS_VIEW.style, /\.detail\.full\{max-width:none\}/, 'the list wrapper is not capped at 960 px');
  const one = await route(many(), ['decision', 'decision-1']);
  assert.ok(one.includes('<div class="detail">') && !one.includes('detail full'), 'the single decision keeps the shared .detail');
});

// DH-1477: a card reads date, status, title (the link to the decision) and the first sentence of what was decided; the
// id is small muted text and no longer the card's lead link.
test('DH-1477: a decision card shows its date, status, title link and decision summary, with the id as small text', async () => {
  const data = {
    decisions: [
      { id: 'decision-7', fields: { title: 'Pin the <b>ledger</b> & read', status: 'accepted', date: '2026-11-27T10:00:00.000Z' }, sections: { context: 'Context first.', decision: 'Keep the **pinned** ledger <i>read</i>. Then more follows.' } },
      { id: 'decision-8', fields: { title: 'Undated', status: 'proposed' }, sections: {} },
    ],
    unavailable: [], taskIds: new Set(),
  };
  const html = await decisionsView(data);
  const cards = [...html.matchAll(/<li class="card decision-card">([\s\S]*?)<\/li>/g)].map((m) => m[1]);
  assert.equal(cards.length, 2);
  const [dated, bare] = cards;
  const parts = ['<time class="decision-date" datetime="2026-11-27T10:00:00.000Z">2026-11-27</time>', '<span class="stage-tag">accepted</span>',
    '<a class="decision-title" href="/p/shop/decision/decision-7">Pin the &lt;b&gt;ledger&lt;/b&gt; &amp; read</a>',
    '<p class="decision-summary">Keep the pinned ledger &lt;i&gt;read&lt;/i&gt;.</p>', '<span class="decision-id">decision-7</span>'];
  const at = parts.map((part) => dated.indexOf(part));
  assert.ok(at.every((n) => n >= 0), `the card holds date, status, title, summary and id: ${dated}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'they read in that order');
  assert.ok(!dated.startsWith('<a'), 'the id is no longer the lead link');
  assert.ok(!dated.includes('Context first') && !dated.includes('Then more'), 'only the first sentence of the decision text shows');
  assert.ok(!bare.includes('<time') && !bare.includes('decision-summary'), 'a missing date or decision text is left out');
  assert.ok(bare.includes('<a class="decision-title" href="/p/shop/decision/decision-8">Undated</a>'));
  assert.match(DECISIONS_VIEW.style, /\.decision-id\{[^}]*font-size:1[0-2]px[^}]*\}/, 'the id is small text');
  assert.match(DECISIONS_VIEW.style, /\.decision-id\{[^}]*color:var\(--muted\)/, 'the id is muted');
});
