import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const yml = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8').replace(/^\s*#.*$/gm, '');
const smoke = fs.readFileSync(new URL('../scripts/ci-smoke.mjs', import.meta.url), 'utf8');
// A top-level key's block: everything up to the next key at column 0.
const block = (key) => yml.match(new RegExp(`^${key}:\\n((?: .*\\n|\\n)*)`, 'm'))?.[1] ?? assert.fail(`no ${key}: block`);

test('runs only by hand or on v* tags, never on branch pushes or pull requests', () => {
  const on = block('on');
  assert.deepEqual([...on.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]), ['workflow_dispatch', 'push']);
  assert.match(on, /^ {2}push:\n {4}tags: \['v\*'\]\n?$/m);
  assert.doesNotMatch(on, /branches|pull_request/);
});

test('runs on Linux and Windows every time and on macOS only when a run started by hand sets the boolean input macos (default false) (DH-2440)', () => {
  const on = block('on');
  assert.match(on, /^ {2}workflow_dispatch:\n {4}inputs:\n {6}macos:\n(?: {8}.*\n)*? {8}type: boolean\n(?: {8}.*\n)*? {8}default: false\n/m);
  const os = block('jobs').match(/^ {8}os: \$\{\{ fromJSON\(inputs\.macos && '(\[.*?\])' \|\| '(\[.*?\])'\) \}\}$/m) ?? assert.fail('the matrix os list is not chosen by inputs.macos');
  assert.deepEqual(JSON.parse(os[1]), ['ubuntu-latest', 'windows-latest', 'macos-latest']);
  assert.deepEqual(JSON.parse(os[2]), ['ubuntu-latest', 'windows-latest']);
});

test('runs on the selected runners with Node 24, npm test and the smoke script; only off Linux may continue on error', () => {
  const jobs = block('jobs');
  assert.match(jobs, /runs-on: \$\{\{ matrix\.os \}\}/);
  assert.match(jobs, /node-version: 24$/m);
  assert.match(jobs, /run: npm test$/m);
  assert.match(jobs, /run: node scripts\/ci-smoke\.mjs$/m);
  assert.deepEqual([...jobs.matchAll(/continue-on-error: (.*)$/gm)].map((m) => m[1]), ["${{ matrix.os != 'ubuntu-latest' }}"]);
});

// DH-846: a failed suite must not hide the smoke result on the non-gating runners, and a cancel must still stop the run.
test('the smoke step runs after a failed suite but not after a cancel, and Linux still gates through the unconditional npm test step', () => {
  const [job, ...steps] = block('jobs').split(/^ {6}- /m);
  const stepRunning = (run) => steps.find((s) => s.includes(`run: ${run}`)) ?? assert.fail(`no step runs ${run}`);
  assert.match(stepRunning('node scripts/ci-smoke.mjs'), /^ {8}if: \$\{\{ !cancelled\(\) \}\}$/m);
  assert.doesNotMatch(stepRunning('npm test'), /^\s*if:/m);
  assert.match(job, /^ {4}continue-on-error: \$\{\{ matrix\.os != 'ubuntu-latest' \}\}$/m);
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

// DH-1111: a fresh runner lacks the pinned tools and Archon providers, so every leg prepares them before the suite.
test('every leg runs the preparation script unconditionally, after setup-node and before npm test', () => {
  const steps = block('jobs').split(/^ {6}- /m).slice(1);
  const at = (pattern) => steps.findIndex((s) => pattern.test(s));
  const prepare = at(/^ {8}run: node scripts\/ci-prepare\.mjs$/m);
  assert.ok(prepare >= 0, 'no step runs node scripts/ci-prepare.mjs');
  assert.doesNotMatch(steps[prepare], /^\s*if:/m);
  assert.ok(at(/^uses: actions\/setup-node@/) < prepare, 'the preparation runs after setup-node');
  assert.ok(prepare < at(/^ {8}run: npm test$/m), 'the preparation runs before npm test');
});

// DH-2428: Ubuntu 24.04 runners restrict unprivileged user namespaces, which the drawn-page browser's sandbox needs.
test('the Linux leg alone allows unprivileged user namespaces, before the preparation and npm test', () => {
  const steps = block('jobs').split(/^ {6}- /m).slice(1);
  const at = (pattern) => steps.findIndex((s) => pattern.test(s));
  const sysctl = at(/sysctl -w kernel\.apparmor_restrict_unprivileged_userns=0$/m);
  assert.ok(sysctl >= 0, 'no step sets kernel.apparmor_restrict_unprivileged_userns=0');
  assert.match(steps[sysctl], /^ {8}if: runner\.os == 'Linux'$/m);
  assert.equal(steps.filter((s) => /sysctl/.test(s)).length, 1);
  assert.ok(sysctl < at(/^ {8}run: node scripts\/ci-prepare\.mjs$/m), 'the setting comes before the preparation');
  assert.ok(sysctl < at(/^ {8}run: npm test$/m), 'the setting comes before npm test');
});

test('the fresh-clone reproduction runs the same preparation unless --no-prepare is given, then npm test', () => {
  const fresh = fs.readFileSync(new URL('../scripts/ci-fresh-clone.mjs', import.meta.url), 'utf8');
  const prep = fresh.indexOf("'scripts/ci-prepare.mjs'");
  assert.ok(prep >= 0 && prep < fresh.indexOf("'npm', ['test'"), 'the preparation runs before npm test');
  assert.match(fresh, /const prepare = !args\.includes\('--no-prepare'\);/);
});
