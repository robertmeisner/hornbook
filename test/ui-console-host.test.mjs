// DH-1672: Archon servers hb starts listen on 127.0.0.1 unless the environment sets HOST.
// DH-3106: the console answers only its own page, unless the environment names another address.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { archonEnv, consoleChild } from '../src/archon.mjs';
import { statePath } from '../src/names.mjs';
import { toolPath } from '../src/tools.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const PLATFORM = `${process.platform}-${process.arch}`;
const archonTool = { version: '0.13.2', bin: { [PLATFORM]: 'archon' } };

function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'dh1672-'));
  const id = 'fixture-1.0.0';
  writeJson(path.join(statePath(dir, 'releases', id), 'release.json'), { id, tools: { archon: archonTool } });
  writeJson(statePath(dir, 'active.json'), { release: id, content: `${id}-content`, history: [] });
  writeFile(toolPath('archon', archonTool), 'fake archon');
  return dir;
}

// The console's environment as consoleChild hands it to the spawn seam.
function consoleEnv(dir, port = 3099, options = {}) {
  let seen;
  const child = new EventEmitter();
  child.pid = 4242;
  consoleChild(dir, port, { ...options, spawnImpl: (_bin, _args, opts) => { seen = opts.env; return child; } });
  return seen;
}

function withVar(name, value, fn) {
  const saved = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return fn(); } finally { if (saved === undefined) delete process.env[name]; else process.env[name] = saved; }
}

test('with no HOST set, archonEnv and the console bind 127.0.0.1', () => {
  const dir = project();
  try {
    withVar('HOST', undefined, () => {
      assert.equal(archonEnv().HOST, '127.0.0.1');
      assert.equal(consoleEnv(dir).HOST, '127.0.0.1');
    });
  } finally { removeFolder(dir); }
});

test('a HOST the environment sets is kept by archonEnv and the console', () => {
  const dir = project();
  try {
    withVar('HOST', '0.0.0.0', () => {
      assert.equal(archonEnv().HOST, '0.0.0.0');
      assert.equal(consoleEnv(dir).HOST, '0.0.0.0');
    });
  } finally { removeFolder(dir); }
});

for (const [name, set, port, expected] of [
  ['its own address with the port it was given', undefined, 3099, 'http://127.0.0.1:3099'],
  ['its own address with the default port', undefined, null, 'http://127.0.0.1:3090'],
  ['an address the person set', 'https://console.example.org', 3099, 'https://console.example.org'],
  ['an address the person set with white space around it', ' https://console.example.org\n', 3099, 'https://console.example.org'],
  ['its own address in place of *', '*', 3099, 'http://127.0.0.1:3099'],
  ['its own address in place of an empty value, which Archon reads as *', '', 3099, 'http://127.0.0.1:3099'],
]) {
  test(`the console answers only ${name}`, () => {
    const dir = project();
    try {
      withVar('WEB_UI_ORIGIN', set, () => {
        assert.equal(consoleEnv(dir, port).WEB_UI_ORIGIN, expected);
        // hb ui hands consoleChild an environment of its own, with the Archon home the console opens.
        const env = { ...archonEnv(), ARCHON_HOME: path.join(TEST_TMP, 'own-home') };
        const seen = consoleEnv(dir, port, { env });
        assert.deepEqual([seen.WEB_UI_ORIGIN, seen.ARCHON_HOME], [expected, env.ARCHON_HOME]);
      });
    } finally { removeFolder(dir); }
  });
}

// DH-3135: an address without its scheme opens a console nobody can use, so hb says the right form and starts nothing.
for (const [given, address] of [['console.example.org', 'console.example.org'], ['app://console.example.org', 'console.example.org'], ['localhost:3099', 'localhost:3099'], [' desk.example.org:8080 ', 'desk.example.org:8080'], ['[::1]:3099', '[::1]:3099'],
  // What is left of these is no host, so no address is put together from it.
  ...['https:/console.example.org', '"https://console.example.org"', 'console.example.org/ui', 'console.example.org:port', 'desk.example.org:99999'].map((given) => [given, null])]) {
  test(`the console is not started with the address "${given}"`, () => {
    const dir = project();
    try {
      let started = false;
      const start = (env) => consoleChild(dir, 3099, { env, spawnImpl: () => { started = true; return new EventEmitter(); } });
      const said = (error) => error.message.includes(`"${given.trim()}"`) && error.message.endsWith(address
        ? `set it to the address with its scheme: https://${address}, or http://${address} when it is opened without encryption`
        : 'set it to the whole address with its scheme, such as https://console.example.org, or http://desk.example.org:8080 when it is opened without encryption');
      withVar('WEB_UI_ORIGIN', given, () => {
        assert.throws(() => start(), said);
        assert.throws(() => start({ ...archonEnv(), ARCHON_HOME: path.join(TEST_TMP, 'own-home') }), said);
      });
      assert.equal(started, false);
    } finally { removeFolder(dir); }
  });
}
