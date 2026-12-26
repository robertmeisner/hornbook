// DH-1244: the checks gate measures the disk each test file writes (Linux `write_bytes`), names a file over
// `testBudget.fileWriteMB`, reports "unmeasured" where it cannot count, and `hb doctor` says whether this machine measures.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { applyProject } from '../src/apply.mjs';
import { buildRelease } from '../src/build.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import writes from '../components/workflows/.shared/test-writes.cjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

// Raw V8 files would count toward the fixture write budget.
delete process.env.NODE_V8_COVERAGE;

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
const LINUX = process.platform === 'linux';

// write_bytes only moves when pages reach the block layer, so a temp root on tmpfs measures nothing.
function advances() {
  if (!LINUX) return false;
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-writes-probe-'));
  try {
    const before = writes.writeBytes();
    const fd = fs.openSync(path.join(dir, 'probe.bin'), 'w');
    fs.writeSync(fd, Buffer.alloc(1_000_000, 1));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    return writes.writeBytes() - before >= 1_000_000;
  } finally { removeFolder(dir); }
}
const skip = LINUX ? (advances() ? false : 'the temp root does not advance write_bytes after an fsynced 1 MB write') : 'no per-process write counter on this platform';

const WRITE = "import fs from 'node:fs';\nexport function write(file, n) {\n  const fd = fs.openSync(file, 'w');\n  fs.writeSync(fd, Buffer.alloc(n, 1));\n  fs.fsyncSync(fd);\n  fs.closeSync(fd);\n}\n";
const FIXTURES = {
  'write.mjs': WRITE,
  'spawned.mjs': "import { write } from './write.mjs';\nwrite('.archon/b.bin', 500000);\n",
  'forked.mjs': "import { write } from './write.mjs';\nwrite('.archon/c.bin', 500000);\n",
  'fixture-writes.mjs': "import { fork, spawnSync } from 'node:child_process';\nimport test from 'node:test';\nimport { write } from './write.mjs';\ntest('writes 2 MB, spawns 0.5 MB and forks 0.5 MB', async () => {\n  write('.archon/a.bin', 2000000);\n  spawnSync(process.execPath, ['spawned.mjs'], { stdio: 'inherit', windowsHide: true });\n  await new Promise((resolve) => fork('forked.mjs', [], { windowsHide: true }).on('exit', resolve));\n});\n",
  'plain.mjs': "import { write } from './write.mjs';\nwrite('.archon/plain.bin', 1000000);\n",
  'fixture-ok.mjs': "import fs from 'node:fs';\nimport test from 'node:test';\ntest('records its process', () => {\n  fs.writeFileSync('.archon/seen.json', JSON.stringify({ options: process.env.NODE_OPTIONS ?? null }));\n});\n",
};

// One committed repo, copied per case; the fixtures live only here, never under test/.
let template;
function repo(budget, check) {
  if (!template) {
    template = fs.mkdtempSync(path.join(TEST_TMP, 'hb-writes-'));
    const git = (...a) => assert.equal(spawnSync('git', a, { cwd: template, encoding: 'utf8', windowsHide: true }).status, 0, a.join(' '));
    git('init', '-q');
    fs.appendFileSync(path.join(template, '.git/info/exclude'), '\n.archon/\n');
    for (const [name, text] of Object.entries(FIXTURES)) fs.writeFileSync(path.join(template, name), text);
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'fixtures');
    fs.mkdirSync(path.join(template, SHARED), { recursive: true });
    fs.writeFileSync(path.join(template, SHARED, 'identity.json'), JSON.stringify({ release: 'r1' }));
  }
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-writes-case-'));
  fs.cpSync(template, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SHARED, 'checks.json'), JSON.stringify({ test: check }));
  if (budget) fs.writeFileSync(path.join(dir, SHARED, 'test-budget.json'), JSON.stringify(budget));
  const out = path.join(dir, '.archon/out');
  fs.mkdirSync(out);
  // The outer test file's runner context and marker must not reach the fixture's gate.
  const gate = (...flags) => {
    const env = { ...process.env };
    for (const k of ['NODE_TEST_CONTEXT', 'HB_TEST_FILE', 'NODE_OPTIONS']) delete env[k];
    const res = spawnSync(process.execPath, [GATE, 'checks', out, 'manual', ...flags], { cwd: dir, encoding: 'utf8', env, windowsHide: true });
    return { ...res, dir, entry: JSON.parse(fs.readFileSync(path.join(out, 'checks.json'), 'utf8'))[0], out };
  };
  return { gate };
}

const WRITE_FIELDS = ['writeBytes', 'fileWriteBytes', 'slowWriteFiles', 'writesUnmeasured'];

test('writeReport and the gate line: a platform without a counter is unmeasured, never zero', () => {
  assert.deepEqual(writes.writeReport('win32', 512, null, [], process.cwd()), { writesUnmeasured: 'no per-process write counter on win32' });
  assert.deepEqual(writes.writeReport('linux', null, 5, ['{"file":"x","bytes":1}'], process.cwd()), {}, 'a budget that is off gives no field');
  const base = path.join(TEST_TMP, 'base');
  const lines = [{ file: path.join(base, 'a', 'x.test.mjs'), bytes: 3_000_000 }, { file: path.join(base, 'y.test.mjs'), bytes: 100 }, { file: path.join(base, 'z.test.mjs'), bytes: 9_000_000 }].map((l) => JSON.stringify(l));
  assert.deepEqual(writes.writeReport('linux', 1, 12_000_100, [...lines, 'torn {'], base), {
    writeBytes: 12_000_100,
    fileWriteBytes: { 'a/x.test.mjs': 3_000_000, 'y.test.mjs': 100, 'z.test.mjs': 9_000_000 },
    slowWriteFiles: [{ file: 'z.test.mjs', bytes: 9_000_000 }, { file: 'a/x.test.mjs', bytes: 3_000_000 }],
  });
  assert.deepEqual(writes.writeReport('linux', 1, 7, [], base), { writeBytes: 7, slowWriteFiles: [], writesUnmeasured: 'no test file process reported' });

  // The gate prints a recorded reason on a reused result, whatever this platform is.
  const r = repo({ suiteSeconds: 1000 }, 'node fixture-ok.mjs');
  const first = r.gate();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const file = path.join(first.out, 'checks.json');
  const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify(entries.map((e) => ({ ...e, writesUnmeasured: 'no per-process write counter on win32' }))));
  const again = r.gate('--reuse');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /^test writes unmeasured \(no per-process write counter on win32\)$/m);
});

test('checks: a test file is measured with the processes it spawned and forked, and the reused result keeps the figures', { skip }, () => {
  const r = repo({ fileWriteMB: 0.5 }, 'node --test fixture-writes.mjs');
  const res = r.gate();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const e = res.entry;
  assert.match(res.stdout, /^heavy test file fixture-writes\.mjs: \d+\.\d MB, budget 0\.5 MB$/m);
  assert.deepEqual(Object.keys(e.fileWriteBytes), ['fixture-writes.mjs']);
  const bytes = e.fileWriteBytes['fixture-writes.mjs'];
  assert.ok(bytes >= 3_000_000 && bytes <= 3_500_000, `file bytes ${bytes}`);
  assert.deepEqual(e.slowWriteFiles, [{ file: 'fixture-writes.mjs', bytes }]);
  assert.ok(e.writeBytes >= 3_000_000 && e.writeBytes <= 3_500_000, `whole bytes ${e.writeBytes}`);
  assert.equal(e.writesUnmeasured, undefined);
  assert.deepEqual(e.testBudget, { suiteSeconds: null, fileSeconds: null, fileWriteMB: 0.5 });

  const again = r.gate('--reuse');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /^reused test /m);
  assert.match(again.stdout, /^heavy test file fixture-writes\.mjs: \d+\.\d MB, budget 0\.5 MB$/m);
  const k = again.entry;
  assert.equal(k.reused, true);
  assert.deepEqual([k.writeBytes, k.fileWriteBytes, k.slowWriteFiles, k.testBudget.fileWriteMB], [e.writeBytes, e.fileWriteBytes, e.slowWriteFiles, 0.5]);
});

test('checks: a Node script that is no test file counts in the whole figure and leaves the files unmeasured', { skip }, () => {
  const res = repo({ fileWriteMB: 0.5 }, 'node plain.mjs').gate();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const e = res.entry;
  assert.ok(e.writeBytes >= 1_000_000, `whole bytes ${e.writeBytes}`);
  assert.equal('fileWriteBytes' in e, false);
  assert.deepEqual([e.slowWriteFiles, e.writesUnmeasured], [[], 'no test file process reported']);
  assert.equal('testBudget' in e, false, 'the budget is recorded only with a slow write file');
  assert.match(res.stdout, /^test writes unmeasured \(no test file process reported\)$/m);
  assert.doesNotMatch(res.stdout, /heavy test file/);
});

test('checks: with the write budget null the entry holds no write field and NODE_OPTIONS stays the inherited value', () => {
  const r = repo({ fileWriteMB: null }, 'node fixture-ok.mjs');
  const res = r.gate();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  for (const f of WRITE_FIELDS) assert.equal(f in res.entry, false, f);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(res.dir, '.archon/seen.json'), 'utf8')), { options: null });
  assert.doesNotMatch(res.stdout, /heavy test file|test writes unmeasured/);
});

// A built and applied release, so doctor reads its shared test-budget.json.
async function released(testBudget) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-writes-doctor-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  git('remote', 'add', 'origin', path.join(dir, 'remote.git'));
  fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({
    name: 'graded', version: '1.0.0', agents: ['claude'], checks: { test: 'true' }, testBudget,
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['x'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(ROOT, 'test/fixtures/models/workflows') } },
    },
  }));
  git('add', 'hornbook.json');
  git('commit', '-q', '-m', 'initial');
  await buildRelease(dir, { outDir: path.join(dir, 'out') });
  await applyProject(dir, { installTools: async () => ({}), doctor: () => ({ manual: [] }) });
  return dir;
}
const doctorLines = (report) => {
  const lines = [];
  const say = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { printDoctor(report); } finally { console.log = say; }
  return lines.filter((l) => l.startsWith('check writes'));
};

test('hb doctor: names the write budget and whether this machine measures it; a null budget says nothing', async () => {
  const dir = await released({ fileWriteMB: 512 });
  const report = doctor(dir);
  assert.deepEqual(report.checkWrites, { budget: 512, measured: LINUX, platform: process.platform });
  assert.deepEqual(doctorLines(report), [`check writes: budget 512 MB per test file; ${LINUX ? 'measured' : 'unmeasured'} on ${process.platform}`]);

  const off = await released({ fileWriteMB: null });
  const quiet = doctor(off);
  assert.equal('checkWrites' in quiet, false);
  assert.deepEqual(doctorLines(quiet), []);
});
