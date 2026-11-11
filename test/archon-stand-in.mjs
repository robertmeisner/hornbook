// The stand-in Archon for the run tests: a copy of node under tools/archon/ that loads this shim. Flag files in STATE
// choose its behaviour (see the comments in each test file). Hangs ignore SIGTERM on purpose. Each started process writes
// its own pid and start time (DH-174), in the file it writes or the peer message it sends, so a test cleanup can end it
// by a time the process wrote about itself; hb's supervisor, which loads this shim through NODE_OPTIONS, records itself.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The helper the generated shim imports by default: this folder's own copy, so a caller that names no helper still gets
// a working import in the --supervise and run branches (A1).
const HELPER_URL = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;

export function standInSource({ STATE, PIPE, UUID, HELLO_GRANDCHILD, HELPER = HELPER_URL }) {
  return `const stateDir = ${JSON.stringify(STATE)};
if (process.argv.includes('--supervise')) {
  import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => require('fs').writeFileSync(require('path').join(stateDir, 'supervisor-' + process.pid + '.pid'), JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) })));
} else if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), os = require('os');
  const f = (n) => path.join(stateDir, n), has = (n) => fs.existsSync(f(n));
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const hang = () => { process.on('SIGTERM', () => {}); sleep(60000); process.exit(0); };
  const state = () => JSON.parse(fs.readFileSync(f('state.json'), 'utf8'));
  const save = (s) => fs.writeFileSync(f('state.json'), JSON.stringify(s));
  const set = (id, status) => { const s = state(); const r = s.runs.find((x) => x.id === id); if (r) r.status = status; save(s); };
  const out = (o) => fs.writeSync(1, JSON.stringify(o));
  const [sub, id] = process.argv.slice(2);
  if (path.basename(process.argv[1] ?? '') === 'project') { fs.writeSync(1, '{"projects":[]}'); process.exit(0); }
  fs.appendFileSync(f('argv.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n');
  if (sub === 'status') {
    if (has('status.fail')) process.exit(1);
    if (has('status.invalid')) { fs.writeSync(1, '{oops'); process.exit(0); }
    if (has('status.hang')) hang();
    out({ runs: state().runs.filter((r) => ['running', 'paused'].includes(r.status)) });
  }
  if (sub === 'runs') out({ runs: state().runs });
  // spend.hang and spend.grandchild act on the spend reads only (--verbose): the read hangs, and spend.grandchild starts a
  // descendant that inherits its output, so the output stays open until the descendant ends.
  if (sub === 'get') {
    const spend = process.argv.includes('--verbose');
    if (spend && has('spend.grandchild')) require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(HELLO_GRANDCHILD)}, f('spend-grandchild.pid')], { stdio: 'inherit', cwd: os.tmpdir(), windowsHide: true, env: { ...process.env, NODE_OPTIONS: '' } });
    if (has('get.hang') || (spend && has('spend.hang'))) hang();
    out(state().runs.find((r) => r.id === id) ?? {});
  }
  // The run wrote its own record at its start; this stop checks that the pid still names it before signalling (DH-174).
  // The stop is asynchronous, so node is kept from loading its main module and a limit turns a stuck stop into a refusal.
  if (sub === 'cancel' && !has('cancel.keep')) {
    let record;
    try { record = JSON.parse(fs.readFileSync(f('run.pid'), 'utf8')); } catch { process.exit(1); }
    if (has('cancel.refuse-live')) { try { process.kill(record.pid, 0); process.exit(1); } catch {} }
    require('module').runMain = () => {};
    setTimeout(() => process.exit(1), 15000);
    import(${JSON.stringify(HELPER)}).then(({ endRecordedPid }) => endRecordedPid(record.pid, record.startTime)).then(() => { set(id, 'cancelled'); process.exit(0); }, () => process.exit(1));
    return;
  }
  if (sub === 'abandon' && !has('abandon.keep')) set(id, 'cancelled');
  if (sub === 'run') {
    if (has('ignore-term')) process.on('SIGTERM', () => {});
    // detached: on Windows libuv's job object would otherwise end the descendant with this process. It runs the real node
    // outside the temporary folder, so it locks nothing there.
    // grandchild.tree: on Linux the descendant stays in this process's group, so a stop of the group reaches it; grandchild.resists
    // makes it ignore SIGTERM. Windows reaches it only through the tree walk, so it is detached there as before.
    if (has('grandchild') || has('grandchild.tree')) {
      const resists = has('grandchild.resists') ? "process.on('SIGTERM', () => {}); " : '';
      // The descendant records its own pid and start time as soon as it starts, so a test finds it even when it fails before the hello.
      require('child_process').spawn(${JSON.stringify(process.execPath)}, ['-e', resists + ${JSON.stringify(HELLO_GRANDCHILD)}, f('grandchild.pid')], { stdio: 'inherit', detached: !has('grandchild.tree') || process.platform === 'win32', cwd: os.tmpdir(), windowsHide: true, env: { ...process.env, NODE_OPTIONS: '' } });
    }
    if (has('gate.fixture')) {
      const fixture = JSON.parse(fs.readFileSync(f('gate.fixture'), 'utf8'));
      require('child_process').spawn(${JSON.stringify(process.execPath)}, [fixture.gate, 'checks', fixture.out], {
        cwd: fixture.repo, env: { ...process.env, NODE_OPTIONS: '' }, stdio: 'ignore', windowsHide: true,
      });
    }
    const owner = has('owner.pid') ? Number(fs.readFileSync(f('owner.pid'), 'utf8')) : process.pid;
    if (!has('run.unlisted')) { const s = state(); s.runs.push({ id: ${JSON.stringify(UUID)}, workflow_name: has('name.other') ? 'harness-other' : process.argv[3], status: 'running', metadata: { execution_owner: { host: os.hostname(), pid: owner } }, nodes: has('spend.over') ? [{ nodeId: 'build', state: 'running', execution: { node: { kind: 'agent' }, spend: { costUsd: { source: 'provider', value: 40 } } } }] : [] }); save(s); }
    const line = 'logs/' + ${JSON.stringify(UUID)} + '.jsonl\\n';
    if (has('print.split')) fs.writeSync(1, '[stand-in] Started\\nrun log ' + line.slice(0, 20));
    else if (!has('print.none')) fs.writeSync(1, 'run log ' + line);
    // The run records its own pid and start time, then says hello with the same record.
    import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => {
      const record = { pid: process.pid, startTime: startTimeOf(process.pid) };
      fs.writeFileSync(f('run.pid'), JSON.stringify(record));
      if (has('run.completes')) { set(${JSON.stringify(UUID)}, 'completed'); process.exit(0); }
      const sock = require('net').connect(${JSON.stringify(PIPE)});
      if (!has('run.nohello')) sock.write(JSON.stringify({ role: 'run', ...record }) + '\\n');
      if (has('run.exits')) sock.end(() => process.exit(0));
      else sock.on('data', () => { if (has('complete.on.signal')) { set(${JSON.stringify(UUID)}, 'completed'); sock.end(() => process.exit(0)); } else fs.writeSync(1, line.slice(20)); });
    });
    // The arguments name no script: Node is kept from loading one, and the open connection keeps the run alive.
    require('module').runMain = () => {};
    return;
  }
  process.exit(0);
}`;
}
