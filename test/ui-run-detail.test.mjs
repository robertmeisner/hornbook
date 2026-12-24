// DH-1230: the read-only run detail of hb ui, on synthetic runs (test/ui-run-detail-helpers.mjs) served by a page against a
// stub console. No model call, no real Archon, no browser and not the person's homes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { once } from 'node:events';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import http from 'node:http';
import test from 'node:test';
import path from 'node:path';
import vm from 'node:vm';
import { git, setup, snapshot } from './backlog-helpers.mjs';
import { statePath } from '../src/names.mjs';
import { namedArtifacts } from '../src/ui-run-detail.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { ID, KEY_LINE, LONG_CALL, detailFixture } from './ui-run-detail-helpers.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { EventEmitter, MIN, T0, box, get, install, iso, optionsFor, output, page, pageUrl, runObject, writeJournal } from './ui-workflow-helpers.mjs';

let f;
test.before(async () => {
  f = await detailFixture();
  f.detail = await page(f.url, `/p/shop/workflows/run/${ID(1)}`);
  f.bigPage = await page(f.url, `/p/shop/workflows/run/${ID(5)}`);
});
test.after(() => f?.close());

const section = (body, id) => body.slice(body.indexOf(`id="${id}"`)).split('</section>')[0];
const stepDetail = (body, step) => body.slice(body.indexOf(`<details class="step-detail" id="step-${step}"`)).split('</details>\n')[0];
const stepRow = (body, step) => section(body, 'steps').match(new RegExp(`<tr data-step="${step}">([\\s\\S]*?)</tr>`))[1];

test('stable address: a Workflows row opens the run page, which carries its stable link and the detail', async () => {
  const list = await page(f.url, '/p/shop/workflows');
  assert.ok(list.includes(`href="/p/shop/workflows/run/${ID(1)}"`), 'the Workflows row links the run');
  assert.ok(f.detail.includes(`<a class="stable-link" href="/p/shop/workflows/run/${ID(1)}">`));
  for (const id of ['steps', 'log', 'artifacts']) assert.ok(f.detail.includes(`<section class="panel run-detail" id="${id}">`), `${id} section`);
});

test('binding: each step shows its provider, model and effort once, a dash with its reason for no value and a mark on a difference', async () => {
  const impl = stepRow(f.detail, 'implement');
  assert.ok(impl.includes('<td>claude</td><td>opus <span class="muted">(claude-opus-5-5)</span></td><td>high</td>'), 'one provider, the requested model with the model it resolved to, and one effort');
  assert.ok(!impl.includes('differs'), 'no difference without two recorded values');
  const review = stepRow(f.detail, 'review');
  assert.ok(review.includes('<span class="pair">bound gpt-6.2-sol</span><span class="pair">reported gpt-6.1</span> <span class="chip differs">differs</span>'));
  assert.ok(review.includes('<td>xhigh</td>'), 'an effort only the binding holds shows once');
  const gaps = await page(f.url, `/p/shop/workflows/run/${ID(2)}`);
  const none = '<td><span class="dash" title="the run record holds no value">—</span></td>';
  assert.ok(stepRow(gaps, 'review').includes(`<td>codex</td><td>gpt-6.2-sol</td>${none}`), 'a value recorded nowhere is one dash with its reason');
  assert.ok(stepRow(gaps, 'verify').includes(`<td>codex</td><td>gpt-6.1</td>${none}`), 'an unbound step shows what its record holds');
});

test('instruction: the step table says which text each step got, and a dash with its reason for a run without the record', async () => {
  const cell = (value) => `<td data-label="Instruction">${value}</td>`;
  assert.ok(section(f.detail, 'steps').includes('<th>Instruction</th>'), 'the column has its name');
  assert.ok(stepRow(f.detail, 'implement').includes(cell('short')));
  assert.ok(stepRow(f.detail, 'review').includes(cell('full')));
  const old = await page(f.url, `/p/shop/workflows/run/${ID(2)}`);
  for (const step of ['implement', 'review', 'verify']) assert.ok(stepRow(old, step).includes(cell('<span class="dash" title="the run record does not say which text this step got">—</span>')), step);
});

// A number cell names its column (DH-2743). `dashed` is one with no value, which says why on hover.
const num = (name, value) => `<td class="num" data-label="${name}">${value}</td>`;
const dashed = (name, reason) => num(name, `<span class="dash" title="${reason}">—</span>`);

test('tools: per-step counts, failures and durations equal the extraction, with command lines, tool names and the differing recorded total', () => {
  const review = stepRow(f.detail, 'review');
  assert.ok(review.includes('3 <span class="pair">recorded 5</span> <span class="chip differs">differs by 2</span>'), 'recorded total beside the extracted one');
  assert.ok(review.endsWith(num('Failed', 1) + num('Tool time', '7 s')), 'one failure, 2 s + 5 s measured');
  const impl = stepRow(f.detail, 'implement');
  assert.ok(impl.includes(num('Tool calls', 4) + num('Failed', 1)), 'equal recorded total: no difference shown');
  const codex = stepDetail(f.detail, 'review');
  assert.ok(codex.includes(`<tr data-tool="git"><td>git</td>${num('Calls', 1)}${num('Failed', 0)}${num('Time', '2 s')}${dashed('Unmeasured', 'every call of this tool was timed')}</tr>`));
  assert.ok(codex.includes(`<tr data-tool="npm test"><td>npm test</td>${num('Calls', 1)}${num('Failed', 1)}${num('Time', '5 s')}`));
  assert.ok(codex.includes(dashed('Time', 'no call of this tool was timed') + num('Unmeasured', '1 not measured')), 'the unterminated command has no duration');
  for (const line of ['git status --short', 'npm test -- test/a.test.mjs', `cat ${f.main.art}/notes/plan.md`]) assert.ok(codex.includes(`<code>${line}</code>`), line);
  const claude = stepDetail(f.detail, 'implement');
  for (const name of ['Read', 'Skill', 'git', 'npm test']) assert.ok(claude.includes(`<tr data-tool="${name}">`), name);
  for (const name of ['Read', 'Bash', 'Skill']) assert.ok(claude.includes(`<li data-call="${name}"`), `${name} is named in the call list`);
  assert.ok(claude.includes(`<tr data-tool="Read"><td>Read</td>${num('Calls', 1)}${num('Failed', 1)}${num('Time', '1 s')}`), 'the blocked read failed');
  assert.ok(claude.includes('<code>git status</code>') && claude.includes('<code>Skill hb-delivery:hb-delivery</code>'));
  assert.match(f.detail, /<p class="totals">Run: 7 tool calls · 2 failed · [^<]* · 1 not measured<\/p>/, 'per-run totals');
});

test('log: Archon rows and the Claude transcript in one time order, tool outputs collapsed, search by text', async () => {
  const log = section(f.detail, 'log');
  const order = ['Implement-Message-Marker', 'Review-Message-Marker', '<code>git status --short</code>', '<code>git status</code>'].map((m) => log.indexOf(m));
  assert.ok(order.every((i) => i > 0), 'all entries shown');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'time order across both sources');
  assert.ok(log.includes('<details class="tool"><summary><code>git status</code>'), 'tool calls are closed details');
  assert.ok(!/<details class="tool" open/.test(log));
  assert.ok(log.indexOf('Tool-Output-Marker') > log.indexOf('<details class="tool"><summary><code>git status</code>'), 'the output sits inside it');
  assert.ok(!log.includes('Decoy-Session-Marker') && !log.includes('Session-Context-Secret'), 'only recorded sessions and no session context');
  const found = section(await page(f.url, `/p/shop/workflows/run/${ID(1)}?q=review-message`), 'log');
  assert.match(found, /1 of \d+ entries match/);
  assert.ok(found.includes('Review-Message-Marker') && !found.includes('Implement-Message-Marker'));
  assert.ok(found.includes('value="review-message"'));
});

// DH-1473: the log and the artifacts are folds. `entries` lists the numbers of the big run's entries in page order.
const entries = (html) => [...html.matchAll(/Entry-(\d{4})-End/g)].map((m) => Number(m[1]));
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test('log fold: a 5,000-entry log is a closed fold of its newest 200 entries with a link to the full log', () => {
  const log = section(f.bigPage, 'log');
  assert.ok(log.includes('<form class="search"'), 'the search box stays outside the fold');
  assert.ok(log.indexOf('<form class="search"') < log.indexOf('<details class="log-fold">'));
  assert.match(log, /<details class="log-fold"><summary>5,000 entries<\/summary>/, 'a closed fold with the separated count');
  assert.deepEqual(entries(log), range(4801, 5000), 'the newest 200 entries in time order');
  assert.ok(log.includes('<a href="?log=full#log">Show the full log</a>'));
});

test('log fold: ?log=full opens the fold on the newest 2,000 entries and names the rest; a search opens it too', async () => {
  const full = section(await page(f.url, `/p/shop/workflows/run/${ID(5)}?log=full`), 'log');
  assert.match(full, /<details class="log-fold" open><summary>5,000 entries<\/summary>/);
  assert.deepEqual(entries(full), range(3001, 5000), 'the newest 2,000 entries in time order');
  assert.match(full, /the earlier 3,000 entries are not shown/);
  assert.ok(!full.includes('Show the full log'));
  const found = section(await page(f.url, `/p/shop/workflows/run/${ID(5)}?q=Entry-49`), 'log');
  assert.match(found, /<details class="log-fold" open><summary>100 of 5,000 entries match<\/summary>/, 'a search result is never hidden');
  assert.deepEqual(entries(found), range(4900, 4999));
});

test('artifacts fold: a closed fold with the file count, transcript and summary files first, then the rest in name order', () => {
  const list = section(f.bigPage, 'artifacts');
  assert.match(list, /<h2>Artifacts<\/h2><details class="artifacts-fold"><summary>5 files<\/summary>/);
  assert.deepEqual([...list.matchAll(/<tr data-file="([^"]+)"/g)].map((m) => m[1]), ['claude-transcript.jsonl', 'summary.md', 'a.txt', 'run-record.json', 'z.txt']);
});

test('components: hooks with their outcome, skills and plugins in the tool list and log, and an Archon-log step names outcomes unavailable', () => {
  const claude = stepDetail(f.detail, 'implement');
  for (const c of ['read-guard', 'rtk', 'policy']) assert.ok(claude.includes(`<tr data-component="${c}" data-kind="hook">`), c);
  assert.match(claude, /data-component="read-guard" data-kind="hook">.*?<td class="num" data-label="Blocked">1 \(read-limit\)<\/td>/, 'a block with its category');
  assert.match(claude, /data-component="rtk" data-kind="hook">.*?<td class="num" data-label="Blocked">0<\/td><td class="num" data-label="Rewrote">1<\/td>/, 'a rewrite');
  assert.match(claude, /data-component="hb-delivery:hb-delivery" data-kind="skill">/, 'the skill used');
  assert.ok(claude.includes(dashed('Allowed', 'only a hook allows, blocks or rewrites')), 'a skill has no hook outcome, and the dash says so');
  assert.ok(claude.includes('Skills loaded: <span class="chip skill">hb-delivery:hb-delivery</span>'));
  assert.ok(claude.includes('Plugins loaded: <span class="chip plugin">hb-read-guard</span>'));
  const log = section(f.detail, 'log');
  assert.ok(log.includes('<strong class="o-blocked">blocked</strong> · Guard-Reason-Marker has 612 lines (limit 500).'), 'blocked with its reason');
  assert.ok(log.includes('hook rtk: <strong class="o-rewrote">rewrote</strong> · <code>rtk git status</code>'), 'a rewrite with its command');
  assert.ok(log.includes('hook project-hook: <strong class="o-allowed">allowed</strong>'), 'an allowed project hook');
  assert.ok(log.includes('hook policy: <strong class="o-ran">ran</strong>'), 'the policy session hook');
  assert.ok(log.includes('loaded <span class="chip skill">hb-delivery:hb-delivery</span> <span class="chip plugin">hb-read-guard</span>'));
  const codex = stepDetail(f.detail, 'review');
  assert.ok(codex.includes('Block reasons and rewrites: unavailable'));
  assert.ok(codex.includes(num('Blocked', 'unavailable') + num('Rewrote', 'unavailable')), 'the Archon hook row names both unavailable');
  assert.ok(log.includes('hook rtk hook codex: succeeded, exit 0 <span class="muted">(block reason and rewrite unavailable in the Archon log)</span>'));
});

test('JSON command escapes delimit artifact names without adding path segments', () => {
  const command = 'cat $ARTIFACTS_DIR/check.log\ncat $ARTIFACTS_DIR/next.log';
  const entries = [
    { kind: 'tool', step: 'check', command, input: JSON.stringify({ command }) },
    { kind: 'tool', step: 'read', input: JSON.stringify({ command: 'cat "C:\\Runs\\A\\notes\\quoted.md"' }) },
  ];
  assert.deepEqual(namedArtifacts({ entries, reported: {} }, { dir: 'C:\\Runs\\A', recorded: '/runs/A' }), new Map([
    ['check.log', 'check'], ['next.log', 'check'], ['notes/quoted.md', 'read'],
  ]));
});

test('Windows artifact references retain relative names and the first naming step', () => {
  const dir = 'C:\\Runs\\A';
  const recorded = 'D:\\Recorded Runs\\A';
  const entries = [
    { kind: 'tool', step: 'review', command: `cat ${dir}\\notes\\plan.md $ARTIFACTS_DIR/check.log` },
    { kind: 'tool', step: 'implement', input: JSON.stringify({
      file_path: `${recorded}\\nested\\Report.md`, previous: `${dir}/notes/plan.md`,
      traversal: `${dir}\\..\\secret`, drive: `${dir}\\D:other`, foreign: `X:\\other\\${dir}\\wrong`,
    }) },
  ];
  const reported = { verify: { output: '${ARTIFACTS_DIR}\\result.json' } };
  assert.deepEqual(namedArtifacts({ entries, reported }, { dir, recorded }), new Map([
    ['notes/plan.md', 'review'], ['check.log', 'review'], ['nested/Report.md', 'implement'], ['result.json', 'verify'],
  ]));
});

test('artifacts: listed with size and time, attached to the naming step, opened in their forms and escaped; a missing file is named', async () => {
  const list = section(f.detail, 'artifacts');
  const row = (rel) => list.match(new RegExp(`<tr data-file="${rel}"[^>]*>([\\s\\S]*?)</tr>`))?.[1] ?? '';
  for (const rel of ['build.log', 'notes/plan.md', 'review.json', 'run-record.json', 'stray.txt']) assert.match(row(rel), /<td class="num">\d+(\.\d)? (B|KB)<\/td><td><time datetime="\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z" title="Modified \d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d UTC">(just now|\d+ (min|h|d) ago)<\/time><\/td>/, rel);
  assert.ok(row('notes/plan.md').includes('<a href="#step-review">review</a>'), 'attached to the step whose command names it');
  assert.ok(row('stray.txt').includes('unattached'));
  assert.ok(row('missing-report.md').includes('missing') && row('missing-report.md').includes('#step-implement'), 'a named missing file');
  assert.ok(section(f.detail, 'log').includes('\\\\missing-report.md'), 'log retains JSON escaping');
  assert.ok(row('link.txt').includes('a link, not opened'));
  assert.ok(stepDetail(f.detail, 'review').includes('Artifacts: <a href="/p/shop/workflows/run/' + ID(1) + '/artifact/notes/plan.md">notes/plan.md</a>'));
  const base = `/p/shop/workflows/run/${ID(1)}/artifact`;
  const json = await page(f.url, `${base}/review.json`);
  assert.ok(json.includes('<details class="j" open><summary>{2}</summary>') && json.includes('<span class="j-string">&quot;Nested-Json-Marker&quot;</span>'));
  const md = await page(f.url, `${base}/notes/plan.md`);
  assert.ok(md.includes('<h2>Plan Heading</h2>') && md.includes('<li>first <strong>bold</strong> item</li>') && md.includes('<li><code>code</code> item</li>'));
  assert.ok(md.includes('&lt;script&gt;alert(&quot;md&quot;)&lt;/script&gt;') && !md.includes('<script>alert'), 'markdown keeps raw HTML as text');
  const text = await page(f.url, `${base}/build.log`);
  assert.ok(text.includes('&lt;b&gt;Bold-Markup-Line&lt;/b&gt; &lt;script&gt;') && !text.includes('<script>alert'), 'markup escaped');
  const hit = await page(f.url, `${base}/build.log?q=needle`);
  assert.ok(hit.includes('1 of 5 lines match') && hit.includes('needle-in-log here') && !hit.includes('line one'));
  const link = await page(f.url, `${base}/link.txt`);
  assert.ok(link.includes('is not shown: a link, not opened') && !link.includes('Outside-Secret-Marker'));
});

test('missing source: an unreadable Archon log and a missing session are named, never counted as zero', async () => {
  const body = await page(f.url, `/p/shop/workflows/run/${ID(2)}`);
  assert.ok(section(body, 'log').includes('<li class="unavailable">Archon log: unreadable</li>'));
  assert.match(section(body, 'log'), /<li class="unavailable">implement transcript: missing[^<]*<\/li>/);
  assert.match(stepRow(body, 'implement'), /unavailable \(missing\)/);
  assert.match(stepRow(body, 'review'), /unavailable \(unreadable\)/);
  assert.match(body, /not counted: (implement|review) unavailable/);
});

test('boundaries: no write route, and another run, a foreign Archon home, another checkout and a path outside the listing are refused', async () => {
  const before = fs.readdirSync(f.ws, { recursive: true }).sort();
  const post = await new Promise((resolve, reject) => {
    const req = http.request(new URL(`/p/shop/workflows/run/${ID(1)}`, f.url), { method: 'POST' }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end('x');
  });
  assert.equal(post, 405);
  const base = `/p/shop/workflows/run/${ID(1)}/artifact`;
  for (const rel of ['..%2F..%2F..%2Flogs%2F' + ID(1) + '.jsonl', 'missing-report.md', 'notes', '.%2Frun-record.json']) assert.equal((await get(`${f.url}${base.slice(1)}/${rel}`)).status, 404, rel);
  assert.equal((await get(`${f.url}p/shop/workflows/run/${ID(2)}/artifact/review.json`)).status, 404, "another run's file");
  assert.equal((await get(`${f.url}p/shop/workflows/run/${ID(9)}/artifact/review.json`)).status, 404, 'a run the journal does not hold');
  assert.ok((await page(f.url, `/p/shop/workflows/run/${ID(3)}`)).includes("Recorded sources are not read: its artifacts folder is outside this page&#39;s Archon home."));
  assert.equal((await get(`${f.url}p/shop/workflows/run/${ID(3)}/artifact/run-record.json`)).status, 404);
  const other = await page(f.url, `/p/shop/workflows/run/${ID(4)}`);
  assert.ok(other.includes('Recorded sources are not read: its Archon workspace belongs to another checkout.'));
  assert.equal((await get(`${f.url}p/shop/workflows/run/${ID(4)}/artifact/other.txt`)).status, 404);
  assert.deepEqual(fs.readdirSync(f.ws, { recursive: true }).sort(), before, 'nothing written');
});

// DH-1322: the run page reads at a glance. `visible` is the text a person reads; `outsideDetails` drops every details element.
const visible = (html) => html.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, ' ');
const outsideDetails = (html) => {
  let prev;
  do { prev = html; html = html.replace(/<details\b[^>]*>(?:(?!<details\b)[\s\S])*?<\/details>/g, ''); } while (html !== prev);
  return html;
};

test('glance: no "not recorded" or "Archon: <status>" is shown, empty values are dashes with a reason, and the run id sits in a toggle', async () => {
  for (const body of [f.detail, await page(f.url, `/p/shop/workflows/run/${ID(2)}`)]) {
    const text = visible(body);
    assert.ok(!text.includes('not recorded'), 'no "not recorded" is shown');
    assert.ok(!/Archon: (running|completed|not listed)/.test(text), 'no "Archon: <status>" line is shown');
  }
  assert.match(f.detail, /<span class="dash" title="[^"]+">—<\/span>/, 'an empty value is a dash with its reason on hover');
  assert.ok(!visible(outsideDetails(f.detail)).includes(ID(1)), 'the run id is not shown outside a details element');
  assert.ok(f.detail.includes(`<code>${ID(1)}</code>`), 'the full run id is shown inside a toggle');
  assert.ok(!/<p class="lead">Run /.test(f.detail), 'the lead no longer opens with the run id');
  const lead = f.detail.slice(f.detail.indexOf('<p class="lead">')).split('</p>')[0];
  assert.ok(!/Verdict|Passed/.test(lead), "the state is the title's badge, not the lead's (DH-1838)");
  assert.match(f.detail, /<h1>hornbook-task <span class="sign sign-done"><span class="sign-icon" aria-hidden="true">✓<\/span>Passed<\/span><\/h1>/, 'the title badge is the one state sign');
});

// DH-1739: a run's page leads with its outcome. `outcome` is the outcome block; `fact` one of its labelled facts as text.
const outcome = (body) => body.match(/<section class="run-outcome-box[^"]*" id="outcome"[\s\S]*?<\/section>/)?.[0] ?? '';
const fact = (body, name) => (outcome(body).match(new RegExp(`<dt>${name}</dt><dd>([\\s\\S]*?)</dd></div>`))?.[1] ?? '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const runPage = (n) => page(f.url, `/p/shop/workflows/run/${ID(n)}`);

test('outcome: a failed run leads with its failing test and the command to run next', async () => {
  const body = await runPage(6);
  const box = outcome(body);
  assert.ok(box, 'the page has an outcome block');
  assert.match(box, /class="run-outcome-box stopped"/, 'a stopped run is marked as one');
  assert.match(box, /<p class="lead">Started <time datetime="2026-12-01T10:00:00.000Z"[^>]*>2026-12-01 10:00 UTC<\/time>, took 5 min 00 s/, 'the start date and time taken');
  assert.ok(body.includes('Blocked</span></h1>') && !/Blocked/.test(box), "the state is the title's badge (DH-1838)");
  const why = fact(body, 'Why it stopped');
  assert.match(why, /Check test \(npm run test:quick\) failed: 1 failing test/, 'the failed check');
  assert.match(why, /test\/fetch-window\.test\.mjs:31 reads inside the window/, 'the one failing test, its file and line');
  assert.ok(box.includes('<code>test/fetch-window.test.mjs:31</code>'));
  assert.equal(fact(body, 'What next'), 'Use hb task fast-lane DH-1 --full --as <coordinator-or-po>, then hb deliver DH-1 for full route repair', 'the suggested command');
  assert.ok(box.includes('<code>hb task fast-lane DH-1 --full --as &lt;coordinator-or-po&gt;</code>'), 'the command is code');
});

test('outcome: a cancelled run gives its stop reason, and its steps that never ran fold into one "not reached" line', async () => {
  const body = await runPage(7);
  assert.match(outcome(body), /class="run-outcome-box stopped"/);
  const why = fact(body, 'Why it stopped');
  assert.match(why, /stopped at implement: the run cancelled while this step was running/, 'the step it stopped at');
  assert.match(why, /Cancel-Reason-Marker: the operator cancelled the run in the console/, 'the recorded reason');
  // DH-1838: a run's page has no run panel; its step graph shows the steps that never ran as not yet.
  assert.ok(!body.includes('<section class="panel run-panel"'), 'no run panel');
  const state = (step) => body.match(new RegExp(`class="flow-bar [^"]*" data-node="${step}"[^>]*data-state="(\\w+)"`))?.[1];
  for (const step of ['checks', 'review', 'finish']) assert.equal(state(step), 'pending', `${step} was not reached`);
  assert.equal(state('prepare'), 'completed');
  assert.equal(state('implement'), 'stopped');
});

test('outcome: a paused run gives its start, since when it is paused and what it waits for', async () => {
  const body = await runPage(8);
  const box = outcome(body);
  assert.match(box, /class="run-outcome-box"/, 'a paused run is not marked as stopped');
  assert.match(box, /Started <time datetime="2026-12-01T10:00:00.000Z"/, 'its start');
  assert.ok(!/took /.test(box), 'a paused run has not finished, so it took no time yet');
  assert.match(box, /<p class="outcome-paused">Paused since <time datetime="2026-12-01T10:03:20.000Z"[^>]*>2026-12-01 10:03 UTC<\/time>, waiting for a decision on coordinator: Decision-Item-Marker<\/p>/);
  assert.ok(!box.includes('Why it stopped'), 'a paused run has not stopped');
  assert.equal(fact(body, 'What next'), `Record each answer, then continue with hb run --answer ${ID(8)} --as <you>`);
});

test('first screen: the outcome block follows the heading, the description is folded and each tool call is one line', async () => {
  const body = await runPage(6);
  const main = body.slice(body.indexOf('<main'));
  const h1 = main.indexOf('<h1>');
  const between = main.slice(main.indexOf('</h1>', h1) + 5, main.indexOf('<section class="run-outcome-box'));
  assert.match(between, /^<a class="how-link"[^>]*>\?<\/a>\n$/, 'only the help link stands between the heading and the outcome');
  for (const later of ['<details class="wf-fold">', '<details class="run-id">', '<section class="panel graph-section">', 'id="steps"', 'id="log"']) {
    assert.ok(main.indexOf(later) > main.indexOf('</section>', h1), `${later} comes after the outcome block`);
  }
  assert.ok(main.includes('<details class="wf-fold"><summary>About this workflow</summary><p class="wf-about">'), 'the description is a closed fold');
  assert.ok(!/<details class="wf-fold" open/.test(main));
  assert.match(body, /@media \(max-width:760px\)\{\.outcome-facts div\{grid-template-columns:minmax\(0,1fr\)\}\}/, 'the facts take one column on a phone');
  // Each call is one line: its summary holds the first line only; the full text is folded.
  const calls = stepDetail(body, 'implement').match(/<ol class="calls">([\s\S]*?)<\/ol>/)?.[1] ?? '';
  const heredoc = calls.match(/<li data-call="[^"]*"[^>]*><details><summary>([\s\S]*?)<\/summary><pre>([\s\S]*?)<\/pre><\/details><\/li>/);
  assert.ok(heredoc, 'a multi-line call is a fold');
  assert.ok(!heredoc[1].includes('\n') && !heredoc[1].includes('Heredoc-Body-Marker'), 'its summary is one line');
  assert.match(heredoc[1], /<code>cat &gt; notes\.md &lt;&lt;&#39;EOF&#39;<\/code> <span class="muted">\+3 lines<\/span>/, 'the first line and how many follow');
  assert.ok(heredoc[2].includes('Heredoc-Body-Marker line two\nline three\nEOF'), 'the full text sits in the fold');
  const long = calls.match(/<li data-call="[^"]*" class="failed"><details><summary>([\s\S]*?)<\/summary><pre>([\s\S]*?)<\/pre><\/details><\/li>/);
  assert.ok(long && long[2] === LONG_CALL, 'a long one-line call opens to its full text');
  for (const s of [...calls.matchAll(/<summary>([\s\S]*?)<\/summary>/g)].map((m) => m[1])) assert.ok(!s.includes('\n'), 'every call summary is one line');
  const log = section(body, 'log');
  for (const s of [...log.matchAll(/<details class="tool"><summary>([\s\S]*?)<\/summary>/g)].map((m) => m[1])) assert.ok(!s.includes('\n'), 'every log tool call summary is one line');
  assert.ok(/<details class="tool"><summary><code>cat &gt; notes\.md/.test(log), 'the heredoc is a log tool call too');
  assert.match(body, /\.calls>li,\.calls summary,\.e-body details\.tool>summary\{white-space:nowrap;overflow:hidden;text-overflow:ellipsis\}/, 'a call line never wraps');
  // A short call is one line too, and opens to its full text, so a narrow screen that cuts it hides nothing.
  assert.ok(stepDetail(f.detail, 'review').includes('<li data-call="command"><details><summary><code>git status --short</code> <span class="muted">ok · 2 s</span></summary><pre>git status --short</pre></details></li>'));
  assert.match(log, new RegExp(`<details class="tool"><summary><code>node --test test/a\\.test\\.mjs [^<]*</code>[\\s\\S]*?</summary><pre class="input">${LONG_CALL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</pre>`), 'a long command repeats in full inside its log entry');
});

// DH-1739 repair: at 390 px a why line holding one long unbreakable token (a checks key) made the outcome block 520 px
// wide, cutting off Why it stopped and What next. No browser runs here, so the served style is read: every outcome
// column may shrink below its content and the folded first line is capped at its box, which then breaks the token.
const styleRules = (html) => [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n')
  .replace(/@media[^{]*\{/g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g);
test('phone width: a why line holding a long unbreakable token keeps the outcome block within a 390 px window', async () => {
  const body = await runPage(7);
  assert.ok(KEY_LINE.split(' ').at(-1).length * 7 > 354, 'the token is wider than a phone at any 13 px font');
  const line = KEY_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(outcome(body), new RegExp(`<details class="more"><summary>Full message</summary>[\\s\\S]*<li>${line}\n`), 'the token stands in the folded message, whole');
  const rules = [...styleRules(body)].map(([, sel, decl]) => [sel.split(',').map((x) => x.trim()), decl.split(';')]);
  const tracks = rules.filter(([sels]) => sels.includes('.outcome-facts div')).flatMap(([, d]) => d.filter((x) => x.startsWith('grid-template-columns:')))
    .map((x) => x.slice('grid-template-columns:'.length));
  assert.ok(tracks.length >= 2, 'a wide and a phone column rule');
  for (const t of tracks) {
    for (const track of t.match(/minmax\([^()]*\)|\S+/g)) {
      assert.ok(/^minmax\(0,/.test(track) || (/^(\d+)px$/.test(track) && Number.parseInt(track, 10) <= 354), `${t}: track ${track} cannot grow past a phone to fit its content`);
    }
  }
  const has = (match, decl) => rules.some(([sels, d]) => sels.some(match) && d.includes(decl));
  assert.ok(has((x) => x === '.outcome-facts dd', 'overflow-wrap:anywhere'), 'a fact breaks a long token');
  assert.ok(has((x) => x === '.why-list li', 'overflow-wrap:anywhere'), 'a line of the folded message breaks it too');
});

// DH-1794: a step link stays on the page: it names its step's card, which the page holds in the pinned panel.
test('step details in place: every Flow, Time and phone step link is #card-<step>, whose card is in the pinned panel', async () => {
  const body = await runPage(9);
  const links = [...body.matchAll(/<a class="(flow-bar|time-bar|fl-step)[^"]*" (?:data-node|data-time-node|data-phone)="([^"]+)"[^>]*href="([^"]*)"/g)].map((m) => ({ kind: m[1], id: m[2], href: m[3] }));
  for (const kind of ['flow-bar', 'time-bar', 'fl-step']) assert.ok(links.some((l) => l.kind === kind), `the page has ${kind} links`);
  assert.ok(!/<(?:a|div) class="(?:flow-bar|time-bar|fl-step)[^>]*href="[^"#]/.test(body), 'no step link loads a page');
  const panel = body.slice(body.indexOf('<div class="step-panel">')).split('</div><!--step-panel-->')[0];
  assert.ok(panel.startsWith('<div class="step-panel">'), 'the page has a step panel');
  for (const l of links) {
    assert.equal(l.href, `#card-${l.id}`, `${l.kind} ${l.id} links its card on the page`);
    assert.ok(panel.includes(`<aside class="step-card" data-card="${l.id}" id="card-${l.id}"`), `the panel holds ${l.id}'s card`);
  }
  const rules = [...styleRules(body)].map(([, sel, decl]) => [sel, decl]);
  assert.ok(rules.some(([sel, decl]) => sel.trim() === '.step-panel>.step-card' && decl.includes('position:fixed')), 'a card in the panel is pinned to the window');
  assert.ok(rules.some(([sel, decl]) => sel.includes('.step-panel>.step-card:target') && decl === 'display:block'), 'and shown while its link is followed');
  assert.ok(panel.includes('href="#close"') && /<[a-z]+ id="close" hidden>/.test(panel), 'its close link targets an element with no box, so closing scrolls nothing');
});

// DH-1827: a tool line in the log never wraps, so a `1fr` last column grew to fit it and stretched the whole run page
// to about 6,920 px. No browser runs here, so the served style is read: the entry body's column may shrink below its content.
test('log width: every log entry grid ends in a minmax(0,1fr) column, so a long tool line stays inside the log', async () => {
  const body = await runPage(1);
  assert.ok(section(body, 'log').includes('<li class="e e-tool"'), 'the page shows a log with a tool line');
  const tracks = [...styleRules(body)].filter(([, sel]) => sel.split(',').some((x) => x.trim() === '.log .e'))
    .flatMap(([, , decl]) => decl.split(';').filter((x) => x.startsWith('grid-template-columns:')).map((x) => x.slice('grid-template-columns:'.length)));
  assert.ok(tracks.length >= 2, 'a wide and a phone column rule');
  for (const t of tracks) assert.equal(t.match(/minmax\([^()]*\)|\S+/g).at(-1), 'minmax(0,1fr)', `${t}: the last column cannot grow to fit a line`);
});

// DH-1684: a run in progress shows it is live on its page. Its own page reads Archon's run list and run state (stand-ins,
// no console) and the installed 28-step definition; three passed runs of 30 minutes give the workflow its usual time.
const STEPS = Array.from({ length: 28 }, (_, i) => `s${String(i + 1).padStart(2, '0')}`);
const LIVE_ID = '00000042-0000-4000-8000-000000000042';
async function liveRunPage(t) {
  const b = box('live');
  const dir = install(snapshot('ui-detail-shop', () => setup(1)), {});
  const file = path.join(dir, '.archon', 'workflows', 'hornbook', 'hornbook-task', 'hornbook-task.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${['name: hornbook-task', 'nodes:', ...STEPS.flatMap((id, i) => [`  - id: ${id}`, ...(i ? [`    depends_on: [${STEPS[i - 1]}]`] : []), '    prompt: |', '      do the step'])].join('\n')}\n`);
  const passed = [1, 2, 3].map((n) => ({ run: ID(10 + n), task: 'DH-1', verdict: 'passed', at: iso(-n * MIN), startedAt: iso(-n * 60 * MIN), completedAt: iso(-n * 60 * MIN + 30 * MIN) }));
  writeJournal(dir, b, [{ run: LIVE_ID, task: 'DH-1' }, ...passed]);
  const run = runObject({ id: LIVE_ID, status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, startedAt: 30 * MIN });
  const runRead = async () => ({ ...run, nodes: [...STEPS.slice(0, 5).map((nodeId, i) => ({ nodeId, state: 'completed', startedAt: iso((30 + 10 * i) * MIN), durationMs: 10 * MIN })),
    { nodeId: STEPS[5], state: 'running', startedAt: iso(80 * MIN), durationMs: null }] });
  const out = output();
  const signals = new EventEmitter();
  startUi(t, [dir], optionsFor(b, out, { signals, port: null, version: null, extra: { now: () => new Date(T0 + 120 * MIN), runList: async () => ({ runs: [run] }), runRead } }));
  const url = await pageUrl(out);
  return { live: await page(url, `/p/shop/workflows/run/${LIVE_ID}`), settled: await page(url, `/p/shop/workflows/run/${ID(11)}`) };
}
// DH-1765: a running step's and run's sign is the shared running sign, whose icon pulses (DH-1684).
const PULSE = '<span class="sign-icon sign-running" title="running now">◌</span>';

test('live run: a bar of 5 of 28 steps done, the running step pulses, the clock counts and the time is over usual by an hour', async (t) => {
  const { live, settled } = await liveRunPage(t);
  const top = outcome(live);
  assert.ok(top.includes('<span class="run-steps" role="progressbar" aria-label="Steps done" aria-valuemin="0" aria-valuemax="28" aria-valuenow="5" title="5 of 28 steps done"><span style="width:17.9%"></span></span>'), 'a bar of the steps done out of all of them');
  const barOf = (id) => live.match(new RegExp(`<a class="flow-bar[^"]*" data-node="${id}"[\\s\\S]*?</a>`))[0];
  const bar = barOf('s06');
  assert.ok(bar.includes(PULSE), 'the running step pulses in the step graph');
  assert.ok(live.slice(live.indexOf('<aside class="step-card" data-card="s06"')).split('</h3>')[0].includes(PULSE), 'and on its step card');
  assert.ok(!barOf('s05').includes('sign-running') && !barOf('s07').includes('sign-running'), 'a done and a pending step do not pulse');
  assert.ok(live.includes('<span class="sign sign-running"><span class="sign-icon" aria-hidden="true">◌</span>Running</span></h1>'), 'the status carries the pulsing running sign');
  assert.ok(top.includes(`running for <time class="ticking" datetime="${iso(30 * MIN)}">1 h 30 min</time>`), 'a clock counting from the run\'s start');
  assert.ok(top.includes('<p class="run-usual over">') && top.includes('usual 30 min 00 s · <span class="run-over">over usual by 1 h 00 min</span>'), 'past the usual time it turns amber and says by how much');
  const still = outcome(settled);
  assert.ok(still.includes('<p class="run-summary">'), 'the passed run\'s page has its header card');
  assert.ok(!/sign-running|ticking|run-steps|run-usual/.test(still), 'a finished run\'s page stays still');
});

const cardsOf = (body) => new Map([...body.matchAll(/<aside class="step-card" data-card="([^"]+)"[\s\S]*?<\/aside>/g)].map(([card, id]) => [id, card]));

test('live cards explain why step details are missing before artifacts arrive', async (t) => {
  const { live } = await liveRunPage(t);
  const cards = cardsOf(live);
  assert.equal(cards.size, STEPS.length);
  for (const id of STEPS) {
    assert.doesNotMatch(cards.get(id), /href="#step-/);
    assert.match(cards.get(id), /No artifacts yet/);
  }
});

test('only cards with a detail section link to it and following the link opens the fold', async () => {
  const body = await runPage(6);
  const cards = cardsOf(body);
  assert.match(cards.get('implement'), /href="#step-implement"/);
  assert.doesNotMatch(cards.get('prepare'), /href="#step-/);
  assert.match(cards.get('prepare'), /No details for this step/);
  for (const [, id] of body.matchAll(/href="#(step-[^"]+)"/g)) assert.ok(body.includes('id="' + id + '"'), id);

  const outer = { open: false };
  const fold = { open: false, parentElement: { closest: selector => selector === 'details' ? outer : null } };
  const handlers = {};
  const location = { hash: '#card-implement' };
  const document = { getElementById: id => id === 'step-implement' ? fold : null };
  const script = body.match(/<script id="step-links">([\s\S]*?)<\/script>/)[1];
  vm.runInNewContext(script, { document, location, window: { addEventListener: (name, fn) => { handlers[name] = fn; } } });
  assert.equal(fold.open, false);
  location.hash = '#step-implement';
  handlers.hashchange();
  assert.equal(fold.open, true);
  assert.equal(outer.open, true);
  fold.open = false;
  handlers.click({ target: { closest: selector => selector === 'a' ? { hash: location.hash } : null } });
  assert.equal(fold.open, true, 'following the same fragment again reopens the step');
});

// DH-2878: a passed build (`n`) that delivered the commits `from` to `to`, its second review approving with one advice.
function build(n, { from, to }) {
  const art = path.join(f.ws, 'artifacts', 'runs', ID(n));
  const files = { 'run-record.json': { run: ID(n), workflow: 'hornbook-task', status: 'completed', verdict: 'passed', baseline: from, startedAt: iso(0), completedAt: iso(MIN),
    nodes: { implement: 'completed', 'review-r1': 'completed', 'fix-r1': 'completed', 'review-r2': 'completed' }, answer: { recorded: { delivery: { branch: 'hb/x', from, to, outcome: 'pushed' } } } },
  'reviews/01.json': { n: 1, head: to, verdict: 'changes', findings: [{ id: 'F1', severity: 'blocker', text: 'Old-Finding-Marker' }] },
  'reviews/02.json': { n: 2, head: to, verdict: 'approve', findings: [{ id: 'F2', severity: 'advice', text: 'Last-Finding-Marker is worth a look.' }] },
  'checks.json': {}, 'check-test.log': 'ok', 'claude-transcript.jsonl': '', 'summary.md': '# done', 'a.txt': 'a', '.archon/engine.json': {} };
  for (const [rel, v] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(art, rel)), { recursive: true });
    fs.writeFileSync(path.join(art, rel), typeof v === 'string' ? v : JSON.stringify(v));
  }
  fs.appendFileSync(statePath(f.dir, 'runs.jsonl'), [{ launch: `b${n}`, run: ID(n), workflow: 'hornbook-task', task: 'DH-1' }, { run: ID(n), workflow: 'hornbook-task', verdict: 'passed', artifacts: art, at: iso(MIN) }].map((r) => `${JSON.stringify(r)}\n`).join(''));
}
function sevenFiles() {
  const from = git(f.dir, 'rev-parse', 'HEAD');
  for (let i = 1; i <= 7; i++) fs.writeFileSync(path.join(f.dir, `changed ${i}.txt`), `${i}\n`);
  git(f.dir, 'add', '--', ...Array.from({ length: 7 }, (_, i) => `changed ${i + 1}.txt`));
  git(f.dir, 'commit', '-qm', 'seven files');
  return { from, to: git(f.dir, 'rev-parse', 'HEAD') };
}

test("a passed build's page names the review's verdict and its changed files, and its artifacts begin with reviews and checks", async () => {
  build(30, sevenFiles());
  const body = await runPage(30);
  const open = visible(outsideDetails(outcome(body))).replace(/\s+/g, ' ');
  assert.match(open, /Review approved/, 'the verdict of the newest review');
  assert.match(open, /Changed files 7 files: changed 1\.txt, changed 2\.txt, changed 3\.txt, changed 4\.txt, changed 5\.txt(?! ?, changed 6)/, 'the number and the first five names');
  const box = outcome(body);
  assert.match(box, /<details[^>]*><summary>2 more<\/summary>[\s\S]*changed 6\.txt[\s\S]*changed 7\.txt/, 'the rest is folded');
  assert.match(box, /<details[^>]*><summary>1 finding<\/summary>[\s\S]*Last-Finding-Marker is worth a look\./, 'its findings are folded');
  assert.ok(!box.includes('Old-Finding-Marker'), 'an older review is not the verdict');
  const files = [...section(body, 'artifacts').matchAll(/<tr data-file="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(files, ['reviews/01.json', 'reviews/02.json', 'check-test.log', 'checks.json', 'claude-transcript.jsonl', 'summary.md', 'a.txt', 'run-record.json', '.archon/engine.json']);
});

test('one line says the changed files cannot be shown when Git lacks the commits or answers too late', async () => {
  const said = (body) => (visible(outcome(body)).replace(/\s+/g, ' ').match(/The changed files cannot be shown: [^.]*\./g) ?? []);
  build(31, { from: 'a'.repeat(40), to: 'b'.repeat(40) });
  assert.deepEqual(said(await runPage(31)), ['The changed files cannot be shown: Git does not hold the commits of this run.']);
  // A stand-in Git that never answers; the page kills it at the injected limit.
  const slow = path.join(f.b.root, 'slow-git.mjs');
  fs.writeFileSync(slow, 'setTimeout(() => {}, 60000);\n');
  const head = git(f.dir, 'rev-parse', 'HEAD');
  build(32, { from: head, to: head });
  const ctx = { now: T0, ownRuns: async () => ({ runs: [] }), changedFiles: { command: [process.execPath, slow], limitMs: 300 } };
  const children = [], seen = ({ process: child }) => children.push({ child, ended: once(child, 'exit') });
  subscribe('child_process', seen);
  const before = performance.now();
  const body = await WORKFLOWS_VIEW.route({ project: { key: 'shop', name: 'shop', dir: f.dir }, parts: ['p', 'shop', 'workflows', 'run', ID(32)], query: new URLSearchParams(), ctx });
  unsubscribe('child_process', seen);
  assert.deepEqual(said(body), ['The changed files cannot be shown: Git did not answer in time.']);
  assert.ok(performance.now() - before < 30000, 'the page did not wait for Git');
  const git32 = children.find(({ child }) => child.spawnargs.includes(slow));
  await git32.ended;
  assert.equal(git32.child.signalCode, 'SIGKILL', 'and it left no Git behind');
});
