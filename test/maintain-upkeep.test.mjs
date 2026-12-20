// DH-1676: the upkeep kinds of hornbook-maintain's evidence step (processes, optimisation, claims, overlaps), on fixture
// projects with a stub hb on HB_CLI, an injected clock and child processes this file starts and ends by pid.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { gather } from '../components/workflows/.shared/maintain-evidence.mjs';

const NOW = Date.parse('2031-01-01T00:00:00Z');
const HOUR = 3600000;
const STUB = path.resolve(import.meta.dirname, 'maintain-hb-stub.mjs');
const git = (cwd, args, env = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });
const commitAt = (cwd, ms, message) => {
  const date = `${Math.floor(ms / 1000)} +0000`;
  git(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
};

// One project built once and copied per test: <root>/project, <root>/ws (the Archon workspace) and <root>/tmp.
const BASE = path.join(TEST_TMP, 'base');
fs.mkdirSync(path.join(BASE, 'project'), { recursive: true });
fs.mkdirSync(path.join(BASE, 'tmp'));
git(path.join(BASE, 'project'), ['init', '-q', '-b', 'main']);
commitAt(path.join(BASE, 'project'), NOW - 500 * HOUR, 'start');
let n = 0;
function fixture(stub = {}) {
  const root = path.join(TEST_TMP, `f${++n}`);
  fs.cpSync(BASE, root, { recursive: true });
  const f = { root, project: path.join(root, 'project'), ws: path.join(root, 'ws'), tmp: path.join(root, 'tmp'), artifacts: path.join(root, 'ws', 'artifacts', 'runs', 'run-now') };
  fs.mkdirSync(f.artifacts, { recursive: true });
  f.log = path.join(root, 'stub.log');
  fs.writeFileSync(path.join(root, 'stub.json'), JSON.stringify(stub));
  return f;
}
// gather in this process, with the stub as hb; HB_CLI and the stub's files are read when a collector calls hb.
function run(f, opts = {}) {
  Object.assign(process.env, { HB_CLI: STUB, MAINTAIN_STUB_LOG: f.log, MAINTAIN_STUB_FIXTURE: path.join(f.root, 'stub.json') });
  return gather(f.artifacts, { project: f.project, now: NOW, tmp: f.tmp, free: () => 100e9, uid: process.getuid?.() ?? 0, ...opts });
}
const calls = (f) => fs.readFileSync(f.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('#1 a fresh project with no tasks and no entries has empty upkeep lists or explicitly unavailable process data without procfs', () => {
  const f = fixture({ tasks: [], claims: [], entries: [] });
  run(f);
  const ev = JSON.parse(fs.readFileSync(path.join(f.artifacts, 'evidence.json'), 'utf8'));
  if (fs.existsSync('/proc')) assert.deepEqual(ev.processes, []);
  else assert.deepEqual(ev.processes, { unavailable: `ENOENT: no such file or directory, scandir '${path.resolve('/proc')}'` });
  for (const k of ['optimisation', 'claims', 'overlaps']) assert.deepEqual(ev[k], [], `${k}: ${JSON.stringify(ev[k])}`);
});

test('#2 a process left to init in the project is listed with its port; one elsewhere and an hb pump are not', { skip: process.platform !== 'linux' && 'reads /proc' }, (t) => {
  const f = fixture({ tasks: [], claims: [], entries: [] });
  const server = path.join(f.root, 'server.mjs');
  fs.writeFileSync(server, "import net from 'node:net';\nconst s = net.createServer().listen(0, '127.0.0.1', () => process.stdout.write(`${process.pid} ${s.address().port}\\n`));\n");
  fs.mkdirSync(path.join(f.project, 'bin'));
  fs.copyFileSync(server, path.join(f.project, 'bin', 'hb.mjs'));
  // The launcher starts the server in a session of its own (no terminal), prints its pid and port, and exits, so the
  // server is left to init.
  const launcher = path.join(f.root, 'launch.mjs');
  fs.writeFileSync(launcher, "import { spawn } from 'node:child_process';\nconst c = spawn(process.execPath, process.argv.slice(2), { detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });\nc.stdout.once('data', (d) => { process.stdout.write(d); process.exit(0); });\n");
  const pids = [];
  t.after(() => { for (const pid of pids) try { process.kill(pid); } catch { /* already ended */ } });
  const leave = (cwd, ...args) => {
    const r = spawnSync(process.execPath, [launcher, ...args], { cwd, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const [pid, port] = r.stdout.trim().split(' ').map(Number);
    assert.ok(pid > 0, `launch failed: status ${r.status}, stdout ${r.stdout}, stderr ${r.stderr}`);
    pids.push(pid);
    return { pid, port };
  };
  const other = path.join(f.root, 'other');
  fs.mkdirSync(other);
  const stray = leave(f.project, server);
  const elsewhere = leave(other, server);
  const pump = leave(f.project, path.join(f.project, 'bin', 'hb.mjs'), 'pump');
  const ppid = Number(fs.readFileSync(`/proc/${stray.pid}/stat`, 'utf8').split(') ')[1].split(' ')[1]);
  const parent = ppid === 1 ? 'init' : fs.readFileSync(`/proc/${ppid}/cmdline`, 'utf8').split('\0')[0];
  if (!['init', '/init'].includes(parent) && ppid !== 1) { t.skip(`an orphan here goes to ${parent} (pid ${ppid}), not init`); return; }

  const ev = run(f);
  assert.ok(Array.isArray(ev.processes), JSON.stringify(ev.processes));
  const listed = ev.processes.map((p) => p.pid);
  assert.ok(!listed.includes(elsewhere.pid), 'a process in another folder is not listed');
  assert.ok(!listed.includes(pump.pid), 'hb pump is not listed');
  const p = ev.processes.find((e) => e.pid === stray.pid);
  assert.ok(p, `the stray process ${stray.pid} is listed: ${JSON.stringify(ev.processes)}`);
  assert.deepEqual(p.ports, [stray.port]);
  assert.ok(p.rssBytes > 0, `resident memory: ${p.rssBytes}`);
  assert.match(String(p.startTime), /^\d+$/);
  assert.equal(p.ageSeconds, Math.round((NOW - Date.parse(p.startedAt)) / 1000));
});

test('#3 a flagged optimisation entry is listed, an unflagged one is not, and every hb task read passes --no-fetch', () => {
  const f = fixture({
    tasks: [], claims: [],
    entries: [{ id: 'O1', option: 'old idea', status: 'unclear', weight: 0.1, flagged: true, lastConfirmed: '2030-11-01' },
      { id: 'O2', option: 'works', status: 'works', weight: 1, flagged: false, lastConfirmed: '2030-12-31' }],
  });
  const ev = run(f);
  assert.deepEqual(ev.optimisation?.map((e) => e.id), ['O1']);
  assert.equal(ev.optimisation[0].weight, 0.1);
  const log = calls(f);
  assert.ok(log.length > 0);
  for (const c of log) {
    assert.equal(c[0], 'task', JSON.stringify(c));
    assert.ok(c.includes('--no-fetch'), `without --no-fetch: ${JSON.stringify(c)}`);
  }
  assert.ok(log.some((c) => c[1] === 'optimise' && c[2] === 'list'), 'optimise list was read');
});

test('#4 a claim with no run and no branch commit for 80 h is listed; a branch commit 2 h ago or a run in progress keeps one off', () => {
  const f = fixture();
  const claim = (task) => ({ task, branch: `hb/task/${task}`, actor: { id: 'claude:x' }, since: new Date(NOW - 100 * HOUR).toISOString() });
  fs.writeFileSync(path.join(f.root, 'stub.json'), JSON.stringify({ tasks: [], entries: [], claims: [claim('DH-1'), claim('DH-2'), claim('DH-3')] }));
  for (const [task, hours] of [['DH-1', 80], ['DH-2', 2], ['DH-3', 80]]) {
    git(f.project, ['checkout', '-q', '-b', `hb/task/${task}`, 'main']);
    commitAt(f.project, NOW - hours * HOUR, `${task} work`);
  }
  git(f.project, ['checkout', '-q', 'main']);
  // A run of DH-3 with no finishing verdict in runs.jsonl is in progress.
  const r3 = path.join(f.ws, 'artifacts', 'runs', 'r3');
  fs.mkdirSync(r3);
  fs.writeFileSync(path.join(r3, 'provenance.json'), JSON.stringify({ run: 'r3', task: 'Backlog task DH-3 (version abc): x' }));
  const ev = run(f);
  assert.deepEqual(ev.claims?.map((c) => c.id), ['DH-1'], JSON.stringify(ev.claims));
  assert.equal(ev.claims[0].branch, 'hb/task/DH-1');
  assert.equal(ev.claims[0].lastCommit, new Date(NOW - 80 * HOUR).toISOString());
});

test('#5 two open tasks naming src/a.mjs are one overlap with that path; a task with disjoint paths is in none', () => {
  const row = (id, stage) => ({ id, stage, children: [] });
  const show = (paths) => ({ meta: { paths } });
  const f = fixture({
    claims: [], entries: [],
    tasks: [row('DH-10', 'READY'), row('DH-11', 'REFINING'), row('DH-12', 'READY'), row('DH-13', 'DONE')],
    show: { 'DH-10': show(['src/a.mjs', 'src/b.mjs']), 'DH-11': show(['src/a.mjs']), 'DH-12': show(['src/c.mjs']), 'DH-13': show(['src/a.mjs']) },
  });
  const ev = run(f);
  assert.deepEqual(ev.overlaps, [{ id: 'DH-10+DH-11', tasks: ['DH-10', 'DH-11'], paths: ['src/a.mjs'] }]);
  for (const c of calls(f)) assert.ok(c.includes('--no-fetch'), JSON.stringify(c));
});

test("hb's long-running commands are told from other commands by their arguments", async () => {
  const { hbLongRunning } = await import('../components/workflows/.shared/maintain-upkeep.mjs');
  for (const args of [['node', '/p/bin/hb.mjs', 'pump'], ['hb', 'ui'], ['node', '/x/bin/hb', 'watch', '--all'], ['node', '/h/src/detach.mjs', '--supervise']]) assert.ok(hbLongRunning(args), args.join(' '));
  for (const args of [['node', '/p/bin/hb.mjs', 'task', 'list'], ['node', '/p/server.mjs', 'pump'], ['node', '/h/src/detach.mjs']]) assert.ok(!hbLongRunning(args), args.join(' '));
});
