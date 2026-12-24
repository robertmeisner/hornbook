// DH-2722: hb lands a task with `git merge-tree --write-tree`, which came with Git 2.38, so hb doctor warns about an older Git.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import * as doctorModule from '../src/doctor.mjs';

const EXTERNAL = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] };

// Windows cannot start the stand-in script as git.
test('hb doctor warns about a Git older than 2.38', { skip: process.platform === 'win32' }, () => {
  const bin = fs.mkdtempSync(path.join(TEST_TMP, 'old-git-'));
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'empty-project-'));
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', windowsHide: true }).trim();
  const saved = process.env.PATH;
  const about = (version) => {
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ "$1" = --version ]; then echo 'git version ${version}'; else exec '${real}' "$@"; fi\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${saved}`;
    try { return doctorModule.doctor(project, { external: EXTERNAL }).warnings.filter((w) => w.includes('2.38')); } finally { process.env.PATH = saved; }
  };
  const old = about('2.37.1 (Apple Git-137.1)');
  assert.equal(old.length, 1, old.join('\n'));
  for (const part of ['2.37.1', 'Git 2.38', 'hb deliver']) assert.ok(old[0].includes(part), old[0]);
  assert.doesNotMatch(old[0], /hb integrate/);
  assert.deepEqual(about('2.38.0'), []);
});

test('only a Git known to be older than 2.38 is too old', () => {
  const warns = (version) => doctorModule.gitTooOldWarnings?.(version).length;
  for (const version of ['1.9.1', '2.9.5', '2.36.6', '2.37.0']) assert.equal(warns(version), 1, version);
  for (const version of ['2.38.0', '2.39.5', '2.56.0', '3.0.0', null]) assert.equal(warns(version), 0, String(version));
});
