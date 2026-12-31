// The stand-in Archon for the run tests: a link to node under tools/archon/ that loads this shim. Flag files in STATE
// choose its behaviour (see the comments in each test file). Hangs ignore SIGTERM on purpose. Each started process writes
// its own pid and start time (DH-174), in the file it writes or the peer message it sends, so a test cleanup can end it
// by a time the process wrote about itself; hb's supervisor, which loads this shim through NODE_OPTIONS, records itself.
// Under Bun the stand-in is a launcher (stand-in-binary.mjs) and the supervisor loads it through BUN_OPTIONS (DH-1911).
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The helper the generated shim imports by default: this folder's own copy, so a caller that names no helper still gets
// a working import in the --supervise and run branches (A1).
const HELPER_URL = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;

// Under Bun, which reads no NODE_OPTIONS, every Bun process this test starts preloads stand-in-supervise.cjs, so hb's run
// supervisor still loads the shim below and records itself (DH-1911).
if (process.versions.bun) {
  const preload = `--preload=${path.join(import.meta.dirname, 'stand-in-supervise.cjs')}`;
  if (!(process.env.BUN_OPTIONS ?? '').includes(preload)) process.env.BUN_OPTIONS = `${process.env.BUN_OPTIONS ?? ''} ${preload}`.trim();
}

// The new run id the stand-in gives an adopted run: the fixture run id with its last digit changed, so a test knows it.
export const standInAdoptedId = (UUID) => `${UUID.slice(0, -1)}${UUID.endsWith('9') ? '8' : '9'}`;

// Windows refuses to rename or replace a file another process has open for a moment, so try again for up to 10 seconds.
// This function and the next are also embedded in the generated stand-in, so tests exercise its actual publisher.
function renameWhenFree(fs, from, to) {
  for (const deadline = Date.now() + 10_000; ;) {
    try { return fs.renameSync(from, to); } catch (e) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || Date.now() + 25 > deadline) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

export function publishStandInState(fs, stateDir, s) {
  const file = path.join(stateDir, 'state.json');
  const temp = path.join(stateDir, '.state-' + process.pid + '-' + crypto.randomUUID() + '.tmp');
  let fd;
  let owned = false;
  try {
    fd = fs.openSync(temp, 'wx');
    owned = true;
    fs.writeFileSync(fd, JSON.stringify(s));
    fs.closeSync(fd);
    fd = undefined;
    renameWhenFree(fs, temp, file);
    owned = false;
  } finally {
    try { if (fd !== undefined) fs.closeSync(fd); }
    finally { if (owned) fs.rmSync(temp, { force: true }); }
  }
}

// Remove flags without disturbing another publisher's temporary file.
export function clearStandInFlags(fs, stateDir) {
  for (const n of fs.readdirSync(stateDir)) {
    if (!['state.json', 'argv.jsonl'].includes(n) && !n.startsWith('.state-')) fs.rmSync(path.join(stateDir, n));
  }
}

// Reset the fixture without unlinking temporary files owned by a publisher already in progress.
export function resetStandInDirectory(fs, stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  for (const n of fs.readdirSync(stateDir)) {
    if (!n.startsWith('.state-')) fs.rmSync(path.join(stateDir, n), { recursive: true, force: true });
  }
}

export function standInSource({ STATE, PIPE, UUID, HELLO_GRANDCHILD, HELPER = HELPER_URL }) {
  const ADOPTED = standInAdoptedId(UUID);
  return `const stateDir = ${JSON.stringify(STATE)};
if (process.argv.includes('--supervise')) {
  import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => require('fs').writeFileSync(require('path').join(stateDir, 'supervisor-' + process.pid + '.pid'), JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) })));
} else if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), os = require('os');
  const f = (n) => path.join(stateDir, n), has = (n) => fs.existsSync(f(n));
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const hang = () => { process.on('SIGTERM', () => {}); sleep(60000); process.exit(0); };
  const state = () => JSON.parse(fs.readFileSync(f('state.json'), 'utf8'));
  ${renameWhenFree.toString()}
  const save = (s) => (${publishStandInState.toString()})(fs, stateDir, s);
  const set = (id, status) => { const s = state(); const r = s.runs.find((x) => x.id === id); if (r) r.status = status; save(s); };
  const out = (o) => fs.writeSync(1, JSON.stringify(o));
  const [sub, id] = process.argv.slice(2);
  if (has('cli.020')) {
    const group = path.basename(process.argv[1]);
    const uuid = ${JSON.stringify(UUID)};
    const reply = (data, code = 0) => { out(data); process.exit(code); };
    // What refuse holds is the refusal's message; what start.fails holds is printed by a start that then exits 1.
    const text = (n) => fs.readFileSync(f(n), 'utf8');
    // refuse.holder adds the run that holds the checkout, as Archon 0.21.2 names it in the refusal of a resume.
    const refuse = (code) => reply({ ok: false, refusal: { code, message: (has('refuse') && text('refuse')) || 'refused',
      ...(has('refuse.holder') && { holderRunId: text('refuse.holder') }) } }, 2);
    const args = process.argv.slice(3);
    const flag = (key) => args[args.indexOf(key) + 1];
    if (group === 'project' && sub === 'list') reply({ ok: true, projects: has('registered') ?
      [{ id: 'p1', name: 'demo', kind: 'git', key: 'demo', path: process.cwd(), baseBranch: 'main' }] : [] });
    if (group === 'project' && sub === 'add' && flag('--path') === process.cwd()) {
      // registrations counts the asks. register.exits lists the exit codes of the next ones: 1 is an error, 2 a refusal.
      // A start takes the list by renaming it, so of two starts at once only one gets the first code.
      if (has('registrations')) fs.appendFileSync(f('registrations'), '+');
      let exits = [];
      const taken = f('register.exits.' + process.pid);
      try { renameWhenFree(fs, f('register.exits'), taken); exits = JSON.parse(fs.readFileSync(taken, 'utf8')); fs.unlinkSync(taken); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const exit = exits.shift();
      if (exits.length) fs.writeFileSync(f('register.exits'), JSON.stringify(exits));
      if (exit === 1) { fs.writeSync(1, 'EEXIST: file already exists'); process.exit(1); }
      if (exit === 2) refuse('registration_refused');
      fs.writeFileSync(f('registered'), '');
      reply({ ok: true, project: { id: 'p1', path: process.cwd() }, registered: true });
    }
    fs.appendFileSync(f('operator.jsonl'), JSON.stringify([group, sub, ...args]) + '\\n');
    if (group === 'trigger' && sub === 'inspect' && id === 'receipt-1' && has('held')) {
      fs.unlinkSync(f('held'));
      reply({ id, bindings: [{ receiptId: id, disposition: null }] });
    }
    if (group === 'trigger' && sub === 'inspect' && id === 'receipt-1' && has('pending.refuse'))
      reply({ id, bindings: [{ receiptId: id, disposition: { status: 'refused', reason: text('pending.refuse') } }] });
    if (group === 'trigger' && sub === 'inspect' && id === 'receipt-1' && has('pending.withdrawn')) {
      // Told once: a follower that asks again is given a run, so its case fails at once and not at a time limit.
      fs.unlinkSync(f('pending.withdrawn'));
      reply({ id, bindings: [{ receiptId: id, requestStatus: null, disposition: null, withdrawn: true }] });
    }
    if (group === 'trigger' && sub === 'inspect' && id === 'receipt-1' && has('pending.rejected')) {
      // The binding of a start whose preparation failed, told once as above.
      const rejected = JSON.parse(text('pending.rejected'));
      fs.unlinkSync(f('pending.rejected'));
      reply({ id, bindings: [{ receiptId: id, requestStatus: null, disposition: null, status: 'rejected', ...rejected }] });
    }
    // holds lists the ended runs whose hold Archon keeps because a process of theirs went on.
    if (group === 'hold' && sub === 'list')
      reply({ ok: true, holds: (has('holds') ? JSON.parse(text('holds')) : []).map((runId) => ({ target: { scope: 'run', runId }, setBy: 'engine' })), allows: [] });
    if (group === 'trigger' && sub === 'inspect' && id === 'receipt-1')
      reply({ id, bindings: [{ receiptId: id, disposition: { status: 'admitted', runId: uuid } }] });
    if (group !== 'workflow') refuse('input_invalid');
    if (sub === 'run' || sub === 'try') {
      if (has('start.fails')) { fs.writeSync(1, text('start.fails')); process.exit(1); }
      if (!has('registered') || flag('--project') !== 'p1') refuse('unknown_project');
      if (id !== '--workflow' || flag('--workflow') !== 'demo' || flag('--message') !== 'hello world' ||
          !args.includes('--no-queue') || args.includes('--no-wait') || args.includes('--detach')) refuse('input_invalid');
      if (sub === 'try' && flag('--source') !== 'local') refuse('input_invalid');
      if (has('refuse')) refuse('not_permitted');
      if (has('pending')) reply({ ok: true, status: 'pending', workflowName: 'demo', receiptId: 'receipt-1', runId: null });
      reply({ ok: true, status: 'admitted', workflowName: 'demo', runId: uuid });
    }
    if (sub === 'wait' && id === uuid && has('deadline')) {
      if (flag('--timeout') !== '3600') refuse('input_invalid');
      fs.unlinkSync(f('deadline'));
      reply({ ok: true, action: 'wait', runId: uuid, result: 'deadline', observedStatus: 'running' }, 3);
    }
    if (sub === 'wait' && id === uuid && has('stall')) {
      fs.unlinkSync(f('stall'));
      reply({ ok: true, action: 'wait', runId: uuid, result: 'attention', attention: { kind: 'stalled_tool_calls', runId: uuid, status: 'running', calls: [] } });
    }
    if (sub === 'wait' && id === uuid) reply({ ok: true, action: 'wait', runId: uuid, result: 'attention', attention: { kind: 'terminal', runId: uuid, status: has('failed') ? 'failed' : 'completed' } });
    if (['cancel', 'abandon', 'resume'].includes(sub)) {
      if (id !== '--run' || args[1] !== uuid) refuse('unknown_run');
      // cancel.silent: Archon ends the cancel without an answer.
      if (sub === 'cancel' && has('cancel.silent')) process.exit(1);
      if (has('refuse')) refuse('not_permitted');
      // cancel.codes lists the refusal codes of the next cancels; once it is empty a cancel succeeds as without the file.
      const codes = sub === 'cancel' && has('cancel.codes') ? JSON.parse(text('cancel.codes')) : [];
      if (codes.length) {
        const code = codes.shift();
        fs.writeFileSync(f('cancel.codes'), JSON.stringify(codes));
        refuse(code);
      }
      // cancel.stopping holds how many status reads still find the run active before it ends; null means it never ends.
      if (sub === 'cancel' && has('cancel.stopping')) reply({ ok: true, runs: [{ runId: uuid, workflowName: 'demo', cleanupWarnings: [], stop: 'stopping' }] });
      if (sub !== 'cancel') set(uuid, sub === 'resume' ? 'running' : 'cancelled');
      reply({ ok: true, runs: [{ runId: uuid, workflowName: 'demo' }] });
    }
    if (!['get', 'runs', 'status'].includes(sub)) refuse('input_invalid');
    if (sub === 'get' && has('cancel.stopping') && text('operator.jsonl').includes('"cancel"')) {
      const left = JSON.parse(text('cancel.stopping'));
      if (left === 0) set(uuid, 'cancelled');
      else if (left) fs.writeFileSync(f('cancel.stopping'), JSON.stringify(left - 1));
    }
  }
  if (path.basename(process.argv[1] ?? '') === 'project') { fs.writeSync(1, '{"projects":[]}'); process.exit(0); }
  fs.appendFileSync(f('argv.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n');
  // home.log asks a case to record the ARCHON_HOME each Archon call saw, so the case can show which store a read used.
  if (has('home.log')) fs.appendFileSync(f('homes.jsonl'), JSON.stringify({ home: process.env.ARCHON_HOME ?? null, argv: process.argv.slice(2) }) + '\\n');
  if (sub === 'status') {
    if (has('status.fail')) process.exit(1);
    if (has('status.invalid')) { fs.writeSync(1, '{oops'); process.exit(0); }
    if (has('status.hang')) hang();
    out({ runs: state().runs.filter((r) => ['running', 'paused'].includes(r.status)) });
  }
  if (sub === 'runs') {
    const rs = state().runs;
    const at = process.argv.indexOf('--limit');
    const limit = has('runs.cap') || at < 0 ? 20 : Number(process.argv[at + 1]);
    const rows = has('runs.limit') ? rs.slice().reverse().slice(0, limit) : rs;
    out({ runs: rows, total: rs.length + Number(has('runs.incomplete')), ...(has('runs.fallback') && { scopeFallback: true }) });
  }
  // spend.hang and spend.grandchild act on the spend reads only (--verbose): the read hangs, and spend.grandchild starts a
  // descendant that inherits its output, so the output stays open until the descendant ends.
  if (sub === 'get') {
    const spend = process.argv.includes('--verbose');
    // adopt.pending: Archon names an adopted run before it sets its folder. The launcher's plain read uses this answer up.
    if (id === ${JSON.stringify(ADOPTED)} && has('adopt.pending')) {
      if (!spend) fs.unlinkSync(f('adopt.pending'));
      out({ ...state().runs.find((r) => r.id === id), status: 'pending', working_path: null });
      process.exit(0);
    }
    // A stale status read: once the resumed run has started, answer with the snapshot taken before the resume, after the
    // supervisor wrote its exit line, so the read the launcher takes just before Archon's state write is reproduced.
    if (spend && has('get.stale') && has('resume.started')) {
      const stale = fs.readFileSync(f('get.stale'), 'utf8');
      fs.rmSync(f('get.stale'));
      fs.writeFileSync(f('get.stale.served'), '');
      const root = process.cwd();
      const dir = path.join(root, fs.existsSync(path.join(root, '.hornbook')) ? '.hornbook' : '.harness');
      const exited = () => {
        try {
          const logs = fs.readdirSync(dir).filter((n) => /^last-run-.*\\.log$/.test(n))
            .map((n) => ({ file: path.join(dir, n), at: fs.statSync(path.join(dir, n)).mtimeMs }))
            .sort((a, b) => b.at - a.at);
          return logs.length > 0 && /^archon exited /m.test(fs.readFileSync(logs[0].file, 'utf8'));
        } catch { return false; }
      };
      const deadline = Date.now() + 60000;
      while (!exited() && Date.now() < deadline) sleep(10);
      fs.writeSync(1, stale);
      return;
    }
    if (spend && has('spend.grandchild')) require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(HELLO_GRANDCHILD)}, f('spend-grandchild.pid')], { stdio: 'inherit', cwd: os.tmpdir(), windowsHide: true, env: { ...process.env, NODE_OPTIONS: '' } });
    if (has('get.hang') || (spend && has('spend.hang'))) hang();
    // get.forgotten: this home does not hold the run, in Archon's own words.
    if (has('get.forgotten')) { fs.writeSync(1, JSON.stringify({ ok: false, runId: id, error: 'not_found' })); process.exit(1); }
    const run = state().runs.find((r) => r.id === id) ?? {};
    if (spend && has('spend.after-ready')) run.nodes = [{ nodeId: 'build', state: 'running', execution: { node: { kind: 'agent' }, spend: { costUsd: { source: 'provider', value: 40 } } } }];
    out(run);
  }
  // The run wrote its own record at its start; this stop checks that the pid still names it before signalling (DH-174).
  // The stop is asynchronous, so node is kept from loading its main module and a limit turns a stuck stop into a refusal.
  if (sub === 'cancel' && !has('cancel.keep')) {
    // A fixture with no live Archon process (stale-run-checkpoint) confirms the cancel without one.
    if (has('cancel.succeeds')) { set(id, 'cancelled'); process.exit(0); }
    let record;
    try { record = JSON.parse(fs.readFileSync(f('run.pid'), 'utf8')); } catch { process.exit(1); }
    if (has('cancel.refuse-live')) { try { process.kill(record.pid, 0); process.exit(1); } catch {} }
    require('module').runMain = () => {};
    setTimeout(() => process.exit(1), 15000);
    import(${JSON.stringify(HELPER)}).then(({ endRecordedPid }) => endRecordedPid(record.pid, record.startTime)).then(() => { set(id, 'cancelled'); process.exit(0); }, () => process.exit(1));
    return;
  }
  if (sub === 'abandon' && !has('abandon.keep')) set(id, 'cancelled');
  // A run that is resumed while still shown as running (DH-2801): Archon changes only its owner. From 0.20 on resume names
  // the run with --run and answers at once, and the wait that follows keeps the new owner alive.
  const own = (run, pid) => { const s = state(); s.runs.find((x) => x.id === run).metadata = { execution_owner: { host: os.hostname(), pid } }; save(s); };
  const stay = () => {
    import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => fs.writeFileSync(f('resume.pid'), JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) })));
    setTimeout(() => process.exit(0), 60000);
    require('module').runMain = () => {};
  };
  if (sub === 'wait' && has('resume.owner')) return stay();
  if (sub === 'resume' && id === '--run') {
    const run = process.argv[4];
    // resume.live-owner: Archon refuses because another process has the run. A pid in the file is that process, which
    // took the run a moment before this refusal.
    if (has('resume.live-owner')) {
      const pid = Number(fs.readFileSync(f('resume.live-owner'), 'utf8'));
      if (pid) { own(run, pid); sleep(1000); }
      out({ ok: false, refusal: { code: 'live_owner', message: 'the run still has a live owner' } });
      process.exit(2);
    }
    if (has('resume.owner')) own(run, process.ppid);
    out({ ok: true, runs: [{ runId: run }] });
    process.exit(0);
  }
  // resume: the same run id leaves its terminal state and keeps going, as Archon's blocking resume does.
  if (sub === 'resume') {
    // resume.copy names a file this resume copies to resume.copied as it starts, so a test sees what it found then.
    if (has('resume.copy')) fs.copyFileSync(fs.readFileSync(f('resume.copy'), 'utf8'), f('resume.copied'));
    if (has('resume.unknown')) { fs.writeSync(2, 'Error: Workflow run not found\\n'); process.exit(1); }
    const s = state();
    const r = s.runs.find((x) => x.id === id);
    if (!r) { fs.writeSync(2, 'Error: Workflow run not found\\n'); process.exit(1); }
    // The attempt hb hands the resumed run, which its nodes inherit.
    fs.writeFileSync(f('resume.attempt'), process.env.HB_RESUME_ATTEMPT ?? '(none)');
    fs.writeSync(1, 'Resuming workflow: ' + r.workflow_name + '\\nPath: ' + (r.working_path ?? '') + '\\n\\n');
    // The stale-read case: this resumed run waits until the launcher's stale status read was answered, so that read is
    // taken while the run is starting, not before or after it.
    if (has('resume.stale')) {
      fs.writeFileSync(f('resume.started'), '');
      const startDeadline = Date.now() + 60000;
      while (!has('get.stale.served') && Date.now() < startDeadline) sleep(10);
    }
    if (has('resume.refuse')) process.exit(1);
    if (has('resume.keep')) { sleep(200); process.exit(0); }
    // resume.repauses: the usage limit still holds, so the run pauses again; only the id of its pause is new.
    if (has('resume.repauses')) { r.metadata.wait.pauseId += '-again'; save(s); process.exit(0); }
    if (has('resume.completes')) { r.status = 'completed'; r.completed_at = new Date().toISOString(); save(s); process.exit(0); }
    if (has('resume.owner')) { own(id, process.pid); return stay(); }
    r.status = 'running';
    r.started_at = new Date().toISOString();
    save(s);
    // The resumed run records its own pid and start time, so a test cleanup ends it by that record.
    return stay();
  }
  if (sub === 'run') {
    if (has('ignore-term')) process.on('SIGTERM', () => {});
    // --adopt names an ownerless terminal run: the stand-in starts a new run on the same worktree and message.
    const adoptAt = process.argv.indexOf('--adopt');
    const adopting = adoptAt > 0 ? process.argv[adoptAt + 1] : null;
    const source = adopting ? state().runs.find((x) => x.id === adopting) : null;
    // What the adoption was given: its workflow folder with the files in it, and its effort.
    if (adopting) {
      const at = process.argv.indexOf('--workflow-source');
      const dir = at > 0 ? process.argv[at + 1] : null;
      const files = dir ? fs.readdirSync(dir, { recursive: true }).filter((n) => n.endsWith('.yaml')).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')) : [];
      fs.writeFileSync(f('adopt.given'), JSON.stringify({ dir, files, effort: process.env.HB_RUN_EFFORT ?? null }));
    }
    if (adopting && (has('adopt.refuse') || !source)) { fs.writeSync(2, 'Error: cannot adopt run ' + adopting + '\\n'); process.exit(1); }
    // An adopted run is a new run, never a resume: it must not see a resume attempt.
    if (adopting) fs.writeFileSync(f('adopt.attempt'), process.env.HB_RESUME_ATTEMPT ?? '(none)');
    const runId = adopting ? ${JSON.stringify(ADOPTED)} : has('run.id') ? fs.readFileSync(f('run.id'), 'utf8') : ${JSON.stringify(UUID)};
    if (has('run.interrupt')) process.on('SIGTERM', () => {
      const s = state();
      Object.assign(s.runs.find(r => r.id === runId), { status: 'failed',
        metadata: { stop_reason: { reason: 'process_terminated', signal: 'SIGTERM' } } });
      save(s);
      process.exit(1);
    });
    // detached: on Windows libuv's job object would otherwise end the descendant with this process. It runs the real node
    // outside the temporary folder, so it locks nothing there.
    // grandchild.tree: on Linux the descendant stays in this process's group, so a stop of the group reaches it; grandchild.resists
    // makes it ignore SIGTERM. Windows reaches it only through the tree walk, so it is detached there as before.
    if (has('grandchild') || has('grandchild.tree')) {
      const resists = has('grandchild.resists') ? "process.on('SIGTERM', () => {}); " : '';
      // The descendant records its own pid and start time as soon as it starts, so a test finds it even when it fails before the hello.
      require('child_process').spawn(${JSON.stringify(process.execPath)}, ['-e', resists + ${JSON.stringify(HELLO_GRANDCHILD)}, f('grandchild.pid')], { stdio: 'inherit', detached: !has('grandchild.tree') || process.platform === 'win32', cwd: has('run.wt') ? fs.readFileSync(f('run.wt'), 'utf8') : os.tmpdir(), windowsHide: true, env: { ...process.env, NODE_OPTIONS: '' } });
    }
    if (has('gate.fixture')) {
      const fixture = JSON.parse(fs.readFileSync(f('gate.fixture'), 'utf8'));
      require('child_process').spawn(${JSON.stringify(process.execPath)}, [fixture.gate, 'checks', fixture.out], {
        cwd: fixture.repo, env: { ...process.env, NODE_OPTIONS: '' }, stdio: 'ignore', windowsHide: true,
      });
    }
    const owner = has('owner.pid') ? Number(fs.readFileSync(f('owner.pid'), 'utf8')) : process.pid;
    if (!has('run.unlisted')) { const s = state(); s.runs.push({ id: runId, started_at: new Date().toISOString(), workflow_name: has('name.other') ? 'harness-other' : process.argv[3], status: 'running', metadata: { execution_owner: { host: os.hostname(), pid: owner }, workflow_source: { origin: process.cwd() } }, ...(['hornbook-groom', 'hornbook-task'].includes(process.argv[3]) && !adopting && { user_message: process.argv.at(-1) }), ...(has('run.wt') && { working_path: fs.readFileSync(f('run.wt'), 'utf8') }), nodes: has('spend.over') ? [{ nodeId: 'build', state: 'running', execution: { node: { kind: 'agent' }, spend: { costUsd: { source: 'provider', value: 40 } } } }] : [], ...(adopting && { user_message: process.argv[4], working_path: has('adopt.wrongpath') ? path.join(stateDir, 'elsewhere') : source.working_path, adopted_from_run_id: adopting, transcript_path: path.join(stateDir, 'logs', runId + '.jsonl') }) }); save(s); }
    const line = 'logs/' + runId + '.jsonl\\n';
    const split = has('print.split');
    if (split) fs.writeSync(1, '[stand-in] Started\\nrun log ' + line.slice(0, 20));
    else if (!has('print.none')) fs.writeSync(1, 'run log ' + line);
    // The run records its own pid and start time, then says hello with the same record.
    import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => {
      const record = { pid: process.pid, startTime: startTimeOf(process.pid) };
      fs.writeFileSync(f('run.pid'), JSON.stringify(record));
      if (has(adopting ? 'adopt.completes' : 'run.completes')) { set(runId, 'completed'); process.exit(0); }
      const sock = require('net').connect(${JSON.stringify(PIPE)});
      if (!has('run.nohello')) sock.write(JSON.stringify({ role: 'run', ...record }) + '\\n');
      if (has('run.exits')) sock.end(() => process.exit(0));
      else sock.on('data', () => { if (has('complete.on.signal')) { if (has('complete.refused')) fs.renameSync = () => { throw new Error('EPERM: injected refusal of the completion rename'); }; set(runId, 'completed'); sock.end(() => process.exit(0)); } else fs.writeSync(1, split ? line.slice(20) : 'run log ' + line); });
    });
    // The arguments name no script: Node is kept from loading one, and the open connection keeps the run alive.
    require('module').runMain = () => {};
    return;
  }
  process.exit(0);
}`;
}
