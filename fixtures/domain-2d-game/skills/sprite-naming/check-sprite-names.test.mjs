// The domain's own test of its check script; hb validate --domain runs it with node --test from the domain folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const SCRIPT = path.join(import.meta.dirname, 'check-sprite-names.mjs');

// Runs the check from a new project root holding the given sprite files, then removes it.
function check(names) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sprite-check-'));
  try {
    if (names) {
      fs.mkdirSync(path.join(root, 'assets/sprites'), { recursive: true });
      for (const name of names) fs.writeFileSync(path.join(root, 'assets/sprites', name), '');
    }
    return spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: 'utf8' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('kebab-case names and a missing folder pass', () => {
  assert.equal(check(['hero-idle-01.png', 'tree.webp']).status, 0);
  assert.equal(check(null).status, 0);
});

test('a name that breaks the rule fails and is listed', () => {
  const r = check(['hero-idle-01.png', 'Hero_Run.png']);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, `not kebab-case: ${path.join('assets/sprites', 'Hero_Run.png')}\n`);
});
