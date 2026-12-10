// DH-1672: Archon servers hb starts listen on 127.0.0.1 unless the environment sets HOST.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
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

// The console's HOST as consoleChild hands it to the spawn seam.
function consoleHost(dir) {
  let seen;
  const child = new EventEmitter();
  child.pid = 4242;
  consoleChild(dir, 3099, { spawnImpl: (_bin, _args, opts) => { seen = opts.env; return child; } });
  return seen.HOST;
}

function withHost(value, fn) {
  const saved = process.env.HOST;
  if (value === undefined) delete process.env.HOST; else process.env.HOST = value;
  try { return fn(); } finally { if (saved === undefined) delete process.env.HOST; else process.env.HOST = saved; }
}

test('with no HOST set, archonEnv and the console bind 127.0.0.1', () => {
  const dir = project();
  try {
    withHost(undefined, () => {
      assert.equal(archonEnv().HOST, '127.0.0.1');
      assert.equal(consoleHost(dir), '127.0.0.1');
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a HOST the environment sets is kept by archonEnv and the console', () => {
  const dir = project();
  try {
    withHost('0.0.0.0', () => {
      assert.equal(archonEnv().HOST, '0.0.0.0');
      assert.equal(consoleHost(dir), '0.0.0.0');
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
