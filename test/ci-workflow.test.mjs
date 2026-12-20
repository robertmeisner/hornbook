import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const yml = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8').replace(/^\s*#.*$/gm, '');
const smoke = fs.readFileSync(new URL('../scripts/ci-smoke.mjs', import.meta.url), 'utf8');
// A top-level key's block: everything up to the next key at column 0.
const block = (key) => yml.match(new RegExp(`^${key}:\\n((?: .*\\n|\\n)*)`, 'm'))?.[1] ?? assert.fail(`no ${key}: block`);

test('only manual dispatch can request hosted CI', () => {
  assert.deepEqual(block('on').match(/^ {2}\S.*$/gm), ['  workflow_dispatch:']);
});

test('missing or false macos skips the only job before runner allocation', () => {
  const jobs = block('jobs');
  assert.deepEqual(jobs.match(/^ {2}\S.*$/gm), ['  test:']);
  assert.match(jobs, /^ {4}if: inputs\.macos$/m);
  assert.match(block('on'), /^ {2}workflow_dispatch:\n {4}inputs:\n {6}macos:\n(?: {8}.*\n)*? {8}type: boolean\n(?: {8}.*\n)*? {8}default: false\n/m);
});

test('macos=true selects one advisory Mac with Node 24 and full history', () => {
  const jobs = block('jobs');
  assert.deepEqual(jobs.match(/^ {4}runs-on: .*$/gm), ['    runs-on: macos-latest']);
  assert.doesNotMatch(jobs, /strategy:|matrix:|sysctl/);
  assert.match(jobs, /fetch-depth: 0$/m);
  assert.match(jobs, /node-version: 24$/m);
  assert.match(jobs, /run: npm test$/m);
  assert.match(jobs, /run: node scripts\/ci-smoke\.mjs$/m);
  assert.deepEqual(jobs.match(/^ +continue-on-error: .*$/gm), ['    continue-on-error: true']);
});

test('smoke follows the suite even on failure unless cancelled', () => {
  const steps = block('jobs').split(/^ {6}- /m).slice(1);
  const suite = steps.findIndex((s) => /^ {8}run: npm test$/m.test(s));
  const smoke = steps.findIndex((s) => /^ {8}run: node scripts\/ci-smoke\.mjs$/m.test(s));
  assert.ok(suite >= 0 && smoke > suite);
  assert.match(steps[smoke], /^ {8}if: \$\{\{ !cancelled\(\) \}\}$/m);
  assert.doesNotMatch(steps[suite], /^\s*if:/m);
  assert.doesNotMatch(steps.join(''), /continue-on-error/);
});

// DH-1041: a moving tag would let an upstream change run on the paid runners, so each action names a commit object with
// the version in a comment (peel each tag with `git ls-remote <repo> 'refs/tags/vN^{}'`). DH-2428: v5 or later runs on Node 24.
test('both action steps name a 40-hex commit with a version of v5 or later in a comment', () => {
  const uses = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
    .split(/\r?\n/).filter((line) => line.trimStart().startsWith('- uses:'));
  assert.deepEqual(uses.map((line) => line.trim().split('@')[0]), ['- uses: actions/checkout', '- uses: actions/setup-node']);
  for (const line of uses) {
    const m = line.trim().match(/^- uses: actions\/[a-z-]+@[0-9a-f]{40} # v(\d+)\.\d+\.\d+$/);
    assert.ok(m && Number(m[1]) >= 5, `not a 40-hex pin with a v5 or later comment: ${line}`);
  }
});

test('the smoke script runs init, apply, doctor and run hornbook-selftest in order and names the failing step', () => {
  const lists = ["'init', '--local-remote'", "'apply'", "'doctor'", "'run', 'hornbook-selftest'"];
  const at = lists.map((l) => smoke.indexOf(`hb(${l}`));
  assert.ok(at.every((i) => i >= 0), `a list is missing: ${at}`);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.match(smoke, /ci-smoke: failed at step: \$\{failed\}[\s\S]*process\.exit\(1\)/);
});

// DH-1111: a fresh runner lacks the pinned tools and Archon providers, so the Mac prepares them before the suite.
test('the Mac runs the preparation script unconditionally, after setup-node and before npm test', () => {
  const steps = block('jobs').split(/^ {6}- /m).slice(1);
  const at = (pattern) => steps.findIndex((s) => pattern.test(s));
  const prepare = at(/^ {8}run: node scripts\/ci-prepare\.mjs$/m);
  assert.ok(prepare >= 0, 'no step runs node scripts/ci-prepare.mjs');
  assert.doesNotMatch(steps[prepare], /^\s*if:/m);
  assert.ok(at(/^uses: actions\/setup-node@/) < prepare, 'the preparation runs after setup-node');
  assert.ok(prepare < at(/^ {8}run: npm test$/m), 'the preparation runs before npm test');
});

test('the fresh-clone reproduction runs the same preparation unless --no-prepare is given, then npm test', () => {
  const fresh = fs.readFileSync(new URL('../scripts/ci-fresh-clone.mjs', import.meta.url), 'utf8');
  const prep = fresh.indexOf("'scripts/ci-prepare.mjs'");
  assert.ok(prep >= 0 && prep < fresh.indexOf("'npm', ['test'"), 'the preparation runs before npm test');
  assert.match(fresh, /const prepare = !args\.includes\('--no-prepare'\);/);
});
