// DH-3110: the console hb starts refuses what another website sends it, before Archon sees the request.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { consoleChild } from '../src/archon.mjs';
import { statePath } from '../src/names.mjs';
import { toolPath } from '../src/tools.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const archon = { version: '0.13.2', bin: { [`${process.platform}-${process.arch}`]: 'archon' } };
const dir = fs.mkdtempSync(path.join(TEST_TMP, 'dh3110-'));
writeJson(path.join(statePath(dir, 'releases', 'fixture-1.0.0'), 'release.json'), { id: 'fixture-1.0.0', tools: { archon } });
writeJson(statePath(dir, 'active.json'), { release: 'fixture-1.0.0', content: 'fixture-1.0.0-content', history: [] });
writeFile(toolPath('archon', archon), 'fake archon');
test.after(() => removeFolder(dir));

// The environment consoleChild hands the console it starts.
function consoleEnv(port, env) {
  let seen;
  consoleChild(dir, port, { env: { HOST: '127.0.0.1', ...env }, spawnImpl: (_bin, _args, opts) => { seen = opts.env; return Object.assign(new EventEmitter(), { pid: 4242 }); } });
  return seen;
}

// Starts a stand-in for Archon's server in `env` as Bun does: the modules BUN_OPTIONS names load first, then the program
// calls Bun.serve, on every address when it finds no HOST. `ask` sends one request and gives its status and whether Archon
// saw it.
let loads = 0;
async function startServer(env) {
  const names = ['BUN_OPTIONS', 'WEB_UI_ORIGIN', 'HOST'];
  const saved = names.map((name) => process.env[name]);
  const bun = (globalThis.Bun ??= {});
  const realServe = bun.serve;
  const put = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  const seen = [];
  let options;
  bun.serve = (given) => { options = given; return { port: given.port }; };
  try {
    for (const name of names) put(name, env[name]);
    for (const [, url] of (env.BUN_OPTIONS ?? '').matchAll(/--preload=(data:\S+)/g)) await import(`${url}#${loads += 1}`);
    const loaded = process.env.BUN_OPTIONS;
    const plain = { port: 0 };
    bun.serve(plain);
    assert.equal(options, plain, 'a server without fetch, as node:http opens it, is handed on as it is');
    // Archon opens a server of its own for a GitHub App first, so the guard's part is taken out twice.
    bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('credentials') });
    assert.equal(options.hostname, '127.0.0.1', 'a server Archon keeps on this computer stays there');
    const server = bun.serve({ hostname: process.env.HOST || '0.0.0.0', port: 3099, idleTimeout: 255, fetch: (request) => { seen.push(request); return new Response('archon'); } });
    const send = (method, headers) => options.fetch(new Request('http://127.0.0.1:3099/api/conversations', { method, headers }), server);
    return {
      server, options, loaded, left: process.env.BUN_OPTIONS, send,
      ask: async (method, headers) => {
        const before = seen.length;
        const { status } = await send(method, headers);
        return { status, arrived: seen.length > before };
      },
    };
  } finally {
    bun.serve = realServe;
    names.forEach((name, i) => put(name, saved[i]));
  }
}

const OWN = '127.0.0.1:3099', LOCAL = 'localhost:3099', FOREIGN = 'http://127.0.0.1:8000';
const site = (value, mode, dest) => ({ 'sec-fetch-site': value, 'sec-fetch-mode': mode, 'sec-fetch-dest': dest });
const answered = { status: 200, arrived: true }, refused = { status: 403, arrived: false };
const PROXIED = { WEB_UI_ORIGIN: 'https://console.example.org' };
const OPEN = { HOST: '0.0.0.0' };
const NO_WEB = { WEB_UI_ORIGIN: 'app://console.example.org' };

for (const [name, expected, method, headers, env] of [
  ['a read by another website', refused, 'GET', { host: OWN, origin: 'https://example.com', ...site('cross-site', 'cors', 'empty') }],
  ['a read without an origin, as an image makes it', refused, 'GET', { host: OWN, ...site('cross-site', 'no-cors', 'image') }],
  ['a form of another website', refused, 'POST', { host: OWN, origin: 'https://example.com', 'content-type': 'application/x-www-form-urlencoded', ...site('cross-site', 'navigate', 'document') }],
  ['a form of a page that hides its origin', refused, 'POST', { host: OWN, origin: 'null' }],
  ['plain text from a page on another port', refused, 'POST', { host: OWN, origin: FOREIGN, 'content-type': 'text/plain', ...site('same-site', 'no-cors', 'empty') }],
  ['a POST without data that names only its origin', refused, 'POST', { host: LOCAL, origin: 'http://localhost:8000' }],
  ['a POST without data that names only its site', refused, 'POST', { host: OWN, ...site('same-site', 'no-cors', 'empty') }],
  ['the console in a frame of another website', refused, 'GET', { host: OWN, ...site('cross-site', 'navigate', 'iframe') }],
  ['a website that points its own name at this computer', refused, 'GET', { host: 'evil.example:3099', ...site('same-origin', 'cors', 'empty') }],
  ['a name that only begins like an address', refused, 'GET', { host: '127.0.0.1.evil.example:3099' }],
  ['the console page at 127.0.0.1', answered, 'POST', { host: OWN, origin: `http://${OWN}`, ...site('same-origin', 'cors', 'empty') }],
  ['the console page at localhost', answered, 'POST', { host: LOCAL, origin: `http://${LOCAL}`, ...site('same-origin', 'cors', 'empty') }],
  ['an address typed into the browser', answered, 'GET', { host: LOCAL, ...site('none', 'navigate', 'document') }],
  ['a link that opens the console in a tab', answered, 'GET', { host: OWN, ...site('same-site', 'navigate', 'document') }],
  ['a read by hb, whose Node names only a mode', answered, 'GET', { host: OWN, 'sec-fetch-mode': 'cors' }],
  ['a command line tool', answered, 'POST', { host: LOCAL, 'content-type': 'application/json' }],
  ['a tool that asks for the IPv6 address', answered, 'GET', { host: '[::1]:3099' }],
  ['a request without a host', answered, 'GET', {}],
  ['the page at the address the person set', answered, 'POST', { host: 'console.example.org', origin: PROXIED.WEB_UI_ORIGIN, ...site('same-origin', 'cors', 'empty') }, PROXIED],
  ['that page through a proxy that names this computer', answered, 'POST', { host: OWN, origin: PROXIED.WEB_UI_ORIGIN, ...site('same-origin', 'cors', 'empty') }, PROXIED],
  ['its own script behind an https proxy that names this computer', answered, 'GET', { host: OWN, origin: 'https://console.example.org', ...site('same-origin', 'cors', 'script') }],
  ['another website where the person set an address', refused, 'POST', { host: 'console.example.org', origin: 'https://example.com' }, PROXIED],
  ['another host name where the set address cannot be read', refused, 'GET', { host: 'evil.example' }, { WEB_UI_ORIGIN: 'console' }],
  ['the computer name where the console listens on the network', answered, 'POST', { host: 'desk.lan:3099', origin: 'http://desk.lan:3099' }, OPEN],
  ['another website where the console listens on the network', refused, 'POST', { host: 'desk.lan:3099', origin: 'https://example.com' }, OPEN],
  ['a hidden origin where the console listens on the network, also at a host named null', refused, 'POST', { host: 'null', origin: 'null' }, OPEN],
  // At these addresses the browser says nothing about where a request comes from.
  ...['0.0.0.0', '[::]', '[::ffff:7f00:1]', '192.168.1.5'].map((number) => [`a read at ${number}`, refused, 'GET', { host: `${number}:3099` }]),
  ['a read at a number address the person set', answered, 'GET', { host: '192.168.1.5:3099' }, { WEB_UI_ORIGIN: 'http://192.168.1.5:3099' }],
  ...['localhost', '::1'].flatMap((HOST) => [
    [`a foreign host name with HOST=${HOST}`, refused, 'GET', { host: 'evil.example:3099' }, { HOST }],
    [`localhost with HOST=${HOST}`, answered, 'GET', { host: LOCAL }, { HOST }],
    [`the IPv6 address with HOST=${HOST}`, answered, 'GET', { host: '[::1]:3099' }, { HOST }],
  ]),
  ...[['[::1]', '[::1]:3099'], ['LOCALHOST', LOCAL], ['127.1', OWN], ['127.1', '127.1:3099'], ['127.0.0.2', '127.0.0.2:3099']].flatMap(([HOST, host]) => [
    [`a website that points its own name at this computer with HOST=${HOST}, not ${host}`, refused, 'GET', { host: 'evil.example:3099', ...site('same-origin', 'cors', 'empty') }, { HOST }],
    [`${host} with HOST=${HOST}`, answered, 'GET', { host }, { HOST }],
  ]),
  ['a hidden origin where the set address has no scheme', refused, 'POST', { host: OWN, origin: 'null' }, { WEB_UI_ORIGIN: LOCAL }],
  ['its own page where the set address has no scheme', answered, 'POST', { host: LOCAL, origin: `http://${LOCAL}`, ...site('same-origin', 'cors', 'empty') }, { WEB_UI_ORIGIN: LOCAL }],
  ['the page behind a proxy at an address set without its scheme', answered, 'POST', { host: 'console.example.org', origin: PROXIED.WEB_UI_ORIGIN, ...site('same-origin', 'cors', 'empty') }, { WEB_UI_ORIGIN: 'console.example.org' }],
  ['the host of a set address that is no web address', refused, 'GET', { host: 'console.example.org' }, NO_WEB],
  ['a hidden origin where the set address is no web address', refused, 'POST', { host: OWN, origin: 'null' }, NO_WEB],
  ['its own page where the set address is no web address', answered, 'POST', { host: OWN, origin: `http://${OWN}`, ...site('same-origin', 'cors', 'empty') }, NO_WEB],
]) {
  test(`the console ${expected.arrived ? 'answers' : 'refuses'} ${name}`, async () => {
    // hb starts no console with an address that is no web address (DH-3135), but the project's .env can give the server one.
    const own = env?.WEB_UI_ORIGIN && !env.WEB_UI_ORIGIN.startsWith('http') ? { WEB_UI_ORIGIN: env.WEB_UI_ORIGIN } : undefined;
    const { ask } = await startServer({ ...consoleEnv(3099, own ? { ...env, WEB_UI_ORIGIN: undefined } : env), ...own });
    assert.deepEqual(await ask(method, headers), expected);
  });
}

const set = '--smol --preload=data:text/javascript;base64,Ly8gbWluZQ==';
for (const [name, port, own] of [['a given port', 3099], ['the default port', null], ['a BUN_OPTIONS the person set', 3099, set]]) {
  test(`the console has the guard with ${name}, and only the guard goes once it listens`, async () => {
    const env = consoleEnv(port, own && { BUN_OPTIONS: own });
    const { server, options, loaded, left, ask } = await startServer(env);
    assert.deepEqual(await ask('POST', { host: OWN, origin: FOREIGN }), refused);
    assert.equal(loaded, env.BUN_OPTIONS, 'archon serve must still hand the guard to the server it starts');
    assert.equal(left, own);
    assert.deepEqual([server.port, options.hostname, options.idleTimeout], [3099, '127.0.0.1', 255]);
  });
}

test('a refusal says how to open the console at another address', async () => {
  const { send } = await startServer(consoleEnv(3099));
  const text = await (await send('GET', { host: 'desk.lan:3099' })).text();
  assert.equal(text, 'This console answers only its own page. To open it at another address, set WEB_UI_ORIGIN to that address with its scheme, such as https://console.example.org or http://desk.example.org:8080. Then end this console, which hb ui may have left running, and open it again from hb ui; it may get another port.');
});

// Archon drops from its environment every name it finds in the project's .env.
for (const [name, HOST, expected] of [['127.0.0.1 hb gives', '127.0.0.1', '127.0.0.1'], ['127.0.0.1 when hb has no HOST', undefined, '127.0.0.1'], ['address the person gave hb', '0.0.0.0', '0.0.0.0']]) {
  test(`with a HOST line in the project's .env the console still listens on the ${name}`, async () => {
    const { options, ask } = await startServer({ ...consoleEnv(3099, { HOST }), HOST: undefined });
    assert.equal(options.hostname, expected);
    assert.deepEqual(await ask('GET', { host: 'desk.lan:3099' }), expected === '127.0.0.1' ? refused : answered);
  });
}

test("with a WEB_UI_ORIGIN line in the project's .env the console still answers at the address hb had", async () => {
  const own = { host: 'console.example.org', origin: PROXIED.WEB_UI_ORIGIN };
  const { ask } = await startServer({ ...consoleEnv(3099, PROXIED), WEB_UI_ORIGIN: undefined });
  assert.deepEqual(await ask('POST', own), answered);
  assert.deepEqual(await ask('POST', { ...own, origin: 'https://example.com' }), refused);
  const moved = await startServer({ ...consoleEnv(3099, PROXIED), WEB_UI_ORIGIN: 'https://other.example.org' });
  assert.deepEqual(await moved.ask('GET', { host: 'other.example.org' }), answered);
  assert.deepEqual(await moved.ask('GET', { host: 'console.example.org' }), refused, 'an address the environment holds counts alone');
});
