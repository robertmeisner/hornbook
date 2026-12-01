// DH-1230: the read-only run detail of hb ui. Synthetic runs live in an engine-home-shaped Archon workspace under the test
// Archon home (artifacts, Archon log, a source link to the checkout) with Claude transcripts in a test Claude folder; a stub
// console on loopback serves the Workflows view. No model call, no real Archon, no browser and not the person's homes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { openUi } from '../src/ui.mjs';
import { EventEmitter, T0, box, get, install, iso, optionsFor, output, page, pageUrl, stubArchon } from './ui-workflow-helpers.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const S = (n) => `5e55${String(n).padStart(4, '0')}-0000-4000-8000-000000000000`;
const at = (s) => iso(s * 1000);
const writeJson = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); };
const writeJsonl = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`); };

// One Archon workspace under the test Archon home, its source linked to `checkout`.
function workspace(name, checkout) {
  const ws = path.join(process.env.ARCHON_HOME, 'hornbook-engines', '0.17.1', 'workspaces', 'o', name);
  fs.mkdirSync(path.join(ws, 'logs'), { recursive: true });
  if (checkout) fs.symlinkSync(checkout, path.join(ws, 'source'));
  return ws;
}

const sub = (run, step, id, status, s, description) => ({ type: 'provider_event', workflow_id: run, step, attemptId: 'a1', ts: at(s), event: { type: 'subtask', taskId: id, status, ...(description ? { taskType: 'command_execution', description } : {}) } });
const assistant = (uuid, s, content, sid) => ({ type: 'assistant', uuid, timestamp: at(s), sessionId: sid, message: { content } });
const user = (uuid, s, content, sid) => ({ type: 'user', uuid, timestamp: at(s), sessionId: sid, message: { content } });
const hook = (uuid, s, sid, attachment) => ({ type: 'attachment', uuid, timestamp: at(s), sessionId: sid, attachment: { type: 'hook_success', ...attachment } });
const pre = (toolUseID, command, out) => ({ hookEvent: 'PreToolUse', toolUseID, command, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...out } }) });

// The main run: a Codex `review` step read from the Archon log and a Claude `implement` step read from its transcript.
function mainRun(f) {
  const id = ID(1), sid = S(1);
  const art = path.join(f.ws, 'artifacts', 'runs', id);
  const workingPath = path.join(f.ws, 'worktrees', id);
  writeJson(path.join(art, 'run-record.json'), {
    run: id, workflow: 'hornbook-task', verdict: 'passed', startedAt: at(0), completedAt: at(600), workingPath, claudeConfig: { dir: f.claudeDir },
    bindings: {
      implement: { provider: 'claude', requestedModel: 'opus', resolvedModel: 'claude-opus-5-5', effort: 'high', sessions: [sid] },
      review: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'xhigh' },
    },
    steps: {
      implement: { provider: 'claude', model: 'opus', state: 'completed', sessionIds: [sid], origin: 'fresh', resumeFrom: null },
      review: { provider: 'codex', model: 'gpt-6.1', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null },
    },
    stepUsage: { review: { durationMs: 60000, toolCalls: 5 }, implement: { durationMs: 90000, toolCalls: 4 } },
  });
  writeJson(path.join(art, 'review.json'), { verdict: 'fix', findings: [{ file: 'src/a.mjs', line: 3, note: 'Nested-Json-Marker' }] });
  fs.mkdirSync(path.join(art, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(art, 'notes', 'plan.md'), '# Plan Heading\n\n- first **bold** item\n- `code` item\n\n<script>alert("md")</script>\n');
  fs.writeFileSync(path.join(art, 'build.log'), 'line one\n<b>Bold-Markup-Line</b> <script>alert(1)</script>\nneedle-in-log here\nlast line\n');
  fs.writeFileSync(path.join(art, 'stray.txt'), 'nobody names me\n');
  fs.symlinkSync(path.join(f.root, 'secret.txt'), path.join(art, 'link.txt'));
  fs.writeFileSync(path.join(f.root, 'secret.txt'), 'Outside-Secret-Marker\n');
  writeJsonl(path.join(f.ws, 'logs', `${id}.jsonl`), [
    { type: 'workflow_start', workflow_id: id, workflow_name: 'hornbook-task', working_path: workingPath },
    { type: 'node_start', step: 'review', ts: at(20) },
    { type: 'provider_event', step: 'review', attemptId: 'a1', ts: at(21), event: { type: 'agent_message_chunk', text: 'Review-Message-' } },
    { type: 'provider_event', step: 'review', attemptId: 'a1', ts: at(21), event: { type: 'agent_message_chunk', text: 'Marker reading the diff' } },
    sub(id, 'review', 'c1', 'started', 30, 'git status --short'),
    sub(id, 'review', 'c1', 'completed', 32),
    sub(id, 'review', 'c2', 'started', 40, 'npm test -- test/a.test.mjs'),
    sub(id, 'review', 'c2', 'failed', 45),
    sub(id, 'review', 'c3', 'started', 50, `cat ${art}/notes/plan.md`),
    { type: 'provider_event', step: 'review', attemptId: 'a1', ts: at(52), event: { type: 'hook', hookId: 'k1', hookEvent: 'PreToolUse', command: 'rtk hook codex', status: 'succeeded', exitCode: 0 } },
    { type: 'node_complete', step: 'review', ts: at(60) },
  ]);
  writeJsonl(path.join(f.claudeFolder(workingPath), `${sid}.jsonl`), [
    { type: 'system', subtype: 'init', uuid: 'i1', timestamp: at(1), sessionId: sid, skills: ['hb-delivery:hb-delivery'], plugins: [{ source: 'hb-read-guard@skills-dir' }] },
    { type: 'attachment', uuid: 'ctx', timestamp: at(1), sessionId: sid, attachment: { type: 'session_context', content: 'Session-Context-Secret' } },
    hook('h0', 1, sid, { hookEvent: 'SessionStart', command: 'node .claude/skills/hb-core/hooks/session-start.mjs', stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'policy' } }) }),
    assistant('a1', 10, [{ type: 'text', text: 'Implement-Message-Marker starting work' }], sid),
    assistant('a2', 35, [
      { type: 'tool_use', id: 't-read', name: 'Read', input: { file_path: `${art}/missing-report.md` } },
      { type: 'tool_use', id: 't-rtk', name: 'Bash', input: { command: 'git status' } },
      { type: 'tool_use', id: 't-npm', name: 'Bash', input: { command: 'npm test' } },
      { type: 'tool_use', id: 't-skill', name: 'Skill', input: { skill: 'hb-delivery:hb-delivery' } },
    ], sid),
    hook('h1', 35, sid, pre('t-read', 'node .claude/skills/hb-read-guard/hooks/guard.mjs', { permissionDecision: 'deny', permissionDecisionReason: 'Guard-Reason-Marker has 612 lines (limit 500).' })),
    hook('h2', 35, sid, pre('t-rtk', 'rtk hook claude', { permissionDecisionReason: 'RTK auto-rewrite', updatedInput: { command: 'rtk git status' } })),
    hook('h3', 35, sid, pre('t-npm', 'node scripts/local-check-hook.mjs', { permissionDecision: 'allow', permissionDecisionReason: 'local allow' })),
    user('u1', 36, [
      { type: 'tool_result', tool_use_id: 't-read', is_error: true, content: 'blocked' },
      { type: 'tool_result', tool_use_id: 't-rtk', is_error: false, content: 'Tool-Output-Marker clean tree' },
      { type: 'tool_result', tool_use_id: 't-npm', is_error: false, content: 'ok' },
      { type: 'tool_result', tool_use_id: 't-skill', is_error: false, content: 'loaded' },
    ], sid),
  ]);
  writeJsonl(path.join(f.claudeFolder(workingPath), `${S(99)}.jsonl`), [assistant('d1', 12, [{ type: 'text', text: 'Decoy-Session-Marker' }], S(99))]);
  return { id, art };
}

let f;
test.before(async () => {
  const b = box('detail');
  const dir = install(snapshot('ui-detail-shop', () => setup(1)), {});
  const checkout = fs.realpathSync(dir);
  const claudeDir = path.join(b.root, 'claude');
  f = { b, dir, checkout, claudeDir, root: b.root, ws: workspace('shop', checkout), claudeFolder: (wp) => path.join(claudeDir, 'projects', wp.replace(/[^A-Za-z0-9]/g, '-')) };
  f.main = mainRun(f);
  // A run whose Archon log is unreadable (a folder) and whose Claude session file is missing.
  const art2 = path.join(f.ws, 'artifacts', 'runs', ID(2));
  writeJson(path.join(art2, 'run-record.json'), { run: ID(2), workflow: 'hornbook-task', workingPath: path.join(f.ws, 'worktrees', ID(2)), claudeConfig: { dir: claudeDir },
    bindings: { implement: { provider: 'claude', requestedModel: 'opus', sessions: [S(2)] }, review: { provider: 'codex', requestedModel: 'gpt-6.2-sol' } },
    steps: { implement: { provider: 'claude', model: 'opus', state: 'completed', sessionIds: [S(2)], origin: 'fresh', resumeFrom: null } } });
  fs.mkdirSync(path.join(f.ws, 'logs', `${ID(2)}.jsonl`));
  // A run whose artifacts lie outside the Archon home, and one in a workspace of another checkout.
  const outside = path.join(b.root, 'elsewhere', 'artifacts', 'runs', ID(3));
  writeJson(path.join(outside, 'run-record.json'), { run: ID(3) });
  const other = workspace('other', fs.mkdtempSync(path.join(TEST_TMP, 'other-checkout-')));
  const art4 = path.join(other, 'artifacts', 'runs', ID(4));
  writeJson(path.join(art4, 'run-record.json'), { run: ID(4) });
  fs.writeFileSync(path.join(art4, 'other.txt'), 'Other-Checkout-Marker');
  const journal = [[ID(1), f.main.art], [ID(2), art2], [ID(3), outside], [ID(4), art4]].flatMap(([run, artifacts], i) => [
    { launch: `l${i}`, run, workflow: 'hornbook-task', task: 'DH-1' },
    { run, workflow: 'hornbook-task', verdict: 'passed', artifacts, at: at(700 + i), claudeConfig: { dir: claudeDir } },
  ]);
  writeJsonl(statePath(dir, 'runs.jsonl'), journal);
  const stub = await stubArchon({ codebases: [{ id: 'cb1', name: 'o/shop', default_cwd: checkout }], version: '0.17.1' });
  const out = output();
  const signals = new EventEmitter();
  openUi([dir], optionsFor(b, out, { signals, port: stub.port, extra: { now: () => new Date(T0 + 900000) } })).catch(() => {});
  f.url = await pageUrl(out);
  f.close = () => { signals.emit('SIGTERM'); return stub.close(); };
  f.detail = await page(f.url, `/p/shop/workflows/run/${ID(1)}`);
});
test.after(() => f?.close());

const section = (body, id) => body.slice(body.indexOf(`id="${id}"`)).split('</section>')[0];
const stepDetail = (body, step) => body.slice(body.indexOf(`<details class="step-detail" id="step-${step}"`)).split('</details>\n')[0];
const stepRow = (body, step) => section(body, 'steps').match(new RegExp(`<tr data-step="${step}">([\\s\\S]*?)</tr>`))[1];

test('stable address: a Workflows row opens the run page, which carries its stable link and the detail', async () => {
  const list = await page(f.url, '/p/shop/workflows');
  assert.ok(list.includes(`href="/p/shop/workflows/run/${ID(1)}"`), 'the Workflows row links the run');
  assert.ok(f.detail.includes(`<a class="stable-link" href="/p/shop/workflows/run/${ID(1)}">`));
  for (const id of ['steps', 'log', 'artifacts']) assert.ok(f.detail.includes(`<section class="detail" id="${id}">`), `${id} section`);
});

test('binding: each step shows its bound and reported provider, model and effort, names an unrecorded value and labels a difference', () => {
  const impl = stepRow(f.detail, 'implement');
  assert.ok(impl.includes('<td>claude</td>'), 'an agreeing provider shows once');
  assert.ok(impl.includes('opus <span class="muted">(claude-opus-5-5)</span>'), 'the requested model with the model it resolved to');
  assert.ok(impl.includes('<span class="pair">bound high</span><span class="pair">reported not recorded</span>'), 'an unrecorded effort is named');
  assert.ok(!impl.includes('differs'), 'no difference without two recorded values');
  const review = stepRow(f.detail, 'review');
  assert.ok(review.includes('<span class="pair">bound gpt-6.2-sol</span><span class="pair">reported gpt-6.1</span> <span class="chip differs">differs</span>'));
  assert.ok(review.includes('<span class="pair">bound xhigh</span><span class="pair">reported not recorded</span>'));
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
  assert.match(codex, /<td class="num">not measured<\/td><td class="num">1 not measured<\/td>/, 'the unterminated command has no duration');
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
  for (const rel of ['build.log', 'notes/plan.md', 'review.json', 'run-record.json', 'stray.txt']) assert.match(row(rel), /<td class="num">\d+(\.\d)? (B|KB)<\/td><td>\d{4}-\d\d-\d\d \d\d:\d\d:\d\d<\/td>/, rel);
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
