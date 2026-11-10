// The stand-in Archon for the run tests: a copy of node under tools/archon/ that loads this shim. Flag files in STATE
// choose its behaviour (see the comments in each test file). Hangs ignore SIGTERM on purpose.
export function standInSource({ STATE, PIPE, UUID, HELLO_GRANDCHILD }) {
  return `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), os = require('os');
  const f = (n) => path.join(${JSON.stringify(STATE)}, n), has = (n) => fs.existsSync(f(n));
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
    if (spend && has('spend.grandchild')) fs.writeFileSync(f('spend-grandchild.pid'), String(require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(HELLO_GRANDCHILD)}], { stdio: 'inherit', cwd: os.tmpdir(), windowsHide: true, env: { ...process.env, NODE_OPTIONS: '' } }).pid));
    if (has('get.hang') || (spend && has('spend.hang'))) hang();
    out(state().runs.find((r) => r.id === id) ?? {});
  }
  if (sub === 'cancel' && !has('cancel.keep')) { if (has('cancel.refuse-live')) { try { process.kill(Number(fs.readFileSync(f('run.pid'), 'utf8')), 0); process.exit(1); } catch {} } else { try { process.kill(Number(fs.readFileSync(f('run.pid'), 'utf8'))); } catch {} } set(id, 'cancelled'); }
  if (sub === 'abandon' && !has('abandon.keep')) set(id, 'cancelled');
  if (sub === 'run') {
    if (has('ignore-term')) process.on('SIGTERM', () => {});
    // detached: on Windows libuv's job object would otherwise end the descendant with this process. It runs the real node
    // outside the temporary folder, so it locks nothing there.
    // grandchild.tree: on Linux the descendant stays in this process's group, so a stop of the group reaches it; grandchild.resists
    // makes it ignore SIGTERM. Windows reaches it only through the tree walk, so it is detached there as before.
    if (has('grandchild') || has('grandchild.tree')) {
      const resists = has('grandchild.resists') ? "process.on('SIGTERM', () => {}); " : '';
      // The pid goes to a file as soon as the descendant starts, so a test finds it even when it fails before the hello.
      fs.writeFileSync(f('grandchild.pid'), String(require('child_process').spawn(${JSON.stringify(process.execPath)}, ['-e', resists + ${JSON.stringify(HELLO_GRANDCHILD)}], { stdio: 'inherit', detached: !has('grandchild.tree') || process.platform === 'win32', cwd: os.tmpdir(), windowsHide: true, env: { ...process.env, NODE_OPTIONS: '' } }).pid));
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
    fs.writeFileSync(f('run.pid'), String(process.pid));
    if (has('run.completes')) { set(${JSON.stringify(UUID)}, 'completed'); process.exit(0); }
    const sock = require('net').connect(${JSON.stringify(PIPE)});
    if (!has('run.nohello')) sock.write(JSON.stringify({ role: 'run', pid: process.pid }) + '\\n');
    if (has('run.exits')) sock.end(() => process.exit(0));
    else sock.on('data', () => { if (has('complete.on.signal')) { set(${JSON.stringify(UUID)}, 'completed'); sock.end(() => process.exit(0)); } else fs.writeSync(1, line.slice(20)); });
    // The arguments name no script: Node is kept from loading one, and the open connection keeps the run alive.
    require('module').runMain = () => {};
    return;
  }
  process.exit(0);
}`;
}
