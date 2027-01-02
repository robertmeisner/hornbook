// DH-3098: the first look of a task's run. An agent that knows nothing about the project sees the finished result beside the
// review. The agent here is a stand-in program that records what it was given, so no model is called.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { LIMIT_MS, VIDEO_LIMIT_MS, askedLook, look, read } from '../components/workflows/.shared/first-look.mjs';
import { STILL_MS, still } from '../components/workflows/.shared/first-look-page.mjs';
import { processesNaming, windowsDescendants } from '../components/workflows/.shared/first-look-processes.mjs';
import { agentPoolEnv } from '../src/node-env.mjs';
import { builtNodes } from './built-nodes.mjs';
import { CRITERION, DESCRIPTION, DIFF, POSIX, SHARED, TITLE, claudePictures, claudeText, commit, git, handClock, lookAt, noBrowser, noFfmpeg, programs, project, quiet, run, scratch, standIn, until } from './first-look-kit.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { BROWSER_TMP, findFullBrowser } from './ui-drawn-browser.mjs';

// A PATH with git alone.
function gitOnly() {
  const name = POSIX ? 'git' : 'git.exe';
  const real = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, name)).find((file) => fs.existsSync(file));
  if (!POSIX) return path.dirname(real);
  const bin = scratch('git-only');
  fs.symlinkSync(real, path.join(bin, name));
  return bin;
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
  assert.equal(asked('First look: who: x | run: `node a.mjs`.').run, 'node a.mjs', 'a full stop after the backticks ends the sentence');
  assert.deepEqual(asked('- `First look : open: site/a.html | who: a visitor on a phone | goal: buy two tickets`.'), all);
  // A line an editor wrapped keeps its parts, or is named; it never loses one in silence.
  for (const wrapped of ['First look: open: site/a.html | who: a visitor on a phone |\ngoal: buy two tickets', 'First look: open: site/a.html | who: a visitor on a phone\n| goal: buy two tickets',
    'First look: open: site/a.html | who: a visitor\non a phone | goal: buy two tickets', '- First look: open: site/a.html | who: a visitor on a phone\n  goal: buy two\n  tickets\n- The rest']) {
    assert.deepEqual(asked(wrapped), all, wrapped);
  }
  assert.match(asked('First look: open: site/a.html | who: a visitor on a phone | goal: buy two\ntickets').problem, /goes on in the next line/);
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

test('a command gets no variable of the run and no key of an agent, and its output loses only the names of the hidden folders', async () => {
  const { dir, art } = project('First look: run: node print.mjs | who: a visitor');
  fs.writeFileSync(path.join(dir, 'print.mjs'), `const dir = ${JSON.stringify(dir)}; console.log(\`[\${process.env.LOG_DIR} \${process.env.USER_MESSAGE} \${process.env.SHOP} \${process.env.KEPT}] \${process.env.PYTHONUNBUFFERED} https://docs.example\${dir}/a my\${dir} \${dir}er in \${dir}/b\`);\n`);
  commit(dir, art);
  const agent = standIn({ answer: 'x' });
  const env = { LOG_DIR: 'the log', USER_MESSAGE: 'the task', SHOP: 'an input of the run', KEPT: 'kept', ARCHON_RUN_ENV_KEYS: JSON.stringify(['LOG_DIR', 'USER_MESSAGE', 'SHOP']) };
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent, env), ...quiet });
  const shown = /\[.*/.exec(claudeText(agent.calls()[0]))[0].replaceAll('\\', '/'), name = dir.replaceAll('\\', '/');
  assert.equal(shown, `[undefined undefined undefined kept] 1 https://docs.example${name}/a my${name} ${name}er in …/b`);

  // Made-up keys: two every project may have, one of each place in the project's settings, and the two a shared harness brings, which
  // only the installed release names. A name in capitals alone makes no key.
  const names = ['DEEPSEEK_API_KEY', 'GEMINI_API_KEY', 'SHOP_ROUTER_KEY', 'SHOP_CLAUDE_KEY', 'SHOP_PI_KEY', 'SHARED_PROFILE_KEY', 'SHARED_STEP_KEY', 'SHOP_MAPS_API_KEY'];
  const shop = project('First look: run: node keys.mjs | who: a visitor', {
    'keys.mjs': `console.log('got ' + ${JSON.stringify(names)}.filter((name) => process.env[name]).join(' ') + '.');`,
    'hornbook.json': JSON.stringify({ providers: { pi: { keys: { openrouter: 'SHOP_ROUTER_KEY', local: null } } }, providerProfiles: { profiles: {
      work: { modelSet: 'work-claude', accounts: { claude: { apiKeyEnv: { anthropic: 'SHOP_CLAUDE_KEY' } } } }, pi: { modelSet: 'pi', accounts: { pi: { apiKeyEnv: { openai: 'SHOP_PI_KEY' } } } } } } }),
    '.hornbook/active.json': JSON.stringify({ release: 'shop-1' }),
    '.hornbook/releases/shop-1/release.json': JSON.stringify({
      archon: { models: { 'hornbook-task': { review: { provider: 'pi', model: 'groq/x', key: 'SHARED_STEP_KEY' } } } },
      providerProfiles: { profiles: [{ id: 'shared', accounts: { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: 'SHARED_PROFILE_KEY' } } } } }] },
    }),
  });
  await look(shop.art, 1, 'claude', 'm', { source: shop.dir, env: programs(agent, Object.fromEntries(names.map((name) => [name, 'made-up']))), ...quiet });
  assert.equal(/^got .*/m.exec(claudeText(agent.calls()[1]))[0], 'got SHOP_MAPS_API_KEY.');
  const linked = scratch('linked');
  git(shop.dir, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
  fs.rmSync(path.join(linked, '.hornbook/releases/shop-1'), { recursive: true });
  const reviewer = standIn({ answer: 'x' });
  await look(shop.art, 1, 'claude', 'm', { source: linked, env: programs(reviewer, Object.fromEntries(names.map((name) => [name, 'made-up']))), ...quiet });
  assert.equal(reviewer.calls().length, 1, await read(shop.art, 1));
  assert.equal(/^got .*/m.exec(claudeText(reviewer.calls()[0]))[0], 'got SHOP_MAPS_API_KEY.');
  // DH-3189: without the record nobody knows the shared keys, so the command does not run and the look names what is missing.
  for (const [gone, missing] of [['.hornbook/releases/shop-1', 'release.json'], ['.hornbook/active.json', 'active.json']]) {
    fs.renameSync(path.join(shop.dir, gone), path.join(shop.dir, 'away'));
    await look(shop.art, 1, 'claude', 'm', { source: shop.dir, env: programs(agent, Object.fromEntries(names.map((name) => [name, 'made-up']))), ...quiet });
    fs.renameSync(path.join(shop.dir, 'away'), path.join(shop.dir, gone));
    assert.deepEqual(agent.calls().slice(2).map((call) => /^got .*/m.exec(claudeText(call))[0]), [], `the command ran without ${missing}`);
    assert.match(await read(shop.art, 1), new RegExp(`^The first look is missing: ${missing.replace('.', '\\.')} .*keys a command must not get`));
  }
});

test('what a command prints arrives as a terminal shows it: both outputs in their order, and a line that writes over itself once', async () => {
  const { dir, art } = project('First look: run: node print.mjs | who: a visitor');
  // The states of the progress line alone are more than what is shown of a long output.
  fs.writeFileSync(path.join(dir, 'print.mjs'), `import fs from 'node:fs';
    for (let n = 1; n <= 6; n++) fs.writeSync(1 + n % 2, \`line \${n}\\n\`);
    for (let n = 0; n <= 5000; n++) fs.writeSync(2, \`\\rloading \${n} of 5000\`);
    fs.writeSync(1, '\\r\\ndone\\r\\n'); process.exit(3);\n`);
  commit(dir, art);
  const agent = standIn({ answer: 'x' });
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), ...quiet });
  assert.equal(/={10}\n([^]*?)\n={10}/.exec(claudeText(agent.calls()[0]))[1].replaceAll('\r', ''), 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nloading 5000 of 5000\ndone');
  assert.match(await read(art, 1), /^The command ended with exit code 3\. Nobody could type anything into it\.$/m);
});

test('the agent runs on the account of the review and keeps its switches, or it does not run', async () => {
  const { dir, art } = project('First look: open: tickets.txt | who: a visitor');
  const agent = standIn({ answer: 'x' });
  const asked = async (source, provider, more) => {
    const before = agent.calls().length;
    await look(art, 1, provider, 'm', { source, env: programs(agent, more), ...quiet });
    return { call: agent.calls()[before], answer: await read(art, 1) };
  };
  const gateway = `https://gateway.example${dir.replaceAll('\\', '/').replace(/^(?=\w)/, '/')}`;
  const { call } = await asked(dir, 'claude', { ANTHROPIC_BASE_URL: gateway, ANTHROPIC_AUTH_TOKEN: 'token', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1', CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1' });
  assert.deepEqual(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'DISABLE_AUTOUPDATER', 'DISABLE_TELEMETRY', 'DO_NOT_TRACK', 'CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK'].map((name) => call.env[name]), [gateway, 'token', '1', '1', '1', '1']);
  assert.ok((await asked(dir, 'codex', {})).call.args.includes('analytics.enabled=false'));
  for (const [provider, name, value] of [['claude', 'CLAUDE_CONFIG_DIR', path.join(dir, 'account')], ['codex', 'CODEX_HOME', path.join(dir, 'account')], ['claude', 'CLAUDE_CONFIG_DIR', 'account']]) {
    const { call: started, answer } = await asked(dir, provider, { [name]: value });
    assert.equal(started, undefined, `no agent on another account than ${name} names`);
    assert.match(answer, new RegExp(`^The first look is missing: .*${name}`));
  }
  // The settings of a cloud are the review's account only when the review runs there.
  const key = path.join(dir, 'key.json'), clouds = [['GOOGLE_APPLICATION_CREDENTIALS', 'CLAUDE_CODE_USE_VERTEX'], ['AWS_CONFIG_FILE', 'CLAUDE_CODE_USE_BEDROCK'], ['AWS_SHARED_CREDENTIALS_FILE', 'CLAUDE_CODE_USE_BEDROCK']];
  for (const [i, [name, cloud]] of clouds.entries()) {
    for (const off of [{}, { [cloud]: '0' }, { [clouds[i ? 0 : 1][1]]: '1' }]) {
      const { call: started, answer } = await asked(dir, 'claude', { [name]: key, ...off });
      assert.ok(started, `${name} beside ${JSON.stringify(off)}: ${answer}`);
      assert.equal(started.env[name], undefined);
    }
    const { call: started, answer } = await asked(dir, 'claude', { [name]: key, [cloud]: '1' });
    assert.equal(started, undefined);
    assert.match(answer, new RegExp(`^The first look is missing: .*${name}`));
  }
  const { call: abroad } = await asked(dir, 'claude', { CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'club' });
  assert.equal(abroad.env.AWS_PROFILE, 'club');
  // The project is a worktree of a bare repository, and the account lies beside that.
  const folder = scratch('bare');
  git(dir, 'clone', '-q', '--bare', dir, path.join(folder, 'club.git'));
  git(path.join(folder, 'club.git'), 'worktree', 'add', '-q', '--detach', path.join(folder, 'work'));
  const beside = await asked(path.join(folder, 'work'), 'claude', { CLAUDE_CONFIG_DIR: path.join(folder, 'account') });
  assert.equal(beside.call?.env.CLAUDE_CONFIG_DIR, path.join(folder, 'account'), beside.answer);
});

test('Claude Code is found where the review finds it', { skip: !POSIX && 'the stand-in for an installed program is a shell script' }, async () => {
  const { dir, art } = project('First look: open: tickets.txt | who: a visitor');
  const agent = standIn({ answer: 'Tickets.' }), home = scratch('home');
  fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local/bin/claude'), `#!/bin/sh\nexec '${process.execPath}' '${agent.file}' "$@"\n`, { mode: 0o755 });
  // Git alone is on PATH, so a program of the person is never started.
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent, { CLAUDE_BIN_PATH: undefined, HOME: home, PATH: gitOnly() }), ...quiet });
  assert.match(await read(art, 1), /Tickets\./);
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
  assert.match(step('First look: open: docs | who: x', 'claude', nowhere), /missing: docs is a folder without an index\.html\.$/m);
  assert.match(step('First look: open: note.txt | who: x', 'claude', nowhere, { 'note.txt': Buffer.from('Gr\xfc\xdfe', 'latin1') }), /missing: the file cannot be read as text in UTF-8\.$/m);
  assert.match(step('First look: run: node -e 0 | who: x', 'claude', nowhere), /missing: the command printed nothing/);
  assert.match(step('First look: run: node -e "process.exit(3)" | open: out.txt | who: x', 'claude', nowhere), /missing: out\.txt is not in the reviewed commit and the command did not make it\. The command ended with exit code 3\. Nobody could type anything into it\.$/m);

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

test('a page is drawn from its top to its lower end at both widths; without a browser the read says so', { skip: noBrowser }, async () => {
  const block = (color, height) => `<div style="background:${color};height:${height}px"></div>`;
  const files = {
    // The style sheet is named from the root of the site, not of the project.
    'site/tickets.html': `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/look.css">${block('rgb(255,0,0)', 1000)}${block('rgb(0,255,0)', 9000)}${block('rgb(0,0,255)', 1000)}`,
    'site/look.css': 'body { margin: 0 }',
  };
  const { labels, seen, answer } = await lookAt(files, 'site/tickets.html');
  assert.equal(seen.length, 12, 'six pictures at each width');
  for (const [at, label] of [[0, /phone, 390 .*first window/], [5, /phone, 390 .*\(the lower end\)$/], [6, /desktop, 1440 .*first window/], [11, /desktop, 1440 .*\(the lower end\)$/]]) assert.match(labels[at], label);
  assert.deepEqual([0, 5, 6, 11].map((i) => [seen[i].width, seen[i].first, seen[i].last]), [[585, 'red', 'red'], [585, 'blue', 'blue'], [1440, 'red', 'red'], [1440, 'blue', 'blue']]);
  assert.match(answer, /^Left out: on a phone, the page from \d+ to \d+ of 11000 pixels below its top\.$/m);

  const { dir, art } = project('First look: open: site/tickets.html | who: a visitor', files);
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(standIn({ answer: 'x' })), browserFor: () => ({ binary: null }), ...quiet });
  assert.match(await read(art, 1), /missing: no Chrome or Chromium was found on this machine/);
});

test('what fades in late and what the site\'s own folder holds is in a picture, and files not found are counted', { skip: noBrowser }, async () => {
  // A bar stays at the lower edge, and a second one sticks to the top once its place has scrolled away.
  const strip = (at, more) => `<div style="position:absolute;top:${at};height:100px;width:100%" ${more}></div>`;
  const { whole, answer } = await lookAt({
    'site/shop/tickets.html': `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/look.css">
      <style>body { margin: 0; height: calc(200vh + 400px); position: relative } .bar { background: black; width: 100%; z-index: 1 }
        .red { background: rgb(255,0,0) } .green { background: rgb(0,255,0) } .blue { background: rgb(0,0,255); opacity: 0; transition: opacity .3s } .in { opacity: 1 }</style>
      <div style="height:300px"></div><div class="bar" style="position:sticky;top:0;height:100px"></div><div class="bar" style="position:fixed;bottom:0;height:200px"></div>
      ${strip('100px', 'id="styled"')}${strip('calc(100vh - 150px)', 'class="red"')}${strip('100vh', 'class="green"')}${strip('calc(200vh + 80px)', 'class="blue"')}
      <img src="/gone.png"><img src="/private/">
      <script>new IntersectionObserver(([e]) => e.isIntersecting && setTimeout(() => e.target.classList.add('in'), 100), { threshold: 1, rootMargin: '0px 0px -200px 0px' }).observe(document.querySelector('.blue'));</script>`,
    'site/look.css': '#styled { background: rgb(255,0,255) }',
  }, 'site/shop/tickets.html', { prepareProject: (dir) => {
    if (!POSIX) return;
    // A link out of the project is not found, also where it stands for a folder.
    const outside = path.join(scratch('outside'), 'private.html');
    fs.writeFileSync(outside, 'x');
    fs.mkdirSync(path.join(dir, 'site/private'));
    fs.symlinkSync(outside, path.join(dir, 'site/private/index.html'));
  } });
  for (const where of ['phone', 'desktop']) assert.deepEqual(whole(where), ['blue', 'green', 'magenta', 'red'], `${where}: late, under the upper bar, styled from the site's folder, under the lower bar`);
  assert.match(answer, /^The page asked for 2 files that were not found\.$/m);
});

test('a browser that never answers ends the look of a page and of a picture with its reason, after two minutes for one command', { skip: !POSIX && 'a script cannot stand in for the browser on Windows' }, async (t) => {
  const silent = path.join(scratch('silent'), 'browser.cjs');
  fs.writeFileSync(silent, `#!${process.execPath}\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
  // The browser's limits, for an answer and for its end, run out at once.
  const { setTimeout: real } = globalThis;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => real(fn, [5000, 30000, 120000].includes(ms) ? 20 : ms, ...rest));
  for (const [open, files] of [['page.html', { 'page.html': '<p>Hall</p>' }], ['picture.svg', { 'picture.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' }]]) {
    const { dir, art } = project(`First look: open: ${open} | who: a visitor`, files);
    await look(art, 1, 'claude', 'm', { source: dir, env: programs(standIn({ answer: 'x' })), browserFor: () => ({ binary: silent }), ...quiet });
    assert.match(await read(art, 1), /missing: .*Browser\.getVersion: no answer within 120000 ms/, open);
  }
});

const full = POSIX ? findFullBrowser() : { reason: 'an installed Chrome on Windows does not start in the home folder of a test' };
test('a full Chrome keeps no download and leaves the temporary folder empty, also when the look is stopped while a file never comes', { skip: full?.binary ? false : full?.reason ?? 'no full Chrome was found' }, async (t) => {
  const home = scratch('home'), tmp = fs.mkdtempSync(path.join(BROWSER_TMP, 't-')), before = process.env.TMPDIR;
  const env = programs(standIn({ answer: 'x' }), { HOME: home, TMPDIR: tmp }), browserFor = () => ({ binary: full.binary });
  let asked = 0, late = 0;
  const server = http.createServer(() => { asked++; });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // Counts each limit of 120 seconds, the browser's for one answer and for a page to load, that ran out.
  const { setTimeout: real } = globalThis;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => real(ms === 120000 ? () => { late++; fn(); } : fn, ms, ...rest));
  process.env.TMPDIR = tmp;
  try {
    const files = { 'plan.html': '<p>Hall</p><script>const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["x"])); a.download = "plan.txt"; a.click();</script>',
      'wait.html': `<p>Hall</p><img src="http://127.0.0.1:${server.address().port}/hall.png">` };
    const plan = project('First look: open: plan.html | who: a visitor', files);
    await look(plan.art, 1, 'claude', 'm', { source: plan.dir, env, browserFor, ...quiet });
    assert.match(await read(plan.art, 1), /^First look in round 1/);
    assert.deepEqual(fs.readdirSync(tmp), []);
    assert.deepEqual(fs.readdirSync(home, { recursive: true }).filter((name) => /plan|crdownload/i.test(name)), []);

    const waits = project('First look: open: wait.html | who: a visitor', files), stop = new AbortController();
    const looked = look(waits.art, 1, 'claude', 'm', { source: waits.dir, env, browserFor, stopped: stop.signal, ...quiet });
    try { await until(() => asked, 'the wait of the page'); } finally { stop.abort(); await looked; }
    assert.match(await read(waits.art, 1), /missing: the step was stopped/);
    assert.equal(late, 0, 'the step waited for no limit to run out');
    assert.deepEqual(fs.readdirSync(tmp), []);
  } finally { process.env.TMPDIR = before; server.close(); server.closeAllConnections(); }
});

test('a page is restless when something moved, not when its pictures take long', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const slow = (pictures) => { let n = 0; return still(async () => { now += STILL_MS + 500; return pictures(n++); }, () => false, STILL_MS, 3); };
  assert.deepEqual(await slow(() => 'same'), { data: 'same', stood: true });
  assert.equal((await slow((n) => `another ${n}`)).stood, false);
  // Two pictures of each state: something still changes, and nobody waits for its end for ever.
  assert.equal((await slow((n) => `another ${n >> 1}`)).stood, false);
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
  const colours = (call) => claudePictures(call).map((jpeg, i) => {
    fs.writeFileSync(path.join(folder, `${i}.jpg`), jpeg);
    const { stdout } = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', `${i}.jpg`, '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { cwd: folder, windowsHide: true });
    return ['red', 'green', 'blue'][[...stdout].findIndex((v) => v > 200)];
  });
  assert.deepEqual(colours(call), ['red', 'green', 'blue']);
  assert.match(await read(art, 1), /^Not judged: the sound and the timing of the video/m);

  // Two pictures that stand for three seconds each: at each time the one that is on the screen then is shown.
  const still = (color) => ['-f', 'lavfi', '-i', `color=${color}:s=64x48:d=3:r=1/3`];
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...still('red'), ...still('blue'), '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]', '-map', '[v]', 'slides.gif'], { cwd: folder });
  const slides = project('First look: open: slides.gif | who: a visitor', { 'slides.gif': fs.readFileSync(path.join(folder, 'slides.gif')) });
  await look(slides.art, 1, 'claude', 'm', { source: slides.dir, env: programs(agent), ...quiet });
  assert.deepEqual(colours(agent.calls()[1]), ['red', 'red', 'red', 'blue', 'blue', 'blue']);

  // A file that was cut off, as by a copy that stopped, with its index at the start, and one that needs none. With one picture
  // a second the last times of what is left hold the same picture.
  for (const [name, rate, ...how] of [['clip.mp4', 10, '-movflags', '+faststart'], ['clip.mkv', 10], ['slow.mp4', 1, '-movflags', '+faststart']]) {
    run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=s=320x240:d=8:r=${rate}`, '-c:v', 'mpeg4', ...how, name], { cwd: folder });
    const bytes = fs.readFileSync(path.join(folder, name));
    for (const [file, broken] of [[bytes, false], [bytes.subarray(0, bytes.length / 2), true]].slice(rate === 1 ? 1 : 0)) {
      const clip = project(`First look: open: ${name} | who: a visitor`, { [name]: file }), viewer = standIn({ answer: 'A clock.' });
      await look(clip.art, 1, 'claude', 'm', { source: clip.dir, env: programs(viewer), ...quiet });
      const pictures = claudePictures(viewer.calls()[0]).map((picture) => picture.toString('base64')), answer = await read(clip.art, 1);
      assert.ok(pictures.length > 2, `${name}: ${answer}`);
      assert.equal(new Set(pictures).size, pictures.length, `${name}, ${broken ? 'cut off' : 'whole'}: no picture twice`);
      assert.equal(/^The video file is damaged: .* up to 0:0[345] of the 0:08 it names\.$/m.test(answer), broken, `${name}: ${answer}`);
      assert.equal(/damaged/.test(answer), broken);
    }
  }

  if (!POSIX) return;
  // A subtitle file that is a link out of the project belongs to somebody else.
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', 'film.mkv', '-map', '0:v', '-c', 'copy', 'silent.mkv'], { cwd: folder });
  fs.copyFileSync(path.join(folder, 'silent.mkv'), path.join(dir, 'film.mkv'));
  fs.symlinkSync(path.join(folder, 's.srt'), path.join(dir, 'film.srt'));
  commit(dir, art);
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), ...quiet });
  assert.doesNotMatch(claudeText(agent.calls()[2]), /Welcome to the hall/);
  assert.match(await read(art, 1), /^The video has no subtitles that could be read\.$/m);
});

// A PNG file whose picture is `inner` with a frame of `outer` as wide as a quarter of it, both [red, green, blue, opacity]. With
// `moves` it changes for ever between that picture and itself.
function png(width, height, inner, outer = inner, moves = false) {
  const chunk = (type, data) => { const all = Buffer.alloc(data.length + 12); all.writeUInt32BE(data.length); all.write(type, 4); data.copy(all, 8); all.writeUInt32BE(zlib.crc32(all.subarray(4, -4)), data.length + 8); return all; };
  const head = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0]);
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4);
  const middle = (at, length) => at >= length / 4 && at < length * 3 / 4;
  const rows = Array.from({ length: height }, (_, y) => [0, ...Array.from({ length: width }, (_, x) => (middle(x, width) && middle(y, height) ? inner : outer)).flat()]);
  const data = zlib.deflateSync(Buffer.from(rows.flat())), number = (...all) => Buffer.concat(all.map((n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; }));
  const frame = (n) => chunk('fcTL', Buffer.concat([number(n, width, height, 0, 0), Buffer.from([0, 1, 0, 2, 0, 0])]));
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), ...(moves ? [chunk('acTL', number(2, 0)), frame(0)] : []), chunk('IDAT', data),
    ...(moves ? [frame(1), chunk('fdAT', Buffer.concat([number(2), data]))] : []), chunk('IEND', Buffer.alloc(0))]);
}

test('a picture is shown in its own shape, a transparent one on a white and on a dark ground, and what is too small to read or moves is named', { skip: noBrowser }, async () => {
  const wide = await lookAt({ 'map.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="600"><rect width="3000" height="600" fill="white"/><rect width="300" height="300" fill="rgb(255,0,0)"/><rect x="2700" width="300" height="600" fill="rgb(0,0,255)"/></svg>' }, 'map.svg');
  assert.match(wide.text, /You see a picture for the first time/);
  assert.deepEqual(wide.seen.map(({ width, height, first, last }) => [Math.round(width / height), first, last]), [[5, 'red', 'blue']]);
  assert.match(wide.answer, /^Not judged: fine detail/m);
  const tall = await lookAt({ 'poster.png': png(171, 1700, [255, 0, 0, 255]) }, 'poster.png');
  assert.deepEqual(tall.seen.map(({ width, height, first, last }) => [Math.round(height / width), first, last]), [[10, 'red', 'red']]);
  assert.match(tall.answer, /^Not judged: fine detail/m);
  assert.doesNotMatch(tall.answer, /transparent/, 'half a pixel at its edge lets nothing through');
  const small = await lookAt({ 'photo.png': png(80, 60, [255, 0, 0, 255]) }, 'photo.png');
  assert.deepEqual(small.seen.map(({ width, height }) => [width, height]), [[80, 60]]);
  assert.doesNotMatch(small.answer, /^Not judged/m);
  const moving = await lookAt({ 'photo.png': png(80, 60, [255, 0, 0, 255], undefined, true) }, 'photo.png');
  assert.deepEqual(moving.seen.map(({ width, height }) => [width, height]), [[80, 60]]);
  assert.match(moving.answer, /^Not judged: movement/m);
  const chart = await lookAt({ 'chart.png': png(80, 60, [136, 136, 136, 255], [0, 0, 0, 0]) }, 'chart.png');
  assert.deepEqual(chart.seen.map(({ corner }) => corner.map((c) => Math.round(c / 20) * 20)), [[260, 260, 260], [40, 40, 40]]);
  assert.match(chart.text, /^1\. the picture, on a white ground\n2\. the same picture, on a dark ground$/m);
  assert.match(chart.answer, /^The picture is transparent in places, so it was shown twice/m);
  const one = await lookAt({ 'logo.gif': Buffer.from('R0lGODdhAQABAIAAAP8AAP///ywAAAAAAQABAAACAkQBADs=', 'base64') }, 'logo.gif');
  assert.match(one.text, /You see a picture for the first time/);
  assert.equal(one.seen.length, 1, 'a moving picture file with one picture');
  const { dir, art } = project('First look: open: photo.png | who: a visitor', { 'photo.png': png(80, 60, [255, 0, 0, 255]) }), agent = standIn({ answer: 'x' });
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent), browserFor: () => ({ binary: null }), ...quiet });
  assert.equal(claudePictures(agent.calls()[0]).length, 1, 'no browser to measure it with');
  assert.match(await read(art, 1), /^Not judged: fine detail and transparent places, because no /m);
});

test('without a video tool the answer says that', async () => {
  const { dir, art } = project('First look: open: film.mp4 | who: a visitor', { 'film.mp4': 'x' });
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(standIn({ answer: 'x' }), { PATH: gitOnly() }), ...quiet });
  assert.match(await read(art, 1), /missing: no ffmpeg was found on this machine/);
});
