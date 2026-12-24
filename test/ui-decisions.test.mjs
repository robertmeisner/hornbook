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
import { noMetrics, noRuns, noSetup } from './ui-page-helpers.mjs';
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
    // A real run list read slower than 3 s on a busy computer changes the counter's text between two reads of a page.
    runList: noRuns,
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
    assert.ok(first.includes('<span class="stage-tag">superseded</span>'), 'the predecessor shows its stored superseded status');
    assert.ok(hrefs(first).includes('/p/shop/task/DH-1'), 'the recorded task is linked');
    assert.ok(hrefs(first).includes('/p/shop/decision/decision-2'), 'the decision that superseded it is linked');
    const second = await read('/p/shop/decision/decision-2');
    assert.ok(second.includes('<span class="stage-tag">accepted</span>'));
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
    assert.equal(html.split('<li class="decision-row"').length - 1, 2, 'both decision rows still show');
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
// `project` adds fields to the project, such as its waiting items; `ctx` is the request context.
const route = (data, parts, project = {}, ctx = {}) => DECISIONS_VIEW.route({ project: { key: 'shop', name: 'shop', ledger: 'abc123def4567890', dir: path.join(TEST_TMP, 'ui-decisions-no-project'), decisionData: data, ...project }, parts: ['p', 'shop', ...parts], ctx });
const decisionsView = (data, project, ctx) => route(data, ['decisions'], project, ctx);

test('fold: of 30 decisions 8 show, the rest in a closed Show 22 more toggle', async () => {
  const html = await decisionsView(many());
  const row = '<li class="decision-row"';
  const part = section(html, 'Project decisions');
  assert.equal(outsideDetails(part).split(row).length - 1, 8, 'at most 8 decisions outside a details element');
  const fold = /<details class="more"><summary>Show 22 more<\/summary>([\s\S]*)<\/details>$/.exec(part);
  assert.ok(fold, 'one Show 22 more toggle');
  assert.equal(fold[1].split(row).length - 1, 22, 'the toggle holds the other 22');
  assert.ok(!html.includes('<details class="more" open'), 'the toggle is closed');
});

// DH-1728 replaced the Ledger toggle: the page shows no ledger revision, and Help states the revision rule. DH-1846 moved
// the lead into the manual's Decisions page.
test('title: no lead, no read-when-started text, no ledger revision on the page, and the revision rule in Help', async () => {
  const html = await decisionsView(many());
  assert.ok(!html.includes('<p class="lead">'), 'the page opens with its content, no lead');
  assert.ok(!html.includes('read when this page started'), 'no read-when-started text');
  assert.ok(!html.includes('abc123def456') && !html.includes('ledger-more'), 'no ledger revision or Ledger toggle on the page');
  assert.match(DECISIONS_VIEW.help, /reads one ledger revision and checks for a newer one every minute/, 'Help names the revision rule');
  assert.equal(html.split('class="how-link"').length - 1, 1, 'one "?" link');
});

test('DH-1377: the list fills the content width while the single decision keeps the capped .detail', async () => {
  const html = await decisionsView(many());
  assert.ok(html.includes('<div class="detail full">'), 'the list wrapper is marked full');
  assert.match(DECISIONS_VIEW.style, /\.detail\.full\{max-width:none\}/, 'the list wrapper is not capped at 960 px');
  const one = await route(many(), ['decision', 'decision-1']);
  assert.ok(one.includes('<div class="detail">') && !one.includes('detail full'), 'the single decision keeps the shared .detail');
});


// DH-1728 fixtures, in-process. A waiting item is the report's: an open material question is a Decision item naming the
// role holder it waits on; text after ' — write the decision' is the report's instruction for agents.
const settle = (id) => ` — write the decision on the question's line in the task file and run hb task save ${id}`;
const waitingProject = {
  needsYou: [
    { id: 'DH-4', outcome: 'Decision', result: `Which <b>route</b> ships? Recommended: the first.${settle('DH-4')}`, waitsOn: 'human:ann', person: true },
    { id: 'DH-4', outcome: 'Decision', result: `A second question. More.${settle('DH-4')}`, waitsOn: 'human:ann', person: true },
    { id: 'DH-5', outcome: 'PO approval', result: 'Task 5', waitsOn: 'human:ann', person: true },
  ],
  agentQueue: [{ id: 'DH-6', outcome: 'Decision', result: `Who sets the config? Recommended: the script.${settle('DH-6')}`, waitsOn: 'claude:coord', person: false }],
};
// A row ends at its fold's close, so a list inside its record stays in the row.
const rowsOf = (html) => [...html.matchAll(/<li class="decision-row">([\s\S]*?<\/details>)<\/li>/g)].map((m) => m[1]);
const summaryOf = (row) => /<summary>([\s\S]*?)<\/summary>/.exec(row)[1];
const visibleText = (html) => html.replace(/<[^>]*>/g, ' ');
const waitingOf = (html) => /<section class="waiting-for">([\s\S]*?)<\/section>/.exec(html)[1];
const dated = (n, fields = {}, sections = {}) => ({
  id: `decision-${n}`,
  fields: { title: `Choice ${n} <b>bold</b>`, status: 'accepted', date: '2026-11-13T22:57:15.648Z', task: 'DH-1', ...fields },
  sections: { context: `Context ${n} opens with background. And more.`, decision: `Use way ${n} for everything. Then a second sentence.`, consequences: `Consequence ${n}.`, ...sections },
});
const three = () => ({ decisions: [dated(1), dated(2), dated(3)], unavailable: [], taskIds: new Set(['DH-1']) });

test('DH-1728 #1: the page opens with what waits for a decision, one line per task, or one line when nothing waits', async () => {
  const html = await decisionsView(three(), waitingProject);
  const h2 = [...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
  assert.equal(h2[0], 'Waiting for a decision', 'the first section');
  const waiting = section(html, 'Waiting for a decision');
  const lines = [...waiting.matchAll(/<li class="waiting">([\s\S]*?)<\/li>/g)].map((m) => m[1]);
  assert.equal(lines.length, 2, 'the two tasks with an open question, one line each; a PO approval is not a question');
  assert.ok(lines[0].includes('href="/p/shop/task/DH-4"') && lines[0].includes('Which &lt;b&gt;route&lt;/b&gt; ships?') && lines[0].includes('human:ann decides'), lines[0]);
  assert.ok(!lines[0].includes('Recommended') && !lines[0].includes('second question') && !lines[0].includes('hb task save'), 'only the first question\'s first sentence');
  assert.ok(lines[1].includes('href="/p/shop/task/DH-6"') && lines[1].includes('Who sets the config?') && lines[1].includes('claude:coord decides'), lines[1]);
  // DH-1830: with nothing waiting, or while it loads, the part is one line with no heading.
  const noneHtml = await decisionsView(three(), { needsYou: [], agentQueue: [] });
  assert.ok(!noneHtml.includes('<h2>Waiting for a decision</h2>'), 'no heading when none waits');
  assert.equal(visibleText(waitingOf(noneHtml)).replace(/\s+/g, ' ').trim(), 'Nothing waits for a decision.', 'one line when none waits');
  const loadingHtml = await decisionsView(three(), {}, { loading: true });
  assert.ok(!loadingHtml.includes('<h2>Waiting for a decision</h2>'), 'no heading while it loads');
  assert.equal(visibleText(waitingOf(loadingHtml)).replace(/\s+/g, ' ').trim(), 'Loading what waits for a decision; reload the page in a moment.', 'while the start report runs it says so in one line');
});

// DH-1830 changed this test: a row no longer carries the Decision's first sentence or an accepted chip.
test('DH-1728 #2: three accepted decisions show as three compact rows with a readable date, title and task', async () => {
  const html = await decisionsView(three());
  const rows = rowsOf(section(html, 'Project decisions'));
  assert.equal(rows.length, 3);
  // DH-2880: newest first, so the latest recorded of one moment leads.
  [...rows].reverse().forEach((row, i) => {
    const summary = summaryOf(row);
    const parts = ['<time class="decision-date" datetime="2026-11-13T22:57:15.648Z">13 Nov 2026</time>', `Choice ${i + 1} &lt;b&gt;bold&lt;/b&gt;`, 'href="/p/shop/task/DH-1"'];
    for (const part of parts) assert.ok(summary.includes(part), `the row of choice ${i + 1} holds ${part}: ${summary}`);
    assert.ok(!summary.includes('stage-tag') && !summary.includes('decision-summary'), `no accepted chip and no row sentence: ${summary}`);
    assert.ok(!summary.includes('Context') && !summary.includes('Use way'), 'neither the Decision nor the Context section');
    assert.doesNotMatch(visibleText(row), /decision-\d/, 'no decision-N text on a row');
  });
  assert.ok(!html.includes('Earlier decisions'), 'no Earlier decisions line when none is superseded');
});

test('DH-1728 #3: a superseded decision shows only under a closed Earlier decisions (1), naming its replacement', async () => {
  const data = { decisions: [dated(1, { status: 'superseded', superseded_by: 'decision-2' }), dated(2, { supersedes: 'decision-1' }), dated(3, { partly_superseded_by: 'decision-2' })], unavailable: [], taskIds: new Set(['DH-1']) };
  const part = section(await decisionsView(data), 'Project decisions');
  const earlier = /<details class="more"><summary>Earlier decisions \(1\)<\/summary>([\s\S]*)<\/details>/.exec(part);
  assert.ok(earlier, 'one closed Earlier decisions (1) fold');
  const inside = rowsOf(earlier[1]);
  assert.equal(inside.length, 1);
  assert.ok(inside[0].includes('Choice 1 '), 'the superseded decision is the folded one');
  assert.ok(summaryOf(inside[0]).includes('Replaced by <a class="decision-link" href="/p/shop/decision/decision-2">Choice 2 &lt;b&gt;bold&lt;/b&gt;</a>'), 'its row names its replacement');
  const current = rowsOf(part.slice(0, part.indexOf('<details class="more"><summary>Earlier decisions')));
  assert.deepEqual(current.map((r) => /Choice (\d)/.exec(summaryOf(r))[1]), ['3', '2'], 'the superseded one is not among the current rows; a partly superseded one stays');
});

test('DH-1728 #4: an unfolded row and the decision\'s own page read Decision, then Consequences, with Context folded and a readable date', async () => {
  const row = rowsOf(await decisionsView(three())).find((r) => summaryOf(r).includes('Choice 1 '));
  const page = await route(three(), ['decision', 'decision-1']);
  for (const [html, h] of [[row.slice(row.indexOf('</summary>')), 'h3'], [page, 'h2']]) {
    const at = [`<${h}>Decision</${h}><p>Use way 1 for everything. Then a second sentence.</p>`, `<${h}>Consequences</${h}><p>Consequence 1.</p>`, '<summary>Context</summary><p>Context 1 opens with background. And more.</p>'].map((x) => html.indexOf(x));
    assert.ok(at.every((n) => n >= 0) && at[0] < at[1] && at[1] < at[2], `Decision, Consequences, then Context: ${html}`);
    assert.match(html, /<details class="more record-context"><summary>Context<\/summary>/, 'Context sits in a closed fold');
  }
  assert.ok(page.includes('>13 Nov 2026</time>') && !visibleText(page).includes('2026-11-13T'), 'the page shows the date as 13 Nov 2026');
  assert.ok(page.indexOf('<h2>Decision</h2>') < page.indexOf('Stable link'), 'the Decision comes before the stable link');
  assert.ok(row.includes('href="/p/shop/decision/decision-1"'), 'the unfolded row links the decision\'s own page');
});

// DH-1830 changed this test: a row carries no Decision text at all, so no quotation can show on it.
test('DH-1728 #5: a quotation never shows on a row, and rows wrap within a narrow screen', async () => {
  const data = { decisions: [
    dated(1, {}, { decision: 'The open backlog is consolidated to 41 tasks of decision-1, after the owner said on 2026-11-14: "we have too many". Later.' }),
    dated(2, {}, { decision: 'The owner said “do it now”. Later.' }),
    dated(3, {}, { decision: "Keep the owner's pin as it is. Later." }),
  ], unavailable: [], taskIds: new Set(['DH-1']) };
  const [apostrophe, bare, comma] = rowsOf(await decisionsView(data)).map(summaryOf);
  assert.ok(!comma.includes('consolidated') && !comma.includes('too many') && comma.includes('Choice 1 '), `no Decision text, the title leads: ${comma}`);
  assert.ok(!bare.includes('decision-summary') && !bare.includes('do it') && bare.includes('Choice 2 '), `no Decision text, the title leads: ${bare}`);
  assert.ok(!apostrophe.includes('pin as it is') && apostrophe.includes('Choice 3 '), `no Decision text, the title leads: ${apostrophe}`);
  const style = DECISIONS_VIEW.style;
  assert.ok(!/nowrap|text-overflow/.test(style), 'no row text is kept on one line');
  assert.match(style, /\.decision-rows\{[^}]*grid-template-columns:minmax\(0,1fr\)/, 'the row list never grows past its column');
  assert.match(style, /\.decision-rows>li\{[^}]*min-width:0[^}]*overflow-wrap:anywhere/, 'a row wraps long words');
  assert.match(style, /\.decision-row>details>summary[^{]*\{[^}]*flex-wrap:wrap/, 'a row\'s parts wrap');
});

test('DH-1830 #2: a closed row says its decision once: date, title and task, with the Decision text only in the unfolded record', async () => {
  for (const row of rowsOf(await decisionsView(three()))) {
    const n = /Choice (\d)/.exec(summaryOf(row))[1];
    const summary = summaryOf(row);
    assert.ok(!summary.includes('decision-summary') && !summary.includes(`Use way ${n} for everything`), `no Decision text in the summary: ${summary}`);
    assert.equal(row.split(`Use way ${n} for everything`).length - 1, 1, 'the Decision text shows once, in the unfolded record');
    assert.ok(summary.includes('13 Nov 2026') && summary.includes(`Choice ${n} &lt;b&gt;bold&lt;/b&gt;`) && summary.includes('href="/p/shop/task/DH-1"'), summary);
  }
});

test('DH-1830 #3: a row shows a status chip only when the decision is not accepted', async () => {
  const data = { decisions: [dated(1), dated(2, { status: 'proposed' }), dated(3, { status: 'superseded', superseded_by: 'decision-1' })], unavailable: [], taskIds: new Set(['DH-1']) };
  const byChoice = Object.fromEntries(rowsOf(await decisionsView(data)).map((row) => [/Choice (\d)/.exec(summaryOf(row))[1], summaryOf(row)]));
  assert.ok(!byChoice[1].includes('stage-tag'), `an accepted row has no chip: ${byChoice[1]}`);
  assert.ok(byChoice[2].includes('<span class="stage-tag">proposed</span>'), byChoice[2]);
  assert.ok(byChoice[3].includes('<span class="stage-tag">superseded</span>'), byChoice[3]);
});

test('DH-1830 #4: Consequences written as "- " lines read as a list on an unfolded row and on the decision\'s own page, markup escaped', async () => {
  const data = { decisions: [dated(1, {}, { consequences: '- First <b>one</b>.\n- Second.' })], unavailable: [], taskIds: new Set(['DH-1']) };
  const list = '<ul><li>First &lt;b&gt;one&lt;/b&gt;.</li><li>Second.</li></ul>';
  const row = rowsOf(await decisionsView(data))[0];
  const page = await route(data, ['decision', 'decision-1']);
  assert.ok(row.includes(list), `the unfolded row holds the list: ${row}`);
  assert.ok(page.includes(list), `the page holds the list: ${page}`);
  assert.ok(!row.includes('<b>one</b>') && !page.includes('<b>one</b>'), 'markup stays escaped');
});

test('DH-1830 #5: the row date is muted and not bold, so the title leads', () => {
  const rule = /\.decision-rows \.decision-date[^{]*\{([^}]*)\}/.exec(DECISIONS_VIEW.style);
  assert.ok(rule, 'a style rule for the row date');
  assert.match(rule[1], /color:var\(--muted\)/);
  assert.doesNotMatch(rule[1], /font-weight:650/);
});

test('DH-2880: decisions in force and earlier ones each read newest first, one without a readable date last', async () => {
  const old = { status: 'superseded', superseded_by: 'decision-4' };
  const data = { decisions: [
    dated(1, { date: undefined }), dated(2, { date: '2026-10-05T08:00:00.000Z' }), dated(3, { date: 'some day' }), dated(4, { date: '2026-12-01T09:00:00.000Z' }), dated(5, { date: '2026-11-13' }),
    dated(6, { ...old, date: undefined }), dated(7, { ...old, date: '2026-09-01' }), dated(8, { ...old, date: '2026-09-20T10:00:00.000Z' }),
  ], unavailable: [], taskIds: new Set(['DH-1']) };
  const part = section(await decisionsView(data), 'Project decisions');
  const cut = part.indexOf('<details class="more"><summary>Earlier decisions (3)');
  assert.ok(cut > 0, 'the earlier ones keep their fold');
  const choices = (html) => rowsOf(html).map((r) => /Choice (\d)/.exec(summaryOf(r))[1]);
  assert.deepEqual(choices(part.slice(0, cut)), ['4', '5', '2', '3', '1'], 'in force, newest first, the undated last');
  assert.deepEqual(choices(part.slice(cut)), ['8', '7', '6'], 'earlier ones alike');
});

test('DH-2880: the list and a decision\'s own page each say once that hb does not record who decided', async () => {
  const said = /hb does not record who decided/g;
  const list = await decisionsView(three());
  assert.equal(list.match(said)?.length, 1, 'once on the list, not on each row');
  assert.ok(list.search(said) < list.indexOf('<li class="decision-row">'), 'before the first row');
  assert.equal((await route(three(), ['decision', 'decision-1'])).match(said)?.length, 1, 'once on the page');
  assert.doesNotMatch(await decisionsView({ decisions: [], unavailable: [], taskIds: new Set() }), said, 'an empty list needs no such note');
});
