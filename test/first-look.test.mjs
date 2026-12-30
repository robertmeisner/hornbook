// DH-3098: the first look of a task's run. An agent that knows nothing about the project sees the finished result beside the
// review. The agent here is a stand-in program that records what it was given, so no model is called.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { withPage } from '../components/workflows/.shared/browser.mjs';
import { LIMIT_MS, VIDEO_LIMIT_MS, askedLook, look, read } from '../components/workflows/.shared/first-look.mjs';
import { processesNaming, windowsDescendants } from '../components/workflows/.shared/first-look-processes.mjs';
import { agentPoolEnv } from '../src/node-env.mjs';
import { builtNodes } from './built-nodes.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';

const SHARED = path.resolve(import.meta.dirname, '../components/workflows/.shared');
const POSIX = process.platform !== 'win32';
const scratch = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
const run = (cmd, args, options = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...options, windowsHide: true });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.error ?? r.stderr}`);
  return r.stdout.trim();
};
const git = (cwd, ...args) => run('git', args, { cwd });
const noFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).error ? 'ffmpeg is not on PATH' : false;
let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
const noBrowser = lookup.reason ?? false;

// Words that only the task and the project know.
const TITLE = 'Sell tickets without a queue', DESCRIPTION = 'Visitors order on the way to the hall', CRITERION = 'The order arrives at the box office', DIFF = 'const boxOffice';
const SITE = { 'tickets.txt': 'Two tickets for tonight\n', 'office.mjs': `${DIFF} = 1;\n`, 'docs/guide/tickets.md': '# Tickets\n' };

// A project with one commit holding `files`, and a run's folder whose task has `line` in its Scope.
function project(line, files = {}) {
  // The space is written as %20 in a file address.
  const dir = scratch('box office');
  for (const [name, content] of Object.entries({ ...SITE, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', TITLE);
  const art = scratch('run-folder');
  fs.writeFileSync(path.join(art, 'message.md'), `Task: DH-1 ${TITLE}\n\nOutcome:\n${DESCRIPTION}\n\nScope:\nA page that sells tickets.\n${line}\n\nExcluded:\n- none\n\nAcceptance criteria:\n1. ${CRITERION}\n`);
  reviewHead(art, dir, 1);
  return { dir, art };
}
// Commits what the test changed in the project and makes that commit the one of the first review.
function commit(dir, art) {
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'more');
  reviewHead(art, dir, 1);
}
function reviewHead(art, dir, round) {
  fs.mkdirSync(path.join(art, 'review-heads'), { recursive: true });
  fs.writeFileSync(path.join(art, 'review-heads', `0${round}.json`), JSON.stringify({ n: round, head: git(dir, 'rev-parse', 'HEAD') }));
}

// The stand-in program with a folder of its own for what it records.
function standIn(behaviour) {
  const dir = scratch('program');
  const file = path.join(dir, 'agent.mjs');
  fs.copyFileSync(path.join(import.meta.dirname, 'fixtures/first-look/agent.mjs'), file);
  fs.writeFileSync(path.join(dir, 'behaviour.json'), JSON.stringify(behaviour));
  return { file, calls: () => fs.readdirSync(dir).filter((n) => n.startsWith('call-')).sort().map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'))) };
}
const programs = (agent, more = {}) => ({ ...process.env, CLAUDE_BIN_PATH: agent.file, CODEX_BIN_PATH: agent.file, ...more });
const quiet = { log: () => {} };
const claudeText = (call) => JSON.parse(call.input).message.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const claudePictures = (call) => JSON.parse(call.input).message.content.filter((c) => c.type === 'image').map((c) => Buffer.from(c.source.data, 'base64'));
const until = async (done, what) => {
  for (const end = performance.now() + 30000; !done(); await new Promise((resolve) => setTimeout(resolve, 20))) assert.ok(performance.now() < end, `${what} did not happen`);
};

// A clock that stands still until a test moves it.
function handClock() {
  let now = 1000;
  const waiting = new Set();
  const after = (ms, fn) => { const entry = { at: now + ms, fn }; waiting.add(entry); return () => waiting.delete(entry); };
  return {
    now: () => now, after, sleep: (ms) => new Promise((resolve) => after(ms, resolve)),
    move(ms) { now += ms; for (const entry of [...waiting]) if (entry.at <= now) { waiting.delete(entry); entry.fn(); } },
  };
}

test('the line in the Scope: what it asks for, and what makes it unreadable', () => {
  const asked = (scope) => askedLook(`Outcome:\nx\nFirst look: open: no.html | who: x\n\nScope:\n${scope}\n\nExcluded:\n- First look: open: no.html | who: x\n`);
  const all = { open: 'site/a.html', who: 'a visitor on a phone', goal: 'buy two tickets' };
  assert.deepEqual(asked('First look: open: site/a.html | who: a visitor on a phone | goal: buy two tickets'), all);
  assert.deepEqual(asked('- `First look: open: site/a.html | who: a visitor on a phone | goal: buy two tickets`'), all);
  for (const start of ['**First look**:', '**First look:**', '- [ ] First look:', '1. [x] `First look:`']) {
    assert.deepEqual(asked(`${start} open: site/a.html | who: a visitor on a phone | goal: buy two tickets`), all, start);
  }
  // One pair of backticks around a whole value belongs to the text of the task, not to the command.
  assert.deepEqual(asked('First look: open: `out/a.txt` | who: a clerk | run: `node a.mjs | sort`'), { open: 'out/a.txt', who: 'a clerk', run: 'node a.mjs | sort' });
  assert.equal(asked('First look: run: `cat a` | sort `cat b` | who: x').run, '`cat a` | sort `cat b`');
  assert.match(asked('First look: open: `` | who: x').problem, /open: is empty/);
  assert.deepEqual(asked('First look: run: node a.mjs | sort | who: a clerk'), { run: 'node a.mjs | sort', who: 'a clerk' });
  assert.equal(asked('A page. A task names it with `First look: open: a.html | who: x`.'), null, 'a sentence that mentions a look asks for none');
  for (const [line, why] of [['open: a.html', /who: is missing/], ['who: a clerk', /neither a file .* nor a command/], ['look: a.html | who: x', /none of open:/], ['open: a.html | who: x | gaol: y', /holds a bar/],
    ['open: a.html | who: x | who: y', /twice/], ['open: | who: x', /open: is empty/], ['open: https://a.example/ | who: x', /a file of the project/], ['open: /etc/hosts | who: x', /a file of the project/]]) {
    assert.match(asked(`First look: ${line}`).problem, why, line);
  }
  assert.match(asked('First look: open: a | who: x\nFirst look: open: b | who: x').problem, /2 lines/);
  // Every example a drafter or a person copies can be read.
  for (const file of ['components/workflows/.shared/task-fields.md', 'docs/guide/first-look.md']) {
    const examples = fs.readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8').match(/First look: \w+:[^`\n]+/g);
    assert.ok(examples.length, file);
    for (const example of examples) assert.equal(asked(example).problem, undefined, example);
  }
});

test('alone: the agent gets the result, who it is and the goal, and nothing that names the task, the project or the run', async () => {
  // The program prints its own folder and one of the project, as a real one may in an error message.
  const { dir, art } = project('First look: run: node print.mjs | who: a visitor at the hall | goal: collect the order');
  fs.writeFileSync(path.join(dir, 'print.mjs'), `console.log('Order 7 is ready at', ${JSON.stringify(dir)}, process.cwd(), ${JSON.stringify(pathToFileURL(dir).href)});\n`);
  commit(dir, art);
  for (const provider of ['claude', 'codex']) {
    const agent = standIn({ answer: 'It is a cloakroom.' });
    // An account folder beside the project, whose name begins with the project's.
    const account = `${dir}-account`;
    const env = programs(agent, { ARTIFACTS_DIR: art, PWD: dir, WORKFLOW_ID: 'the id of this run', HB_TASK_NOTE: TITLE, PROJECT_NOTE: dir, HB_AGENT_POOL_ARTIFACTS: art, HB_AGENT_POOL_DIR: dir, ANTHROPIC_API_KEY: 'key-a', OPENAI_API_KEY: 'key-o',
      CLAUDE_CONFIG_DIR: account, CODEX_HOME: account, ANTHROPIC_LOG: path.join(dir, 'log'), OPENAI_LOG: pathToFileURL(path.join(dir, 'log')).href,
      PATH: [path.join(dir, 'node_modules', '.bin'), process.env.PATH].join(path.delimiter) });
    await look(art, 1, provider, 'model-x', { source: dir, env, ...quiet });
    const [call, ...more] = agent.calls();
    assert.equal(more.length, 0, 'one agent');
    const text = provider === 'claude' ? claudeText(call) : call.input;
    assert.match(text, /You are a visitor at the hall\./);
    assert.match(text, /You want to: collect the order\./);
    assert.match(text, /Order 7 is ready at … …\S* file:\/\/\/?…/);
    assert.equal(call.env[provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'], account, 'it has the account of the review');
    const given = JSON.stringify([call.args, call.input, { ...call.env, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' }]);
    for (const secret of [TITLE, DESCRIPTION, CRITERION, DIFF, 'DH-1', path.basename(dir), encodeURIComponent(path.basename(dir)), path.basename(art), 'the id of this run']) assert.ok(!given.includes(secret), `${provider}: the agent was told ${secret}`);
    assert.deepEqual(call.files, [], 'it starts in an empty folder');
    assert.ok(path.relative(dir, call.folder).startsWith('..') && path.relative(art, call.folder).startsWith('..'), 'outside the project and the run');
    assert.ok(!fs.existsSync(call.folder), 'which is gone afterwards');
    assert.equal(call.env.ANTHROPIC_API_KEY, provider === 'claude' ? 'key-a' : undefined, 'it has the account of its own provider only');
    assert.equal(call.env.OPENAI_API_KEY, provider === 'codex' ? 'key-o' : undefined);
    const after = (name) => call.args[call.args.indexOf(name) + 1];
    assert.equal(after('--model'), 'model-x');
    if (provider === 'claude') {
      assert.deepEqual([after('--tools'), after('--effort'), call.args.includes('--strict-mcp-config'), call.args.includes('--safe-mode')], ['', 'low', true, true]);
    } else {
      assert.deepEqual(call.args.filter((_, i) => call.args[i - 1] === '--disable'), ['shell_tool', 'view_image'], 'every tool this version knows and has on');
      assert.deepEqual([after('--sandbox'), call.args.includes('approval_policy="never"'), call.args.includes('model_reasoning_effort="low"'), call.args.includes('web_search="disabled"'), call.args.includes('--ignore-user-config')], ['read-only', true, true, true, true]);
    }
    const answer = await read(art, 1);
    assert.match(answer, /It is a cloakroom\./);
    assert.match(answer, /^Not tried: the way to the goal \(collect the order\)/m);
    assert.match(answer, new RegExp(`^Cost: ${provider}, model model-x, low effort, \\d+ seconds; 1200 tokens in and 340 out; ${provider === 'claude' ? '0\\.0123 USD' : 'the program names no price'}.*spend limit does not count`, 'm'));
  }
});

test('the built review reads the answer last, repeats the command while the look runs, and raises a gap by its own blocker rule', async () => {
  const { dir, art } = project('First look: open: tickets.txt | who: a visitor');
  const agent = standIn({ answer: 'This is a bus timetable.' });
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), ...quiet });
  assert.match(await read(art, 1), /This is a bus timetable\./);

  const nodes = await builtNodes('hornbook-task', false, 'default: claude/opus high\nhornbook-task.review: claude/sonnet high\n');
  assert.match(nodes['first-look-r2'], /first-look\.mjs look "\$ARTIFACTS_DIR" 2 'claude' 'sonnet' \|\| true/, "the look runs on the review's own provider and model");
  const prompt = nodes['review-r2'];
  const at = prompt.indexOf('Last, when you have judged the change by yourself');
  assert.ok(at > prompt.indexOf('checks.json lists each check'), 'the read comes after everything the review judges by itself');
  const last = prompt.slice(at);
  assert.match(last, /first-look\.mjs read "\$ARTIFACTS_DIR" 2`/);
  assert.match(last, /run the same command again until it prints an answer or a reason/);
  assert.match(last, /a blocker only when the blocker rule in this prompt already makes it one, else advice/);
  assert.match(last, /missing, name its reason in advice/);
});

test('a task without the line starts no agent, and the read returns at once', async () => {
  const { dir, art } = project('The guide page docs/guide/tickets.md says how.');
  const agent = standIn({ answer: 'x' });
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), ...quiet });
  assert.equal(agent.calls().length, 0);
  assert.ok(!fs.existsSync(path.join(art, 'first-look')));
  // The hand clock never moves, so a read that waited would never come back.
  assert.match(await read(art, 1, { clock: handClock() }), /asks for no first look/);
});

test('a look that cannot happen ends its step with 0 and gives the review the reason', async (t) => {
  const line = 'First look: open: tickets.txt | who: a visitor';
  const step = (line, provider, env, files) => {
    const { dir, art } = project(line, files);
    const cli = (command, ...rest) => spawnSync(process.execPath, [path.join(SHARED, 'first-look.mjs'), command, art, '1', ...rest], { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true });
    assert.equal(cli('look', provider, 'm').status, 0);
    const answer = cli('read');
    assert.equal(answer.status, 0);
    return answer.stdout;
  };
  const nowhere = { CLAUDE_BIN_PATH: path.join(TEST_TMP, 'no-such-program') };
  assert.match(step(line, 'claude', programs(standIn({ fail: 'the account is signed out' }))), /^The first look is missing: Claude Code failed: the account is signed out\.$/m);
  assert.match(step(line, 'codex', programs(standIn({ nothing: true }))), /^The first look is missing: Codex gave no answer\.$/m);
  assert.match(step(line, 'claude', nowhere), /missing: Claude Code could not be started/);
  assert.match(step(line, 'pi', {}), /missing: the review runs through pi, which has no program of its own/);
  assert.match(step('First look: open: tickets.txt', 'claude', nowhere), /missing: the line "First look:" in the task's Scope cannot be read: who: is missing/);
  assert.match(step('First look: open: gone.txt | who: x', 'claude', nowhere), /missing: gone\.txt is not in the reviewed commit/);
  assert.match(step('First look: open: a.pdf | who: x', 'claude', nowhere, { 'a.pdf': '%PDF-1.7\n' }), /missing: a \.pdf file is a format a first look cannot show/);
  assert.match(step('First look: run: node -e 0 | who: x', 'claude', nowhere), /missing: the command printed nothing/);
  assert.match(step('First look: run: node -e "process.exit(3)" | open: out.txt | who: x', 'claude', nowhere), /missing: out\.txt is not in the reviewed commit and the command did not make it\. The command ended with exit code 3\.$/m);

  await t.test('no place in the agent pool', { skip: !POSIX && 'the agent pool is offered on Linux and macOS only' }, async () => {
    const { dir, art } = project(line);
    const agent = standIn({ answer: 'x' });
    fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ name: 'scratch', version: '0.0.1', agentPool: { total: 1 } }));
    const env = agentPoolEnv(dir, programs(agent, { HB_HOME: scratch('hb-home') }), { workflow: 'hornbook-task', fastLane: false, artifacts: art });
    // The one place is held by this test's own process.
    const holder = scratch('holder');
    fs.writeFileSync(path.join(holder, 'agent.mjs'), "import fs from 'node:fs'; fs.writeFileSync(import.meta.dirname + '/on', ''); setInterval(() => {}, 1000);\n");
    const held = programs({ file: path.join(holder, 'agent.mjs') }, { HB_HOME: env.HB_HOME });
    const holding = agentPoolEnv(dir, held, { workflow: 'hornbook-task', fastLane: false, artifacts: art });
    const child = spawn(holding.CLAUDE_BIN_PATH, ['work'], { env: holding, stdio: 'ignore', windowsHide: true });
    try {
      await until(() => fs.existsSync(path.join(holder, 'on')), 'the holder');
      const clock = handClock();
      let waits = false;
      const looked = look(art, 1, 'claude', 'm', { source: dir, env, clock, ...quiet, onStage: (stage) => { waits ||= /agent pool/.test(stage); } });
      await until(() => waits, 'the wait for a place');
      clock.move(LIMIT_MS);
      await looked;
      assert.match(await read(art, 1), /missing: time ran out after 3 minutes while the agent waited for a free place in the agent pool/);
      assert.equal(agent.calls().length, 0);
    } finally {
      const ended = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await ended;
    }
  });
});

test('at the limit, three minutes or five for a video, the read answers and agent and command are ended', async () => {
  const agent = standIn({ hang: true });
  const { dir, art } = project('First look: open: tickets.txt | who: a visitor');
  const clock = handClock();
  let looks = false;
  const looked = look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), clock, ...quiet, onStage: (stage) => { looks ||= stage === 'the agent looked at it'; } });
  await until(() => looks, 'the start of the agent');
  clock.move(LIMIT_MS - 1);
  // The review asks while the look still runs, and gets its answer within half a second of the limit.
  const asked = read(art, 1, { clock });
  clock.move(1);
  await looked;
  clock.move(499);
  assert.match(await asked, /missing: time ran out after 3 minutes while the agent looked at it/);
  assert.throws(() => process.kill(agent.calls()[0].pid, 0), 'the agent has ended');
  assert.equal(LIMIT_MS, 180000);

  // The command never ends, so no video tool is needed here.
  const film = project('First look: run: node stay.mjs | open: film.mp4 | who: a visitor', { 'stay.mjs': "import fs from 'node:fs'; fs.writeFileSync(process.env.STAYS, String(process.pid)); setInterval(() => {}, 1000);\n" });
  const stays = path.join(scratch('stays'), 'pid');
  let done = false;
  const slow = look(film.art, 1, 'claude', 'm', { source: film.dir, env: programs(agent, { STAYS: stays }), clock, ...quiet }).then(() => { done = true; });
  await until(() => fs.existsSync(stays) && fs.readFileSync(stays, 'utf8'), 'the start of the command');
  clock.move(LIMIT_MS);
  const waiting = read(film.art, 1, { clock });
  clock.move(45000);
  assert.match(await waiting, /still runs, for at most 85 seconds more\. Run this command again/);
  assert.equal(done, false);
  clock.move(VIDEO_LIMIT_MS - LIMIT_MS - 45000);
  await slow;
  assert.match(await read(film.art, 1), /missing: time ran out after 5 minutes while the command ran/);
  assert.throws(() => process.kill(Number(fs.readFileSync(stays, 'utf8')), 0), 'the command has ended');
  assert.equal(VIDEO_LIMIT_MS, 300000);
  // A step that was killed writes no answer; the read does not wait for it for ever.
  fs.rmSync(path.join(film.art, 'first-look', '01.md'));
  clock.move(20000);
  assert.match(await read(film.art, 1, { clock }), /missing: its step ended without an answer/);
});

test('a wall clock that runs ahead of the timers ends the look itself, before the read gives it up', async (t) => {
  const agent = standIn({ hang: true });
  const { dir, art } = project('First look: open: tickets.txt | who: a visitor');
  const now = Date.now.bind(Date);
  let ahead = 0, looks = false, done = false;
  t.mock.method(Date, 'now', () => now() + ahead);
  const stop = new AbortController();
  const looked = look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), stopped: stop.signal, ...quiet, onStage: (stage) => { looks ||= stage === 'the agent looked at it'; } }).then(() => { done = true; });
  try {
    await until(() => looks, 'the start of the agent');
    ahead = LIMIT_MS;
    await until(() => done, 'the end of the look by the wall clock');
    assert.match(await read(art, 1), /missing: time ran out after 3 minutes while the agent looked at it/);
  } finally { stop.abort(); await looked; }
});

test('the look leaves nothing behind: no process, no folder, no file in the project', { skip: !POSIX && 'a detached process is found through its environment on Linux and macOS' }, async () => {
  // The command writes files and leaves a server running whose parent has ended.
  const { dir, art } = project('First look: run: node make.mjs | open: out/page.txt | who: a visitor', { 'make.mjs': `
    import { spawn } from 'node:child_process'; import fs from 'node:fs';
    fs.mkdirSync('out'); fs.writeFileSync('out/page.txt', 'Made just now'); fs.writeFileSync('office.mjs', 'changed'); fs.writeFileSync(process.env.TMPDIR + '/more', 'x');
    const server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore', windowsHide: true }); server.unref();
    // One that names the look's folder nowhere, as after a start with an empty environment.
    const bare = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore', env: {}, windowsHide: true }); bare.unref();
    fs.writeFileSync(process.env.SERVER + '-bare', String(bare.pid));
    fs.writeFileSync(process.env.SERVER, String(server.pid));` });
  const server = path.join(scratch('server'), 'pid');
  const folders = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('hb-first-look-'));
  const before = folders();
  const agent = standIn({ answer: 'A note.' });
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent, { SERVER: server }), ...quiet });
  const [call] = agent.calls();
  assert.match(claudeText(call), /Made just now/);
  assert.throws(() => process.kill(Number(fs.readFileSync(server, 'utf8')), 0), 'the server has ended');
  // This test ends what the look left, so a failure leaves nothing running either.
  let left = true;
  try { process.kill(Number(fs.readFileSync(`${server}-bare`, 'utf8')), 'SIGKILL'); } catch { left = false; }
  if (process.platform === 'linux') assert.equal(left, false, 'the server without an environment has ended');
  assert.deepEqual(processesNaming(path.dirname(call.folder)), []);
  assert.deepEqual(folders(), before);
  assert.equal(git(dir, 'status', '--porcelain', '--ignored'), '');
  assert.equal(git(dir, 'worktree', 'list').split('\n').length, 1);
});

test('on Windows, what a command left running is found through the numbers of its parents', () => {
  const table = [{ pid: 20, parent: 10, created: 105 }, { pid: 30, parent: 20, created: 110 }, { pid: 40, parent: 10, created: 50 }, { pid: 50, parent: 1, created: 120 }];
  assert.deepEqual(windowsDescendants(table, [{ pid: 10, since: 100 }]), [20, 30], 'a child older than the command had another parent with that number');
});

test('after a repair somebody looks again only when it answered a blocker that came from the look', async () => {
  const gate = (cwd, node, input, ...args) => {
    const r = spawnSync(process.execPath, [path.join(SHARED, 'gate.mjs'), ...args], { cwd, input, encoding: 'utf8', windowsHide: true, env: { ...process.env, WORKFLOW_ID: 'run1', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run1', path: node }) } });
    assert.equal(r.status, 0, r.stderr);
  };
  const agent = standIn({ answer: 'A timetable.' });
  // Round 1 of a run whose review the real gate saves with one blocker, then a repair, then round 2.
  const round2 = async (id, declined) => {
    const { dir, art } = project('First look: open: tickets.txt | who: a visitor');
    fs.mkdirSync(path.join(dir, '.archon/workflows/hornbook/.shared'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.archon/workflows/hornbook/.shared/identity.json'), '{"release":"r1"}');
    fs.writeFileSync(path.join(dir, '.git/info/exclude'), '.archon/\n');
    fs.rmSync(path.join(art, 'review-heads'), { recursive: true });
    gate(dir, 'review-head-r1', '', 'head', art, '1');
    gate(dir, 'save-review-r1', JSON.stringify({ policy: 'defects-only-v1', blockers: [{ id, text: 'It is taken for a timetable' }], advice: [], coverage: [], criteria: [] }), 'save-review', art, '1', 'defects-only-v1');
    if (declined) { fs.mkdirSync(path.join(art, 'declined')); fs.writeFileSync(path.join(art, 'declined/01.json'), JSON.stringify([{ id, reason: 'as asked' }])); }
    fs.writeFileSync(path.join(dir, 'tickets.txt'), 'Buy two tickets here\n');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'fix');
    gate(dir, 'review-head-r2', '', 'head', art, '2');
    const before = agent.calls().length;
    await look(art, 2, 'claude', 'm', { source: dir, env: programs(agent), ...quiet });
    return { art, calls: agent.calls().slice(before) };
  };
  const again = await round2('first-look-timetable');
  assert.equal(again.calls.length, 1);
  assert.match(claudeText(again.calls[0]), /Buy two tickets here/, 'the new agent sees the repaired result');
  assert.match(await read(again.art, 2), /^First look in round 2/m);
  for (const [id, declined] of [['wrong-total', false], ['first-look-timetable', true]]) {
    const { art, calls } = await round2(id, declined);
    assert.equal(calls.length, 0, `${id}${declined ? ', declined' : ''}`);
    assert.match(await read(art, 2, { clock: handClock() }), /No first look in this round/);
  }
});

// The browser reads its own pictures back: `ask` gets the size of each and the name of the colour at a point.
async function inPictures(pictures, ask) {
  const browser = await openBrowser(lookup.binary);
  try {
    return await withPage(browser, 'about:blank', { width: 1440 }, ({ evaluate }) => evaluate(`Promise.all(${JSON.stringify(pictures.map((p) => p.toString('base64')))}.map(async (data) => {
      const image = new Image(); image.src = 'data:image/jpeg;base64,' + data; await image.decode();
      const { width, height } = image, canvas = Object.assign(document.createElement('canvas'), { width, height });
      const c = canvas.getContext('2d'); c.drawImage(image, 0, 0);
      const all = c.getImageData(0, 0, width, height).data;
      const names = { '100': 'red', '010': 'green', '001': 'blue', '101': 'magenta' };
      const name = (x, y) => names[[0, 1, 2].map((i) => Number(all[(y * width + x) * 4 + i] > 200)).join('')];
      return (${ask})({ width, height, name });
    }))`));
  } finally { await browser.close(); }
}

test('a page is drawn from its top to its lower end at both widths; without a browser the read says so', { skip: noBrowser }, async () => {
  if (lookup.error) throw lookup.error;
  const block = (color, height) => `<div style="background:${color};height:${height}px"></div>`;
  const { dir, art } = project('First look: open: site/tickets.html | who: a visitor on a phone | goal: buy two tickets', {
    // The style sheet is named from the root of the site, not of the project.
    'site/tickets.html': `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/look.css">${block('rgb(255,0,0)', 1000)}${block('rgb(0,255,0)', 9000)}${block('rgb(0,0,255)', 1000)}`,
    'site/look.css': 'body { margin: 0 }',
  });
  const agent = standIn({ answer: 'A flag.' });
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), browserFor: () => lookup, ...quiet });
  const [call] = agent.calls();
  const pictures = claudePictures(call);
  assert.equal(pictures.length, 12, 'six windows at each width');
  const labels = claudeText(call).match(/^\d+\. the page on a .*$/gm);
  for (const [at, label] of [[0, /phone, 390 .*\(the top\)/], [5, /phone, 390 .*\(the lower end\)/], [6, /desktop, 1440 .*\(the top\)/], [11, /desktop, 1440 .*\(the lower end\)/]]) assert.match(labels[at], label);
  const seen = await inPictures([0, 5, 6, 11].map((i) => pictures[i]), `({ width, height, name }) => [width, name(0, 0), name(width - 1, height - 1)]`);
  assert.deepEqual(seen, [[585, 'red', 'red'], [585, 'blue', 'blue'], [1440, 'red', 'red'], [1440, 'blue', 'blue']]);
  assert.match(await read(art, 1), /^Left out: on a phone, the windows 6 to 13 of 14\.$/m);

  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), browserFor: () => ({ binary: null }), ...quiet });
  assert.match(await read(art, 1), /missing: no Chrome or Chromium was found on this machine/);
});

test('what bars cover, what fades in late and what the site\'s own folder holds is in a picture, and files not found are counted', { skip: noBrowser }, async () => {
  if (lookup.error) throw lookup.error;
  // A bar stays at the lower edge, and a second one sticks to the top once its place has scrolled away. Each strip is seen
  // only by a window that starts less than one window further down, or, the last one, only at the lower end.
  const strip = (at, more) => `<div style="position:absolute;top:${at};height:100px;width:100%" ${more}></div>`;
  const { dir, art } = project('First look: open: site/shop/tickets.html | who: a visitor on a phone', {
    'site/shop/tickets.html': `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/look.css">
      <style>body { margin: 0; height: calc(200vh + 400px); position: relative } .bar { background: black; width: 100%; z-index: 1 }
        .red { background: rgb(255,0,0) } .green { background: rgb(0,255,0) } .blue { background: rgb(0,0,255); opacity: 0; transition: opacity .3s } .in { opacity: 1 }</style>
      <div style="height:300px"></div><div class="bar" style="position:sticky;top:0;height:100px"></div><div class="bar" style="position:fixed;bottom:0;height:200px"></div>
      ${strip('100px', 'id="styled"')}${strip('calc(100vh - 150px)', 'class="red"')}${strip('100vh', 'class="green"')}${strip('calc(200vh + 80px)', 'class="blue"')}
      <img src="/gone.png"><img src="/private/">
      <script>new IntersectionObserver(([e]) => e.isIntersecting && setTimeout(() => e.target.classList.add('in'), 100), { threshold: 1, rootMargin: '0px 0px -200px 0px' }).observe(document.querySelector('.blue'));</script>`,
    'site/look.css': '#styled { background: rgb(255,0,255) }',
  });
  if (POSIX) {
    // A link out of the project is not found, also where it stands for a folder.
    const outside = path.join(scratch('outside'), 'private.html');
    fs.writeFileSync(outside, 'x');
    fs.mkdirSync(path.join(dir, 'site/private'));
    fs.symlinkSync(outside, path.join(dir, 'site/private/index.html'));
    commit(dir, art);
  }
  const agent = standIn({ answer: 'Strips.' });
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), browserFor: () => lookup, ...quiet });
  const [call] = agent.calls();
  const labels = claudeText(call).match(/^\d+\. the page on a .*$/gm);
  // Per picture, the colours that are there over the whole height of their strip.
  const seen = await inPictures(claudePictures(call), `({ width, height, name }) => {
    const rows = {}; for (let y = 0; y < height; y++) { const n = name(width >> 1, y); if (n) rows[n] = (rows[n] ?? 0) + 1; }
    return Object.keys(rows).filter((n) => rows[n] > 95 * (width === 585 ? 1.5 : 1));
  }`);
  for (const where of ['phone', 'desktop']) {
    const colours = new Set(seen.filter((_, i) => labels[i].includes(where)).flat());
    assert.deepEqual([...colours].sort(), ['blue', 'green', 'magenta', 'red'], `${where}: late, under the upper bar, styled from the site's folder, under the lower bar`);
  }
  assert.match(await read(art, 1), /^The page asked for 2 files that were not found\.$/m);
});

test('a video is shown from start to end with its subtitles, and sound and timing are named as not judged', { skip: noFfmpeg }, async () => {
  const folder = scratch('film');
  fs.writeFileSync(path.join(folder, 's.srt'), '1\n00:00:00,500 --> 00:00:02,000\nWelcome to the hall\n');
  const part = (color) => ['-f', 'lavfi', '-i', `color=${color}:s=64x48:d=1:r=10`];
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...part('red'), ...part('lime'), ...part('blue'), '-i', 's.srt', '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1[v]', '-map', '[v]', '-map', '3:s', 'film.mkv'], { cwd: folder });
  const { dir, art } = project('First look: open: film.mkv | who: a visitor', { 'film.mkv': fs.readFileSync(path.join(folder, 'film.mkv')) });
  const agent = standIn({ answer: 'Three colours.' });
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), ...quiet });
  const [call] = agent.calls();
  assert.match(claudeText(call), /Welcome to the hall/);
  const colours = claudePictures(call).map((jpeg, i) => {
    fs.writeFileSync(path.join(folder, `${i}.jpg`), jpeg);
    const { stdout } = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', `${i}.jpg`, '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { cwd: folder, windowsHide: true });
    return ['red', 'green', 'blue'][[...stdout].findIndex((v) => v > 200)];
  });
  assert.deepEqual(colours, ['red', 'green', 'blue']);
  assert.match(await read(art, 1), /^Not judged: the sound and the timing of the video/m);

  if (!POSIX) return;
  // A subtitle file that is a link out of the project belongs to somebody else.
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', 'film.mkv', '-map', '0:v', '-c', 'copy', 'silent.mkv'], { cwd: folder });
  fs.copyFileSync(path.join(folder, 'silent.mkv'), path.join(dir, 'film.mkv'));
  fs.symlinkSync(path.join(folder, 's.srt'), path.join(dir, 'film.srt'));
  commit(dir, art);
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), ...quiet });
  assert.doesNotMatch(claudeText(agent.calls()[1]), /Welcome to the hall/);
  assert.match(await read(art, 1), /^The video has no subtitles that could be read\.$/m);
});

test('without a video tool the answer says that', async () => {
  const { dir, art } = project('First look: open: film.mp4 | who: a visitor', { 'film.mp4': 'x' });
  // A PATH with git alone.
  const bin = scratch('git-only');
  const real = run(process.execPath, ['-e', "const p=require('path'),f=require('fs');console.log(process.env.PATH.split(p.delimiter).map(d=>p.join(d,process.platform==='win32'?'git.exe':'git')).find(x=>f.existsSync(x)))"]);
  if (POSIX) fs.symlinkSync(real, path.join(bin, 'git'));
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(standIn({ answer: 'x' }), { PATH: POSIX ? bin : path.dirname(real) }), ...quiet });
  assert.match(await read(art, 1), /missing: no ffmpeg was found on this machine/);
});
