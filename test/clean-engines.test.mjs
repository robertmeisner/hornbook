// DH-2321: hb clean names each Archon engine home and program no listed project pins, with its size and run count, says
// why one is still in use, and removes none of them.
import { test } from 'node:test';
import { esc } from './clean-paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { setEnv } from './archon-homes-fixture.mjs';
import { cleanPlan, cleanRemove, formatClean } from '../src/clean.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const ACTIVE = '0.19.0';
const OTHER = '0.18.0';
const OLD = '0.17.2';
const BARE = '0.17.1';
const LONE = '0.13.2';
const LEGACY = '0.14.0';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// `workflow runs` prints the runs.json of the ARCHON_HOME it runs under, and fails when that home holds `runs-fail`.
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const home = process.env.ARCHON_HOME;
  const [cmd, sub] = [path.basename(process.argv[1] ?? ''), process.argv[2]];
  if (cmd === 'workflow' && sub === 'runs') {
    if (fs.existsSync(path.join(home, 'runs-fail'))) { process.stderr.write('listing failed\\n'); process.exit(1); }
    const f = path.join(home, 'runs.json');
    process.stdout.write(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '{"runs":[],"total":0}');
  } else process.stdout.write('{"runs":[]}');
  process.exit(0);
}\n`);

const pin = (dir, version) => {
  fs.mkdirSync(path.join(dir, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(dir, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version, bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
};

let n = 0;
// This project pins ACTIVE; hb's projects.json lists two more projects pinning ACTIVE and OTHER. Engine homes exist for
// `homes` (null is the legacy base, always there) and programs for `programs`; each home holds a 5000-byte file.
function fixture(t, { homes = [ACTIVE, OTHER, OLD], programs = [ACTIVE, OTHER, OLD] } = {}) {
  n += 1;
  const base = path.join(TEST_TMP, `base [1]+-${n}`);
  const hbHome = path.join(TEST_TMP, `hb home [1]+-${n}`);
  const home = (v) => (v === LEGACY ? base : path.join(base, 'hornbook-engines', v));
  const tools = path.join(hbHome, '.dev-harness/tools/archon');
  for (const v of homes) {
    fs.mkdirSync(home(v), { recursive: true });
    fs.writeFileSync(path.join(home(v), 'data.db'), 'x'.repeat(5000));
  }
  for (const v of programs) placeStandIn(path.join(tools, v, EXE));
  setEnv(t, 'ARCHON_HOME', base);
  setEnv(t, 'HB_HOME', hbHome);
  setEnv(t, 'NODE_OPTIONS', `--require="${SHIM.replaceAll('\\', '/')}"`);
  delete process.env.HB_READONLY;
  const { project } = makeProject();
  pin(project, ACTIVE);
  const others = [ACTIVE, OTHER].map((v, i) => {
    const dir = path.join(TEST_TMP, `other [1]+-${n}-${i}`);
    pin(dir, v);
    return dir;
  });
  fs.writeFileSync(path.join(hbHome, '.dev-harness/projects.json'), JSON.stringify({ projects: others.map((p) => ({ path: p })) }));
  const journal = [];
  const listed = new Map();
  return {
    project, home, others, tools,
    // A run of this project in engine v's home: its runs.jsonl line (a verdict, or a launch line when verdict is null)
    // and its Archon row.
    run(k, v, { verdict = 'passed', status = 'completed' } = {}) {
      journal.push(verdict ? { run: id(k), verdict, at: '2026-12-11T10:00:00Z' } : { run: id(k), workflow: 'hornbook-task', launched: '2026-12-11T10:00:00Z' });
      fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), journal.map((l) => JSON.stringify(l) + '\n').join(''));
      const rows = [...(listed.get(v) ?? []), { id: id(k), workflow_name: 'hornbook-task', status }];
      listed.set(v, rows);
      fs.writeFileSync(path.join(home(v), 'runs.json'), JSON.stringify({ runs: rows, total: rows.length }));
    },
  };
}
const present = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const homeOf = (r, f, v) => r.engines.homes.find((h) => h.home === f.home(v));
const programOf = (r, f, v) => r.engines.programs.find((p) => p.path === path.join(f.tools, v));

test('AC1: an engine home no project pins is named with its size, run count and program, and --yes removes nothing', (t) => {
  const f = fixture(t);
  f.run(1, OLD);
  f.run(2, OLD);
  const plan = cleanPlan(f.project);
  assert.deepEqual(plan.engines.unreadable, []);
  assert.deepEqual(plan.engines.homes.map((h) => h.version), [OLD], 'the pinned homes are not reported');
  const old = homeOf(plan, f, OLD);
  assert.equal(old.use, null);
  assert.equal(old.runs, 2);
  assert.ok(old.bytes >= 5000, String(old.bytes));
  assert.equal(old.program.path, path.join(f.tools, OLD));
  assert.ok(old.program.bytes > 0);
  assert.deepEqual(plan.engines.programs, [], 'a program whose home exists is never reported alone');
  const text = formatClean(plan);
  assert.match(text, new RegExp(`^engine home ${esc(f.home(OLD))} \\(Archon ${esc(OLD)}\\): no project uses it; [\\d.]+ MB, 2 runs; its program ${esc(path.join(f.tools, OLD))} [\\d.]+ MB$`, 'm'), text);
  assert.match(text, /^engines: 1 unused engine homes with their programs \([\d.]+ MB\), 0 unused engine programs \(0\.0 MB\); hb clean removes none of them: deleting an engine home deletes its run records, so that is a person's decision$/m, text);
  const lines = [];
  const r = cleanRemove(f.project, { print: (s) => lines.push(s) });
  assert.equal(homeOf(r, f, OLD).use, null);
  assert.match(lines.join('\n'), new RegExp(`^engine home ${esc(f.home(OLD))} `, 'm'));
  assert.ok(present(f.home(OLD)) && present(path.join(f.home(OLD), 'data.db')) && present(path.join(f.tools, OLD, EXE)));
});

test('AC2: a home whose listing names a paused run, and a home with no engine program, are in use with their reasons', (t) => {
  const f = fixture(t, { homes: [ACTIVE, OTHER, OLD, BARE] });
  f.run(1, OLD, { verdict: 'interrupted', status: 'paused' });
  const plan = cleanPlan(f.project);
  assert.equal(homeOf(plan, f, OLD).use, `Archon lists run ${id(1)} as paused`);
  const bare = homeOf(plan, f, BARE);
  assert.equal(bare.use, `it has no engine program (Archon ${BARE}) here, so hb cannot list its runs`);
  assert.equal(bare.program, null);
  assert.equal(bare.runs, null);
  const text = formatClean(plan);
  assert.match(text, new RegExp(`^engine home ${esc(f.home(OLD))} \\(Archon ${esc(OLD)}\\): in use: Archon lists run ${esc(id(1))} as paused; `, 'm'), text);
  assert.match(text, new RegExp(`^engine home ${esc(f.home(BARE))} \\(Archon ${esc(BARE)}\\): in use: ${esc(bare.use)}; [\\d.]+ MB, unknown runs; no program$`, 'm'), text);
  assert.match(text, /^engines: 0 unused engine homes/m, text);
});

test('AC2: a run of this project with no recorded verdict keeps its home in use', (t) => {
  const f = fixture(t);
  f.run(1, OLD, { verdict: null });
  assert.equal(homeOf(cleanPlan(f.project), f, OLD).use, `hb has not recorded a verdict for run ${id(1)}`);
});

test('AC3: a program with no home and no pin is unused; the legacy base and its program 0.14.0 are never called unused while it holds runs', (t) => {
  const f = fixture(t, { homes: [ACTIVE, OTHER], programs: [ACTIVE, OTHER, LONE, LEGACY] });
  f.run(1, LEGACY);
  const plan = cleanPlan(f.project);
  assert.deepEqual(plan.engines.homes, [], 'the legacy base is never reported as a home');
  const lone = programOf(plan, f, LONE);
  assert.equal(lone.use, null);
  assert.ok(lone.bytes > 0);
  assert.equal(programOf(plan, f, LEGACY).use, `the legacy Archon home ${f.home(LEGACY)} holds 1 runs this program reads`);
  const text = formatClean(plan);
  assert.match(text, new RegExp(`^engine program ${esc(path.join(f.tools, LONE))} \\(Archon ${esc(LONE)}\\): no project uses it; [\\d.]+ MB$`, 'm'), text);
  assert.match(text, new RegExp(`^engine program ${esc(path.join(f.tools, LEGACY))} \\(Archon ${esc(LEGACY)}\\): in use: ${esc(programOf(plan, f, LEGACY).use)}; `, 'm'), text);
  assert.match(text, /, 1 unused engine programs \([\d.]+ MB\);/, text);
});

test('AC4: when a listed project\'s active release cannot be read, it is named and no home or program is unused', (t) => {
  const f = fixture(t, { programs: [ACTIVE, OTHER, OLD, LONE] });
  f.run(1, OLD);
  fs.writeFileSync(path.join(f.others[1], '.harness/active.json'), '{ not json');
  const plan = cleanPlan(f.project);
  assert.deepEqual(plan.engines.unreadable.map((u) => u.project), [f.others[1]]);
  const items = [...plan.engines.homes, ...plan.engines.programs];
  assert.deepEqual(items.map((i) => i.version).sort(), [OTHER, OLD, LONE].sort(), 'OTHER is no longer known to be pinned');
  for (const i of items) assert.ok(i.use, `${i.version} is reported unused`);
  // The OTHER home has a reason of its own (this project has no run there); the others would be unused but for it.
  for (const i of [homeOf(plan, f, OLD), programOf(plan, f, LONE)]) assert.equal(i.use, `hb cannot read the active release of ${f.others[1]}, so it cannot tell which engines are in use`);
  const text = formatClean(plan);
  assert.match(text, new RegExp(`^engines: cannot read the active release of project ${esc(f.others[1])} \\(.+\\), so no engine is reported unused$`, 'm'), text);
  assert.match(text, /^engines: 0 unused engine homes with their programs \(0\.0 MB\), 0 unused engine programs \(0\.0 MB\);/m, text);
});

test('AC5: a failed run listing stops hb clean --yes before it reports, and every home and program stays', (t) => {
  const f = fixture(t, { programs: [ACTIVE, OTHER, OLD, LONE] });
  f.run(1, OLD);
  fs.writeFileSync(path.join(f.home(ACTIVE), 'runs-fail'), '');
  const lines = [];
  assert.throws(() => cleanRemove(f.project, { print: (s) => lines.push(s) }), /^Error: Archon did not return every run of this project from its known homes$/);
  assert.deepEqual(lines, []);
  for (const v of [ACTIVE, OTHER, OLD]) assert.ok(present(path.join(f.home(v), 'data.db')), v);
  for (const v of [ACTIVE, OTHER, OLD, LONE]) assert.ok(present(path.join(f.tools, v, EXE)), v);
});

test('a file that vanishes while hb sizes an engine home is skipped, and hb clean still reports', (t) => {
  const f = fixture(t);
  f.run(1, OLD);
  const gone = path.join(f.home(OLD), 'index.lock');
  fs.writeFileSync(gone, 'x'.repeat(100));
  // A run in flight deletes the file between the home's readdir and its lstat.
  const lstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (p, ...rest) => {
    if (p === gone) throw Object.assign(new Error(`ENOENT: no such file or directory, lstat '${p}'`), { code: 'ENOENT' });
    return lstat(p, ...rest);
  });
  const old = homeOf(cleanPlan(f.project), f, OLD);
  assert.equal(old.use, null);
  assert.ok(old.bytes >= 5000 && old.bytes < 5100 + 4096 * 4, String(old.bytes));
});
