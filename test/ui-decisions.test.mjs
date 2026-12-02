// DH-1228: the hb page's read-only Decisions view. Fixtures are real harness projects whose installed backlog script reads
// their own ledger; receipts the commands cannot write (an owner acceptance in a person's words, an answered question, an
// unreadable file) are committed to the ledger by hand, as DH-1114's tests do. All words are synthetic. The console is a
// fake child process; no network, browser or real Archon.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, refine, setup, snapshot, task, taskPath, writeJsonFile } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { noMetrics } from './ui-page-helpers.mjs';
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
    say: (line) => said.push(line), note: () => {}, consoleWaitMs: 5, pollMs: 2, metrics: noMetrics,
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

const ask = (project, id, text) => {
  const file = taskPath(project, id);
  const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  fs.writeFileSync(file, `${raw.trimEnd()}\n\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] ${text}\n<!-- SECTION:HB_QUESTIONS:END -->\n`);
  task(project, ['save', id, '--json'], { as: CO });
};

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

test('person decisions show the said person, words, source and time with the recording actor kept apart', async () => {
  const p = ledgerFixture('alpha');
  await withPage([install(p, 'shop')], async (read) => {
    const html = await read('/p/shop/decisions');
    const rows = Object.fromEntries([...section(html, 'Approvals, acceptances, rejections and answers').matchAll(/<li class="record[^"]*">([\s\S]*?)<\/li>/g)].map((m) => [m[1].match(/href="\/p\/shop\/task\/(DH-\d)"/)?.[1] + m[1].match(/<span class="type">([^<]*)/)[1], m[1]]));
    const approval = rows['DH-1PO approval'];
    assert.ok(approval.includes('<strong>human:ann</strong> said: <q>alpha approve &lt;i&gt;now&lt;/i&gt; &amp; go</q>'), 'the PO approval shows the person and exact words, escaped');
    assert.ok(approval.includes('source: chat 2026-11-27 (synthetic)'));
    assert.ok(approval.includes('recorded by claude:coord'), 'the recording actor is shown apart');
    assert.match(approval, /<span class="who"><time datetime="(20\d\d-\d\d-\d\dT[\d:.]+Z)" title="\1">[^<]+<\/time><\/span>/, 'the receipt time is shown as a relative time, the full time on hover');
    const accepted = rows['DH-2Owner acceptance'];
    assert.ok(accepted.includes('<strong>human:ann</strong> said: <q>alpha accepted, thank you</q>') && accepted.includes('recorded by claude:coord'));
    assert.ok(accepted.includes('2026-11-27T10:00:00.000Z'));
    const rejected = rows['DH-3Owner rejection'];
    assert.ok(rejected.includes('<strong>human:bob</strong> said: <q>alpha not like this</q>') && rejected.includes('source: chat 2026-11-27 (synthetic, bob)'));
    assert.ok(rejected.includes('recorded by codex:scribe'), 'an actor recording somebody else\'s words is named separately from the person');
  });
});

test('channel-only decisions and answers to an earlier task version show from the pinned revision after the ledger advances', async () => {
  const p = ledgerFixture('alpha');
  await withPage([install(p, 'shop')], async (read) => {
    const before = await read('/p/shop/decisions');
    // The ledger moves on after the page's pin: a new receipt and a new decision reach the remote and this checkout.
    commitToLedger(p.project, Object.fromEntries([handReceipt(receipt('DH-3', 'po-decision', '2026-11-28T09:00:00.000Z', ANN, { outcome: 'approve', taskVersion: VERSION, channel: 'chat: after-the-pin' }), '12121212')]));
    decide(p.project, { title: 'after-the-pin decision', context: 'c', decision: 'd' });
    git(p.project, 'fetch', '-q', 'origin');
    const html = await read('/p/shop/decisions');
    assert.equal(html, before, 'the page keeps its pinned revision');
    assert.ok(!html.includes('after-the-pin'));
    const declined = html.match(/<li class="record decision-row"><details class="record-more"><summary><span class="type">PO decline<\/span>[\s\S]*?<\/li>/)[0];
    assert.ok(declined.includes('Channel: chat: alpha not yet &lt;b&gt;please&lt;/b&gt;'), 'a decision with no said person shows its stored channel text, escaped');
    assert.ok(declined.includes('recorded by human:ann') && !declined.includes('said:'));
    const answer = html.match(/<li class="record answer">(?:(?!<\/li>)[\s\S])*which option\?[\s\S]*?<\/li>/)[0];
    assert.ok(answer.includes('<strong>Question:</strong> coordinator: alpha which option?'));
    assert.ok(answer.includes('<strong>Criterion 1:</strong> alpha use option A'));
    assert.ok(answer.includes(`answered task version ${VERSION.slice(0, 12)}`), 'an answer to an earlier task version shows the version it answered');
    assert.ok(answer.includes('recorded by human:ann') && !answer.includes('said:') && !answer.includes('Channel:'), 'an answer records no person, words source or channel');
    assert.ok(html.includes('<strong>Done:</strong> alpha nothing more to do'));
    assert.ok(!html.includes('finding answer'), 'a PO answer to a review finding is not listed');
  });
});

test('two projects with colliding task and decision ids stay separate, and an open question is never an answer', async () => {
  const a = ledgerFixture('alpha');
  const b = ledgerFixture('bravo');
  ask(a.project, 'DH-2', 'material: owner: alpha-open-question');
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
    assert.ok(!shop.includes('alpha-open-question'), 'the open question is not an answer');
    assert.ok(shop.includes('alpha which option?') && shop.includes('alpha is it done?'), 'answered questions are listed');
  });
});

test('a receipt that cannot be parsed or lacks its fields is named from the pinned revision and shows nothing', async () => {
  const p = ledgerFixture('alpha');
  commitToLedger(p.project, {
    'receipts/DH-1/20261127T140000000Z-po-decision-bad00001.json': '{ not json <b>raw</b>',
    ...Object.fromEntries([handReceipt({ ...receipt('DH-2', 'po-decision', '2026-11-27T14:30:00.000Z', ANN, { outcome: 'approve', taskVersion: VERSION }), channel: undefined }, 'bad00002')]),
  });
  const history = task(p.project, ['history', '--task', 'DH-1', '--json']).history.concat(task(p.project, ['history', '--task', 'DH-2', '--json']).history);
  assert.ok(!history.some((r) => String(r.receipt).includes('bad00001')), 'the unparseable file never reaches hb task history');
  await withPage([install(p, 'shop')], async (read) => {
    const html = await read('/p/shop/decisions');
    const named = section(html, 'Not shown') || html.slice(html.indexOf('Not shown'));
    assert.ok(named.includes('receipts/DH-1/20261127T140000000Z-po-decision-bad00001.json') && /not valid JSON/.test(named), 'the unparseable file is named');
    assert.ok(named.includes('receipts/DH-2/20261127T143000000Z-po-decision-bad00002.json') && /missing channel/.test(named), 'the file without a channel is named');
    assert.ok(!html.includes('<b>raw</b>') && !html.includes('{ not json'), 'nothing of the unreadable text is shown');
    assert.equal((html.match(/<span class="type">PO approval<\/span>/g) ?? []).length, 1, 'no decision row is invented from either file');
  });
});

// DH-1285: 250 PO approvals, one a minute, so the newest-first order is known.
const pagedFixture = () => snapshot('ui-decisions paged', () => {
  const p = setup(1);
  commitToLedger(p.project, Object.fromEntries(Array.from({ length: 250 }, (_, i) => handReceipt(receipt('DH-1', 'po-decision', new Date(Date.UTC(2026, 10, 27, 0, i)).toISOString(), ANN, { outcome: 'approve', taskVersion: VERSION, channel: `chat: paged-${i}` }), String(i).padStart(8, '0')))));
  return p;
});

test('DH-1285: the Decisions list shows 100 receipt rows a page, newest first, with a link to the next page', async () => {
  const p = pagedFixture();
  await withPage([install(p, 'shop')], async (read) => {
    const channels = (html) => [...section(html, 'Approvals, acceptances, rejections and answers').matchAll(/Channel: chat: paged-(\d+)/g)].map((m) => Number(m[1]));
    const first = await read('/p/shop/decisions');
    assert.ok(Buffer.byteLength(first) <= 300000, `the first page is at most 300 KB (${Buffer.byteLength(first)})`);
    assert.deepEqual(channels(first), Array.from({ length: 100 }, (_, i) => 249 - i), 'the first page holds the 100 newest rows');
    assert.ok(hrefs(first).includes('/p/shop/decisions?page=2'), 'the first page links the next');
    const second = await read('/p/shop/decisions?page=2');
    assert.deepEqual(channels(second), Array.from({ length: 100 }, (_, i) => 149 - i));
    assert.ok(hrefs(second).includes('/p/shop/decisions?page=3'));
    const third = await read('/p/shop/decisions?page=3');
    assert.deepEqual(channels(third), Array.from({ length: 50 }, (_, i) => 49 - i), 'the last page holds the last 50 rows');
    assert.ok(!hrefs(third).some((h) => h.includes('?page=')), 'the last page links no further page');
  });
});

test('each receipt row is one summary line that opens to the words, source and task version', async () => {
  const p = ledgerFixture('alpha');
  await withPage([install(p, 'shop')], async (read) => {
    const rows = [...section(await read('/p/shop/decisions'), 'Approvals, acceptances, rejections and answers').matchAll(/<li class="record [^"]*">([\s\S]*?)<\/li>/g)].map((m) => m[1]);
    assert.equal(rows.length, 6, 'every approval, acceptance, rejection, decline and answer is a row');
    const hidden = {
      'alpha approve &lt;i&gt;now&lt;/i&gt; &amp; go': 1, 'alpha accepted, thank you': 1, 'alpha not like this': 1, 'chat 2026-11-27 (synthetic)': 2,
      'chat 2026-11-27 (synthetic, bob)': 1, 'alpha not yet &lt;b&gt;please&lt;/b&gt;': 1, 'alpha which option?': 1, 'alpha nothing more to do': 1, 'task version ': 5,
    };
    const seen = Object.fromEntries(Object.keys(hidden).map((k) => [k, 0]));
    for (const row of rows) {
      const m = /^<details class="record-more"><summary>([\s\S]*?)<\/summary>([\s\S]*)<\/details>$/.exec(row);
      assert.ok(m, `the row is a closed details element: ${row}`);
      const [, summary, more] = m;
      assert.match(summary, /<span class="type">[^<]+<\/span>/, 'the summary names the kind');
      assert.match(summary, /href="\/p\/shop\/task\/DH-\d"/, 'the summary links the task');
      assert.match(summary, /<span class="who"><time datetime="(20\d\d-\d\d-\d\dT[\d:.]+Z)" title="\1">[^<]+<\/time><\/span>/, 'the summary shows the time');
      assert.match(summary, /recorded by /, 'the summary names who recorded it');
      for (const text of Object.keys(hidden)) {
        assert.ok(!summary.includes(text), `the summary does not show ${text}`);
        if (more.includes(text)) seen[text] += 1;
      }
    }
    for (const [text, n] of Object.entries(hidden)) assert.ok(seen[text] >= n, `${text} shows in ${n} opened row(s), got ${seen[text]}`);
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

// In-process: 30 decisions and 30 receipt rows, as readDecisionData gives them, at a known ledger revision.
const many = () => ({
  decisions: Array.from({ length: 30 }, (_, i) => ({ id: `decision-${i + 1}`, fields: { title: `Choice ${i + 1}`, status: 'accepted' }, sections: {} })),
  rows: Array.from({ length: 30 }, (_, i) => ({ file: `receipts/DH-1/r${i}.json`, kind: 'po-decision', task: 'DH-1', at: `2026-11-27T10:${String(i).padStart(2, '0')}:00.000Z`, actor: CO, outcome: 'approve', channel: 'chat' })),
  unreadable: [], unavailable: [], taskIds: new Set(['DH-1']),
});
// The list route over preloaded data: a folder with no state reads no task script and verifies no drift.
const decisionsView = (data) => DECISIONS_VIEW.route({ project: { key: 'shop', name: 'shop', ledger: 'abc123def4567890', dir: path.join(TEST_TMP, 'ui-decisions-no-project'), decisionData: data }, parts: ['p', 'shop', 'decisions'] });

test('fold: of 30 decisions and 30 receipt rows 8 of each show, the rest in a closed Show 22 more toggle', async () => {
  const html = await decisionsView(many());
  for (const [title, row] of [['Project decisions', '<li class="card decision-card"'], ['Approvals, acceptances, rejections and answers', '<li class="record ']]) {
    const part = section(html, title);
    assert.equal(outsideDetails(part).split(row).length - 1, 8, `${title}: at most 8 rows outside a details element`);
    const fold = /<details class="fold"><summary>Show 22 more<\/summary>([\s\S]*)<\/details>$/.exec(part);
    assert.ok(fold, `${title}: one Show 22 more toggle`);
    assert.equal(fold[1].split(row).length - 1, 22, `${title}: the toggle holds the other 22`);
  }
  assert.ok(!html.includes('<details class="fold" open'), 'the toggles are closed');
});

test('lead: one plain line with no read-when-started text, and the ledger revision only inside a details element', async () => {
  const html = await decisionsView(many());
  const lead = /<p class="lead">([^<]*)<\/p>/.exec(html);
  assert.ok(lead, 'the lead is one plain line');
  assert.ok(!html.includes('read when this page started'), 'no read-when-started text');
  assert.ok(!outsideDetails(html).includes('abc123def456'), 'no ledger hash outside a details element');
  assert.ok(html.includes('abc123def456'), 'the ledger revision stays inside the toggle');
});

// DH-1377: the list's row times read as relative times at the request time, the full time in the title.
const NOW = Date.parse('2026-11-27T10:30:00.000Z');
const listAt = (data, now) => DECISIONS_VIEW.route({ project: { key: 'shop', name: 'shop', ledger: 'abc123def4567890', dir: path.join(TEST_TMP, 'ui-decisions-no-project'), decisionData: data }, parts: ['p', 'shop', 'decisions'], ctx: { now } });
const summaries = (html) => [...section(html, 'Approvals, acceptances, rejections and answers').matchAll(/<summary><span class="type">[\s\S]*?<\/summary>/g)].map((m) => m[0]);

test('DH-1377: each receipt row shows its time as N min ago with the full time on hover, never the bare ISO', async () => {
  const data = { ...many(), rows: many().rows.slice(0, 3) };
  const rows = summaries(await listAt(data, NOW));
  assert.equal(rows.length, 3);
  rows.forEach((summary, i) => {
    const iso = data.rows[i].at;
    assert.ok(summary.includes(`<time datetime="${iso}" title="${iso}">${30 - i} min ago</time>`), summary);
    assert.ok(!summary.replace(/<[^>]*>/g, '').includes(iso), `no bare ISO is visible: ${summary}`);
  });
});

test('DH-1377: a row with a missing or unreadable time shows the dash with its reason, not the raw value', async () => {
  const [base] = many().rows;
  const data = { ...many(), rows: [{ ...base, at: 'yesterday-ish' }, { ...base, at: undefined }] };
  const [bad, missing] = summaries(await listAt(data, NOW));
  assert.ok(bad.includes('<span class="dash" title="unreadable time yesterday-ish">—</span>'), bad);
  assert.ok(!bad.replace(/<[^>]*>/g, '').includes('yesterday-ish'), 'the raw value is not shown as the time');
  assert.ok(missing.includes('<span class="dash" title="no time recorded">—</span>'), missing);
});

test('DH-1377: the list fills the content width while the single decision keeps the capped .detail', async () => {
  const html = await listAt(many(), NOW);
  assert.ok(html.includes('<div class="detail full">'), 'the list wrapper is marked full');
  assert.match(DECISIONS_VIEW.style, /\.detail\.full\{max-width:none\}/, 'the list wrapper is not capped at 960 px');
  const one = await DECISIONS_VIEW.route({ project: { key: 'shop', name: 'shop', ledger: 'abc123def4567890', dir: path.join(TEST_TMP, 'ui-decisions-no-project'), decisionData: many() }, parts: ['p', 'shop', 'decision', 'decision-1'], ctx: { now: NOW } });
  assert.ok(one.includes('<div class="detail">') && !one.includes('detail full'), 'the single decision keeps the shared .detail');
});
