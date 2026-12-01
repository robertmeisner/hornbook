import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const guard = path.resolve(import.meta.dirname, '../components/hb-read-guard/hooks/guard.mjs');
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-read-guard-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const hook = (input, env = {}) => spawnSync(process.execPath, [guard], {
  input: JSON.stringify({ tool_input: input }),
  encoding: 'utf8',
  windowsHide: true,
  env: { ...process.env, READ_GUARD_MIN_LINES: '', ...env },
});
const file = (name, lines) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, 'x\n'.repeat(lines - 1) + 'x');
  return p;
};

test('read-guard passes unbounded reads of images, PDFs and notebooks', () => {
  for (const ext of ['png', 'jpg', 'gif', 'webp', 'pdf', 'ipynb', 'JPEG']) {
    const res = hook({ file_path: file(`media.${ext}`, 2500) });
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '', ext);
  }
});

test('read-guard limits unbounded text reads at 2000 lines', () => {
  assert.equal(hook({ file_path: file('under.txt', 1999) }).stdout, '');
  const denied = JSON.parse(hook({ file_path: file('over.txt', 2001) }).stdout).hookSpecificOutput;
  assert.equal(denied.permissionDecision, 'deny');
  assert.match(denied.permissionDecisionReason, /has 2001 lines \(limit 2000\)/);
  assert.match(hook({ file_path: file('shot.png.txt', 2001) }).stdout, /"deny"/);
});

test('READ_GUARD_MIN_LINES overrides the text limit', () => {
  const env = { READ_GUARD_MIN_LINES: '10' };
  assert.equal(hook({ file_path: file('ten.txt', 10) }, env).stdout, '');
  assert.match(hook({ file_path: file('eleven.txt', 11) }, env).stdout, /"deny".*limit 10\)/);
});
