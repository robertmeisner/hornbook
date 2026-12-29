// DH-3063: a Codex session a workflow step opens stays out of the list of conversations Codex shows a person, and stays
// an ordinary saved session: same Codex home, sign-in, instructions, tools, id and log, resumed by its id. The installed
// Codex app-server runs here through hb's launch route, with a throwaway home and a local stand-in for the model, so no
// account is read and no provider is called. The list is read by a second app-server started without that route, as
// the desktop app would. The launcher itself is tested against a stand-in Codex, so that test runs where Codex is missing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { archonEnv } from '../src/archon.mjs';
import { agentPoolEnv } from '../src/node-env.mjs';

const win = process.platform === 'win32';
const WAIT_MS = 60000;
const CODEX = archonEnv().CODEX_BIN_PATH;
const needsCodex = { skip: !CODEX ? 'codex is not on PATH' : win && !/\.exe$/i.test(CODEX) && 'no codex.exe is on PATH, and Archon starts no other kind on Windows' };
const scratch = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
const POOL = { total: 2, continue: { codex: { idleSeconds: 600, contextTokens: 20000 } } };
const TOOLS = [{ name: 'step_note', description: 'note', inputSchema: { type: 'object', properties: {} } }];

const within = (promise, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: nothing within ${WAIT_MS} ms`)), WAIT_MS); })]).finally(() => clearTimeout(timer));
};

// The environment hb hands Archon for a project with `pool`, or without a pool.
function launch(codex, env, pool) {
  const dir = scratch('project');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ name: 'scratch', version: '0.0.1', ...(pool && { agentPool: pool }) }));
  return agentPoolEnv(dir, { ...env, HB_HOME: path.join(TEST_TMP, 'hb home'), CLAUDE_BIN_PATH: process.execPath, CODEX_BIN_PATH: codex },
    { workflow: 'hornbook-task', fastLane: false, artifacts: path.join(TEST_TMP, 'artifacts') });
}

// A throwaway Codex home whose model is a server of this test, which keeps each request it gets. Codex's own background
// calls (its plugin catalogue is a Git clone) are off, and a proxy that answers nothing stops any other way out.
async function world(t) {
  const root = scratch('world');
  const [home, user, cwd] = ['codex-home', 'user', 'work'].map((n) => path.join(root, n));
  for (const d of [home, user, cwd]) fs.mkdirSync(d);
  const asked = [];
  const model = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url.endsWith('/responses')) { res.writeHead(404); res.end('{}'); return; }
      asked.push({ authorization: req.headers.authorization, body: JSON.parse(body) });
      const id = `r${asked.length}`;
      const usage = { input_tokens: 10, input_tokens_details: null, output_tokens: 2, output_tokens_details: null, total_tokens: 12 };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of [{ type: 'response.created', response: { id } },
        { type: 'response.output_item.done', output_index: 0, item: { type: 'message', role: 'assistant', id: `m${id}`, content: [{ type: 'output_text', text: 'done' }] } },
        { type: 'response.completed', response: { id, usage } }]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));
  fs.writeFileSync(path.join(home, 'config.toml'), `model = "gpt-test"
model_provider = "standin"
cli_auth_credentials_store = "file"
[features]
plugins = false
apps = false
[analytics]
enabled = false
[model_providers.standin]
name = "standin"
base_url = "http://127.0.0.1:${model.address().port}/v1"
wire_api = "responses"
requires_openai_auth = true
supports_websockets = false
`);
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'not-a-key' }));
  fs.writeFileSync(path.join(home, 'AGENTS.md'), 'PERSONAL-INSTRUCTIONS\n');
  const env = { ...process.env, HOME: user, USERPROFILE: user, CODEX_HOME: home, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1' };
  const servers = [];
  t.after(async () => { for (const s of servers) await s.stop(); model.closeAllConnections(); model.close(); });
  const start = { cwd, sandbox: 'danger-full-access', approvalPolicy: 'never', model: 'gpt-test', config: { model_reasoning_effort: 'low' } };
  const server = async (at, capabilities = null) => {
    const run = path.basename(scratch('run'));
    const s = appServer(at.CODEX_BIN_PATH, { ...at, WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: 'implement' }) }, cwd);
    servers.push(s);
    // The handshake of Archon's Codex provider, which names capabilities only for a step with tools of its own.
    await s.ask('initialize', { clientInfo: { name: 'archon', title: 'Archon', version: '0' }, capabilities });
    s.tell({ method: 'initialized' });
    return { ...s, run };
  };
  const plain = { ...env, CODEX_BIN_PATH: CODEX };
  return {
    home, cwd, asked, start, server, plain, route: (pool) => launch(CODEX, env, pool),
    // The conversations a person sees, newest first, by the default query and by the one the desktop app sends.
    async listed() {
      const s = await server(plain);
      const seen = [];
      for (const query of [{}, { archived: false, modelProviders: [], sourceKinds: [], useStateDbOnly: true, sortKey: 'updated_at' }]) {
        const ids = [];
        for (let cursor = null; ;) {
          const { data, nextCursor } = await s.ask('thread/list', { ...query, cursor, limit: 50 });
          ids.push(...data.map((d) => d.id));
          if (!(cursor = nextCursor)) break;
        }
        seen.push(ids);
      }
      await s.stop();
      assert.deepEqual([...seen[0]].sort(), [...seen[1]].sort(), 'both queries show the same conversations');
      return seen[0].sort();
    },
    logs: () => fs.readdirSync(path.join(home, 'sessions'), { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl')),
  };
}

// One app-server process and a JSON-RPC client on its standard streams.
function appServer(bin, env, cwd) {
  const child = spawn(bin, ['app-server'], { env, cwd, stdio: 'pipe', windowsHide: true });
  const closed = new Promise((resolve) => { child.once('error', () => resolve(null)); child.once('close', resolve); });
  const waiting = new Map(), turns = new Set(), told = new Set();
  let rest = '', stderr = '', next = 0, turnDone = () => {};
  child.stdin.on('error', () => {});
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdout.on('data', (d) => {
    rest += d;
    for (let i; (i = rest.indexOf('\n')) >= 0; rest = rest.slice(i + 1)) {
      const m = JSON.parse(rest.slice(0, i));
      const about = m.method && (m.params?.threadId ?? m.params?.thread?.id);
      if (about) told.add(about);
      if (m.method === 'turn/completed') { turns.add(m.params.turn.id); turnDone(); }
      else if (!m.method) { assert.ok(waiting.has(m.id), `an answer nobody asked for: ${m.id}`); waiting.get(m.id)(m); waiting.delete(m.id); }
    }
  });
  const tell = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
  const ask = async (method, params) => {
    const id = next++;
    const answer = new Promise((resolve) => waiting.set(id, resolve));
    tell({ id, method, params });
    const m = await within(answer, method);
    assert.equal(m.error, undefined, `${method} is answered`);
    return m.result;
  };
  return {
    tell, ask, stderr: () => stderr,
    told: () => [...told], // the sessions Codex's notifications named
    // One turn of a session, to its end.
    async say(threadId, text) {
      const { turn } = await ask('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
      await within((async () => { while (!turns.has(turn.id)) await new Promise((resolve) => { turnDone = resolve; }); })(), 'turn/completed');
    },
    async stop() { child.stdin.end(); return within(closed, 'exit'); },
  };
}
// Opens a session as Archon does, gives it one turn and returns its id.
async function open(s, method, params, text) {
  const { thread } = await s.ask(method, params);
  await s.say(thread.id, text);
  return thread.id;
}

const pools = [['off', undefined], ...(win ? [] : [['on', { total: 2 }]])];
for (const [name, pool] of pools) {
  test(`a fresh workflow session is not in the chat list from its first turn, a person's own session is (pool ${name})`, needsCodex, async (t) => {
    const w = await world(t);
    const person = await w.server(w.plain);
    const control = await open(person, 'thread/start', w.start, 'my own chat');
    const s = await w.server(w.route(pool));
    const worker = await open(s, 'thread/start', w.start, 'a workflow step');
    assert.notEqual(worker, control);
    assert.deepEqual(await w.listed(), [control], 'the list shows the person\'s session once and nothing of the step');
    assert.equal(await s.stop(), 0);
    assert.deepEqual(await w.listed(), [control], 'also once the step has ended');
    assert.deepEqual(s.told(), [worker], 'Archon hears of its own session only');
    assert.doesNotMatch(s.stderr(), /chat list/);
  });
}

test('a fork Archon asks for is not in the chat list', needsCodex, async (t) => {
  const w = await world(t);
  const route = w.route();
  const s = await w.server(route);
  const first = await open(s, 'thread/start', w.start, 'first');
  const fork = await open(s, 'thread/fork', { ...w.start, threadId: first, excludeTurns: true }, 'second');
  assert.notEqual(fork, first);
  assert.match(JSON.stringify(w.asked.at(-1).body.input), /first.*second/, 'the fork holds the earlier turn');
  assert.deepEqual(await w.listed(), []);
});

test('a session the pool carries to another run is not in the chat list, and is still reported as carried', { skip: (win && 'the agent pool is offered on Linux and macOS only') || needsCodex.skip }, async (t) => {
  const w = await world(t);
  const route = w.route(POOL);
  const one = await w.server(route);
  const first = await open(one, 'thread/start', w.start, 'run one');
  assert.equal(await one.stop(), 0);
  const two = await w.server(route);
  const carried = await open(two, 'thread/start', w.start, 'run two');
  assert.equal(await two.stop(), 0);
  const line = JSON.parse(fs.readFileSync(path.join(TEST_TMP, 'artifacts', two.run, 'agent-pool.jsonl'), 'utf8'));
  assert.deepEqual([line.start, line.from], ['carried', first]);
  assert.notEqual(carried, first);
  assert.match(JSON.stringify(w.asked.at(-1).body.input), /run one.*run two/, 'the second run holds the earlier turn');
  assert.deepEqual(await w.listed(), []);
});

test('a workflow session is resumed by its id after a restart with its context and one log, still out of the list', needsCodex, async (t) => {
  const w = await world(t);
  const route = w.route();
  const one = await w.server(route);
  const id = await open(one, 'thread/start', w.start, 'before the restart');
  assert.equal(await one.stop(), 0);
  const two = await w.server(route);
  assert.equal(await open(two, 'thread/resume', { ...w.start, threadId: id, excludeTurns: true }, 'after the restart'), id);
  assert.equal(await two.stop(), 0);
  assert.match(JSON.stringify(w.asked.at(-1).body.input), /before the restart.*after the restart/);
  const logs = w.logs().filter((f) => f.includes(id));
  assert.equal(logs.length, 1, 'one session log');
  assert.match(fs.readFileSync(path.join(w.home, 'sessions', logs[0]), 'utf8'), /before the restart[^]*after the restart/);
  assert.deepEqual(await w.listed(), []);
});

test('a session made before, resumed by a workflow step, keeps its id, its context and its place in the list', needsCodex, async (t) => {
  const w = await world(t);
  const person = await w.server(w.plain);
  const id = await open(person, 'thread/start', w.start, 'made before');
  assert.equal(await person.stop(), 0);
  const s = await w.server(w.route());
  assert.equal(await open(s, 'thread/resume', { ...w.start, threadId: id, excludeTurns: true }, 'resumed'), id);
  assert.match(JSON.stringify(w.asked.at(-1).body.input), /made before.*resumed/);
  assert.deepEqual(await w.listed(), [id]);
});

test('a workflow session works like a plain one: same home, sign-in, instructions, folder and tools, one request per turn', needsCodex, async (t) => {
  const w = await world(t);
  const start = { ...w.start, dynamicTools: TOOLS };
  const seen = [];
  for (const at of [w.plain, w.route()]) {
    const s = await w.server(at, { experimentalApi: true, requestAttestation: false });
    const id = await open(s, 'thread/start', start, 'the same turn');
    assert.equal(await s.stop(), 0);
    assert.equal(w.logs().filter((f) => f.includes(id)).length, 1, 'its log lies in the same Codex home');
    const [{ authorization, body }, ...more] = w.asked.splice(0);
    assert.equal(more.length, 0, 'one model request for one turn');
    seen.push({ authorization, model: body.model, instructions: body.instructions, input: body.input.map(({ role, content }) => ({ role, content })), tools: body.tools });
  }
  const text = JSON.stringify(seen[0]);
  for (const part of ['Bearer not-a-key', 'PERSONAL-INSTRUCTIONS', w.cwd, 'step_note']) assert.ok(text.includes(JSON.stringify(part).slice(1, -1)), `the plain session sends ${part}`);
  assert.deepEqual(seen[1], seen[0]);
});

test('the launcher starts Codex without a shell and hands on its arguments, input, output and exit status', async () => {
  const dir = scratch('stand in');
  const codex = path.join(dir, 'codex.cjs');
  fs.writeFileSync(codex, `let text = '';
process.stdin.on('data', (d) => { text += d; });
process.stdin.on('end', () => {
  const { NODE_OPTIONS, CODEX_BIN_PATH } = process.env;
  process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), text, cwd: process.cwd(), NODE_OPTIONS, CODEX_BIN_PATH }));
  process.stderr.write('from codex');
  process.exit(23);
});`);
  const env = launch(codex, { ...process.env, NODE_OPTIONS: '--no-deprecation' });
  assert.notEqual(env.CODEX_BIN_PATH, codex, 'the launch prepared a launcher for Codex');
  const args = ['app-server', '-c', 'store="a b"', 'back\\slash\\', '', 'ü %PATH% & "q\\"'];
  // Input, output and exit status, with the standard streams Archon gives Codex, and once more in a process group of its own.
  for (const detached of [false, true]) {
    const child = spawn(env.CODEX_BIN_PATH, args, { env, cwd: dir, stdio: 'pipe', windowsHide: true, detached });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const ended = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    child.stdin.end('{"id":1}\nline ü\n');
    assert.equal(await within(ended, 'exit'), 23, err);
    assert.deepEqual(JSON.parse(out), { argv: args, text: '{"id":1}\nline ü\n', cwd: fs.realpathSync.native(dir), NODE_OPTIONS: '--no-deprecation', CODEX_BIN_PATH: codex });
    assert.equal(err, 'from codex');
  }
});
