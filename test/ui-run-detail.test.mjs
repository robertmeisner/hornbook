// DH-1230: the read-only run detail of hb ui, on synthetic runs (test/ui-run-detail-helpers.mjs) served by a page against a
// stub console. No model call, no real Archon, no browser and not the person's homes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { ID, detailFixture } from './ui-run-detail-helpers.mjs';
import { get, page } from './ui-workflow-helpers.mjs';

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
  for (const id of ['steps', 'log', 'artifacts']) assert.ok(f.detail.includes(`<section class="run-detail" id="${id}">`), `${id} section`);
});

test('binding: each step shows its bound and reported provider, model and effort, names an unrecorded value and labels a difference', () => {
  const impl = stepRow(f.detail, 'implement');
  assert.ok(impl.includes('<td>claude</td>'), 'an agreeing provider shows once');
  assert.ok(impl.includes('opus <span class="muted">(claude-opus-5-5)</span>'), 'the requested model with the model it resolved to');
  assert.ok(impl.includes('<span class="pair">bound high</span><span class="pair">reported <span class="dash" title="the step reported no value">—</span></span>'), 'an unrecorded effort is a dash with its reason');
  assert.ok(!impl.includes('differs'), 'no difference without two recorded values');
  const review = stepRow(f.detail, 'review');
  assert.ok(review.includes('<span class="pair">bound gpt-6.2-sol</span><span class="pair">reported gpt-6.1</span> <span class="chip differs">differs</span>'));
  assert.ok(review.includes('<span class="pair">bound xhigh</span><span class="pair">reported <span class="dash" title="the step reported no value">—</span></span>'));
});

test('tools: per-step counts, failures and durations equal the extraction, with command lines, tool names and the differing recorded total', () => {
  const review = stepRow(f.detail, 'review');
  assert.ok(review.includes('3 <span class="pair">recorded 5</span> <span class="chip differs">differs by 2</span>'), 'recorded total beside the extracted one');
  assert.match(review, /<td class="num">1<\/td><td class="num">7\.0 s<\/td>$/, 'one failure, 2 s + 5 s measured');
  const impl = stepRow(f.detail, 'implement');
  assert.match(impl, /<td class="num">4<\/td><td class="num">1<\/td>/, 'equal recorded total: no difference shown');
  const codex = stepDetail(f.detail, 'review');
  assert.ok(codex.includes('<tr data-tool="git"><td>git</td><td class="num">1</td><td class="num">0</td><td class="num">2.0 s</td><td class="num">—</td></tr>'));
  assert.ok(codex.includes('<tr data-tool="npm test"><td>npm test</td><td class="num">1</td><td class="num">1</td><td class="num">5.0 s</td>'));
  assert.match(codex, /<td class="num"><span class="dash" title="no call of this tool was timed">—<\/span><\/td><td class="num">1 not measured<\/td>/, 'the unterminated command has no duration');
  for (const line of ['git status --short', 'npm test -- test/a.test.mjs', `cat ${f.main.art}/notes/plan.md`]) assert.ok(codex.includes(`<code>${line}</code>`), line);
  const claude = stepDetail(f.detail, 'implement');
  for (const name of ['Read', 'Skill', 'git', 'npm test']) assert.ok(claude.includes(`<tr data-tool="${name}">`), name);
  for (const name of ['Read', 'Bash', 'Skill']) assert.ok(claude.includes(`<li data-call="${name}"`), `${name} is named in the call list`);
  assert.ok(claude.includes('<tr data-tool="Read"><td>Read</td><td class="num">1</td><td class="num">1</td><td class="num">1.0 s</td>'), 'the blocked read failed');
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
  assert.match(claude, /data-component="read-guard" data-kind="hook">.*?<td class="num">1 \(read-limit\)<\/td>/, 'a block with its category');
  assert.match(claude, /data-component="rtk" data-kind="hook">.*?<td class="num">0<\/td><td class="num">1<\/td>/, 'a rewrite');
  assert.match(claude, /data-component="hb-delivery:hb-delivery" data-kind="skill">/, 'the skill used');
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
  assert.ok(codex.includes('<td class="num">unavailable</td><td class="num">unavailable</td>'), 'the Archon hook row names both unavailable');
  assert.ok(log.includes('hook rtk hook codex: succeeded, exit 0 <span class="muted">(block reason and rewrite unavailable in the Archon log)</span>'));
});

test('artifacts: listed with size and time, attached to the naming step, opened in their forms and escaped; a missing file is named', async () => {
  const list = section(f.detail, 'artifacts');
  const row = (rel) => list.match(new RegExp(`<tr data-file="${rel}"[^>]*>([\\s\\S]*?)</tr>`))?.[1] ?? '';
  for (const rel of ['build.log', 'notes/plan.md', 'review.json', 'run-record.json', 'stray.txt']) assert.match(row(rel), /<td class="num">\d+(\.\d)? (B|KB)<\/td><td><span class="ago" title="\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z">(just now|\d+ (min|h|d) ago)<\/span><\/td>/, rel);
  assert.ok(row('notes/plan.md').includes('<a href="#step-review">review</a>'), 'attached to the step whose command names it');
  assert.ok(row('stray.txt').includes('unattached'));
  assert.ok(row('missing-report.md').includes('missing') && row('missing-report.md').includes('#step-implement'), 'a named missing file');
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
  assert.match(lead, /Verdict Passed/, 'the verdict is a plain word');
});
