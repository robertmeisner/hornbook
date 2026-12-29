import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { ciJobs } from './ci-jobs.mjs';

const yml = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8').replace(/^\s*#.*$/gm, '');
const smoke = fs.readFileSync(new URL('../scripts/ci-smoke.mjs', import.meta.url), 'utf8');
// A top-level key's block: everything up to the next key at column 0.
const block = (key) => yml.match(new RegExp(`^${key}:\\n((?: .*\\n|\\n)*)`, 'm'))?.[1] ?? assert.fail(`no ${key}: block`);

test('only manual dispatch can request hosted CI', () => {
  assert.deepEqual(block('on').match(/^ {2}\S.*$/gm), ['  workflow_dispatch:']);
});

const jobs = block('jobs');
// The names GitHub shows for a list of jobs, and those of parts 1 to n of n on one system.
const names = (list) => list.map(({ os, part }) => `test (${os}, ${part})`).sort();
const parts = (os, n) => Array.from({ length: n }, (_, i) => `test (${os}-latest, ${i + 1}/${n})`);
// The suite step runs the part of its own job (DH-2754).
const SUITE = /^        run: npm test -- --part=\$\{\{ matrix\.part \}\}$/m;

test('absent or false options skip the only job before runner allocation', () => {
  assert.deepEqual(jobs.match(/^ {2}\S.*$/gm), ['  test:']);
  assert.match(jobs, /^    if: inputs\.macos \|\| inputs\.full$/m);
  assert.match(block('on'), /^  workflow_dispatch:\n    inputs:\n      macos:\n(?:        .*\n)*?        type: boolean\n        default: false\n/m);
});

test('macos=true alone selects only macOS, advisory, with full history', () => {
  assert.match(jobs, /fetch-depth: 0$/m);
  assert.match(jobs, /node-version: 24$/m);
  assert.deepEqual(names(ciJobs()?.mac ?? []), parts('macos', 5).sort());
  assert.match(jobs, /^    continue-on-error: \$\{\{ !inputs\.full \}\}$/m);
});

test('full=true shares the suite among twelve Windows, five macOS and three Linux jobs regardless of macos', () => {
  assert.match(block('on'), /^      full:\n(?:        .*\n)*?        type: boolean\n        default: false$/m);
  assert.deepEqual(jobs.match(/^    runs-on: .*$/gm), ['    runs-on: ${{ matrix.os }}']);
  const full = names(ciJobs()?.full ?? []);
  assert.deepEqual(full, [...parts('windows', 12), ...parts('macos', 5), ...parts('ubuntu', 3)].sort());
  // GitHub's free plan runs at most five macOS jobs and 20 jobs in all at once: more would only wait.
  assert.ok(full.filter((name) => name.includes('macos')).length <= 5 && full.length <= 20);
});

test('the lists of jobs are the whole matrix, and each job is named after its system and part and runs that part', () => {
  // No other key of the matrix adds or drops a job.
  assert.deepEqual(jobs.match(/^      matrix:\n((?:        .*\n)+)/m)?.[1].match(/^ {8}\S.*$/gm), ['        include: >-']);
  // The release check and the guide know the jobs by these names.
  assert.deepEqual(jobs.match(/^    name: .*$/gm), ['    name: test (${{ matrix.os }}, ${{ matrix.part }})']);
  assert.match(jobs.split(/^ {6}- /m).find((step) => step.startsWith('name: npm test\n')), SUITE);
});

test('full runs finish all legs and propagate every failure', () => {
  assert.match(jobs, /^    strategy:\n      fail-fast: false\n      matrix:$/m);
  assert.deepEqual(jobs.match(/^ +continue-on-error: .*$/gm), ['    continue-on-error: ${{ !inputs.full }}']);
});

test('only the Windows npm test step requests three workers', () => {
  const suite = jobs.split(/^ {6}- /m).find(step => SUITE.test(step));
  assert.equal(yml.match(/HB_HEAVY_WORKERS/g)?.length, 1);
  assert.match(suite, /^          HB_HEAVY_WORKERS: \$\{\{ matrix\.os == 'windows-latest' && '3' \|\| '' \}\}$/m);
});

test('on Windows alone the suite and smoke write their temporary files to the fast disk of runner.temp (DH-3090)', () => {
  const env = (name) => jobs.split(/^ {6}- /m).find((step) => step.startsWith(`name: ${name}\n`)).match(/^        env:\n((?: {10}.*\n)+)/m)?.[1].trim().split(/\n */);
  // An empty value counts as none on the other systems (test/isolation.test.mjs for the suite, Node's os.tmpdir() for smoke).
  const fast = "${{ matrix.os == 'windows-latest' && runner.temp || '' }}";
  assert.deepEqual(env('npm test').filter((line) => !line.startsWith('HB_HEAVY_WORKERS:')), [`HB_TEST_TMP: ${fast}`]);
  assert.deepEqual(env('smoke'), [`TEMP: ${fast}`, `TMP: ${fast}`]);
});

test('smoke follows the suite even on failure unless cancelled', () => {
  const steps = block('jobs').split(/^ {6}- /m).slice(1);
  assert.deepEqual(steps.join('').match(/^        run: (?:npm test.*|node scripts\/ci-smoke\.mjs)$/gm),
    ['        run: npm test -- --part=${{ matrix.part }}', '        run: node scripts/ci-smoke.mjs']);
  const suite = steps.findIndex((s) => SUITE.test(s));
  const smoke = steps.findIndex((s) => /^ {8}run: node scripts\/ci-smoke\.mjs$/m.test(s));
  assert.ok(suite >= 0 && smoke > suite);
  assert.match(steps[smoke], /^ {8}if: \$\{\{ !cancelled\(\) \}\}$/m);
  assert.doesNotMatch(steps[suite], /^\s*if:/m);
  assert.doesNotMatch(steps.join(''), /continue-on-error/);
});

// DH-1041: a moving tag would let an upstream change run on the paid runners, so each action names a commit object with
// the version in a comment (peel each tag with `git ls-remote <repo> 'refs/tags/vN^{}'`). DH-2428: v5 or later runs on Node 24.
test('all action steps name a 40-hex commit with a version of v5 or later in a comment', () => {
  const uses = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
    .split(/\r?\n/).filter((line) => line.trimStart().startsWith('- uses:'));
  assert.deepEqual(uses.map((line) => line.trim().split('@')[0]), ['- uses: actions/checkout', '- uses: actions/setup-node', '- uses: actions/setup-go']);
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

// DH-1111: a fresh runner lacks the pinned tools and Archon providers, so each runner prepares them before the suite.
test('each runner runs the preparation script unconditionally, after setup-node and before npm test', () => {
  const steps = block('jobs').split(/^ {6}- /m).slice(1);
  const at = (pattern) => steps.findIndex((s) => pattern.test(s));
  const prepare = at(/^ {8}run: node scripts\/ci-prepare\.mjs$/m);
  assert.ok(prepare >= 0, 'no step runs node scripts/ci-prepare.mjs');
  assert.doesNotMatch(steps[prepare], /^\s*if:/m);
  assert.ok(at(/^uses: actions\/setup-node@/) < prepare, 'the preparation runs after setup-node');
  const probe = at(/^ {8}run: node scripts\/ci-fixture-check\.mjs$/m);
  assert.equal(probe, prepare + 1, 'the fixture probe must follow preparation');
  assert.doesNotMatch(steps[probe], /^\s*if:/m);
  assert.equal(at(SUITE), probe + 1);
});

test('every runner sets up Go after Node, then only Linux prepares the browser sandbox before preparation', () => {
  const steps = jobs.split(/^ {6}- /m).slice(1);
  assert.equal(steps.length, 8);
  assert.match(steps[0], /^uses: actions\/checkout@.*\n        with:\n          fetch-depth: 0\n$/);
  assert.match(steps[1], /^uses: actions\/setup-node@.*\n        with:\n          node-version: 24\n$/);
  assert.equal(steps[2], `uses: actions/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5 # v7.1.0
        with:
          go-version: '1.27.5'
          cache: false
`);
  assert.match(steps[3], /^name: .*\n        if: runner\.os == 'Linux'\n        run: sudo sysctl -w kernel\.apparmor_restrict_unprivileged_userns=0\n$/);
  assert.match(steps[4], /^        run: node scripts\/ci-prepare\.mjs$/m);
});

test('the fresh-clone reproduction runs the same preparation unless --no-prepare is given, then npm test', () => {
  const fresh = fs.readFileSync(new URL('../scripts/ci-fresh-clone.mjs', import.meta.url), 'utf8');
  const prep = fresh.indexOf("'scripts/ci-prepare.mjs'");
  assert.ok(prep >= 0 && prep < fresh.indexOf("'npm', ['test'"), 'the preparation runs before npm test');
  assert.match(fresh, /const prepare = !args\.includes\('--no-prepare'\);/);
});
