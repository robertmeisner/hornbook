// DH-166: the limit each check has. checkLimitSeconds is the rule src/manifest.mjs exports; the gate applies the same rule
// when check-limit.json is absent and prints the limit it uses, so both are checked here. No limit is waited for.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { checkLimitSeconds, loadManifest } from '../src/manifest.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/harness/.shared';

test('checkLimitSeconds: 60 minutes, or 15 times suiteSeconds when that is larger, and an explicit value wins', () => {
  assert.equal(checkLimitSeconds({ testBudget: { suiteSeconds: 240 } }), 3600);
  assert.equal(checkLimitSeconds({ testBudget: { suiteSeconds: 600 } }), 9000);
  assert.equal(checkLimitSeconds({ testBudget: { suiteSeconds: null } }), 3600);
  assert.equal(checkLimitSeconds({ testBudget: { fileSeconds: 60 } }), 3600);
  assert.equal(checkLimitSeconds({ checkLimitSeconds: 120, testBudget: { suiteSeconds: 600 } }), 120);
});

function project(extra) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-check-limit-'));
  fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'p', version: '1.0.0', extends: 'hb:default', ...extra }));
  return dir;
}

test('loadManifest: refuses a checkLimitSeconds that is not a positive number, and names it', () => {
  for (const v of [0, -1, '60', null]) {
    assert.throws(() => loadManifest(project({ checkLimitSeconds: v })), { message: 'harness.json: checkLimitSeconds must be a positive number of seconds' }, JSON.stringify(v));
  }
});

test('loadManifest: a checkLimitSeconds that is a positive number is the limit; without it the default rule applies', () => {
  assert.equal(checkLimitSeconds(loadManifest(project({ checkLimitSeconds: 120 }))), 120);
  assert.equal(checkLimitSeconds(loadManifest(project({}))), 3600);
});

// The gate prints the limit it applies. Without check-limit.json it applies the same rule to suiteSeconds. A limit longer
// than setTimeout's maximum is re-armed to its deadline: a single timer that long would fire at once, and the check
// would be ended; here a passing check runs to its end.
test('gate: prints the rule when check-limit.json is absent, and a limit above the timer maximum does not end a passing check', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-gate-limit-'));
  const repo = path.join(dir, 'repo');
  const out = path.join(dir, 'out');
  fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
  fs.mkdirSync(out);
  const write = (name, data) => fs.writeFileSync(path.join(repo, SHARED, name), JSON.stringify(data));
  write('checks.json', { ok: `"${process.execPath}" -e 0` });
  const gate = () => spawnSync(process.execPath, [GATE, 'checks', out], { cwd: repo, encoding: 'utf8', windowsHide: true });

  write('test-budget.json', { suiteSeconds: 240 });
  let res = gate();
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^check limit 3600 s$/m);

  write('test-budget.json', { suiteSeconds: 600 });
  res = gate();
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^check limit 9000 s$/m);

  write('check-limit.json', { seconds: 2147484 });
  res = gate();
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^check limit 2147484 s$/m);
  assert.doesNotMatch(res.stderr, /TimeoutOverflowWarning/);
});
