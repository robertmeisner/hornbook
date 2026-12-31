// A stand-in Archon for hornbook-integrate tests, loaded with --require into a linked node binary under tools/archon/.
// It keeps its runs in $FAKE_ARCHON_STATE/db.json. `workflow run` cuts a real worktree from --from, runs the real
// gate.mjs merge and candidate commands in it, then applies the mode in $FAKE_ARCHON_STATE/mode.json:
// merge (default), ff, noop, extra, tree, dirty, gate-fail, forged-checks, message, none, two, quiet, late, held, adrift.
// late names the run while it is pending, as Archon 0.20 does, and cuts its worktree once the test writes late.go.
// held does so too, fetches the base as Archon does, cuts exactly the branch hb named and runs on until the test writes end.go.
// adrift is late with a run listed as running under the process owner.json names; started again as late, the same run ends.
// While the file silent exists, Archon gives no run's status, in the one home the file names or, when it is empty, in any.
// While the file slow exists, an answer about a run takes five seconds.
// A run it does not hold gets Archon's own not_found answer.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const STATE = process.env.FAKE_ARCHON_STATE;
const GATE = path.resolve(__dirname, '../../../components/workflows/.shared/gate.mjs');
const at = (f) => path.join(STATE, f);
const readState = (f, d) => { try { return JSON.parse(fs.readFileSync(at(f), 'utf8')); } catch { return d; } };
const out = (o) => fs.writeSync(1, JSON.stringify(o));
const env = { ...process.env };
delete env.NODE_OPTIONS;
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env, windowsHide: true });
// Archon runs the gate with a Node runtime; under Bun (DH-1911) that is the `node` on PATH, whose version hb under Bun
// records with its own checks (DH-1119), so a reused gate pass matches the host's contract as it does under Node.
const NODE = process.versions?.bun ? 'node' : process.execPath;
const node = (cwd, ...a) => spawnSync(NODE, [GATE, ...a], { cwd, encoding: 'utf8', env, windowsHide: true });

const args = process.argv.slice(2);
fs.appendFileSync(at('argv.jsonl'), `${JSON.stringify(args)}\n`);
const db = readState('db.json', { n: 0, runs: [], details: {} });
const [sub, ...rest] = args;
let announcement;
const save = () => {
  const tmp = at(`db-${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(db));
  // Windows refuses to replace a file another process has open for a moment, so try again for up to 10 seconds.
  for (const deadline = Date.now() + 10_000; ;) {
    try { fs.renameSync(tmp, at('db.json')); break; } catch (e) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || Date.now() + 25 > deadline) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
};

if (sub === 'get' && fs.existsSync(at('slow'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5_000);
if (path.basename(process.argv[1] ?? '') === 'project' && sub === 'list') out({ projects: [] });
else if (sub === 'runs') out({ runs: db.runs, total: db.runs.length });
else if (sub === 'status') out({ runs: [] });
else if (sub === 'get' && fs.existsSync(at('silent')) && ['', process.env.ARCHON_HOME].includes(fs.readFileSync(at('silent'), 'utf8'))) process.exit(1);
else if (sub === 'get' && !db.details[rest[0]]) { out({ ok: false, runId: rest[0], error: 'not_found' }); process.exit(1); } else if (sub === 'get') out(db.details[rest[0]]);
else if (sub === 'run') {
  const name = rest[0];
  const flag = (f) => rest[rest.indexOf(f) + 1];
  const message = rest[rest.length - 1];
  const mode = readState('mode.json', 'merge');
  const project = process.cwd();
  // A project set up by hb apply has the new state folder; the hand-built fixtures keep the old one.
  const stateDir = fs.existsSync(path.join(project, '.hornbook/active.json')) ? '.hornbook' : '.harness';
  const journals = path.join(project, stateDir, 'integration');
  const seen = (fs.existsSync(journals) ? fs.readdirSync(journals) : []).filter((f) => /^[\w-]+\.json$/.test(f))
    .some((f) => { try { return JSON.parse(fs.readFileSync(path.join(journals, f), 'utf8')).message === message; } catch { return false; } });
  fs.appendFileSync(at('seen.jsonl'), `${JSON.stringify({ journalSeen: seen, branch: flag('--branch'), base: flag('--base'), from: flag('--from') })}\n`);
  const make = () => {
    db.n += 1;
    const id = `00000000-0000-4000-8000-${String(db.n).padStart(12, '0')}`;
    const wt = at(`wt-${db.n}`);
    const added = git(project, 'worktree', 'add', '-q', '-b', name === 'hornbook-task' || mode === 'held' ? flag('--branch') : `${flag('--branch')}-${db.n}`, wt, name === 'hornbook-task' && !rest.includes('--from') ? `origin/${flag('--base')}` : flag('--from'));
    if (added.status !== 0) throw Object.assign(Error(JSON.stringify({ args, error: added.stderr })), { git: added.stderr.trim() });
    const [, target, reviewed] = message.match(/target=(\w+) reviewed=(\w+)/) ?? [];
    if (name === 'hornbook-task') {
      const baseline = git(wt, 'rev-parse', 'HEAD').stdout.trim();
      fs.mkdirSync(path.join(wt, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(wt, 'docs/change.md'), 'small change\n');
      git(wt, 'add', 'docs/change.md');
      git(wt, 'commit', '-qm', 'small change');
      const head = git(wt, 'rev-parse', 'HEAD').stdout.trim();
      const tree = git(wt, 'rev-parse', 'HEAD^{tree}').stdout.trim();
      const art = at(`arch/artifacts/runs/${id}`);
      fs.mkdirSync(path.join(art, 'reviews'), { recursive: true });
      const active = JSON.parse(fs.readFileSync(path.join(project, stateDir, 'active.json'), 'utf8'));
      fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: id, workflow: name, branch: flag('--branch'), task: message, release: active.release, lockFingerprint: active.lockFingerprint, builder: active.builder, baseline }));
      const context = message.match(/Task context: source "([^"]+)"/);
      if (context) fs.copyFileSync(context[1], path.join(art, 'task-context.json'));
      fs.writeFileSync(path.join(art, 'reviews/1.json'), JSON.stringify({ n: 1, head, tree, verdict: 'approve', findings: [] }));
      // The hand-built release's check, else the project's own check.cjs in the run's worktree.
      const checkFile = [path.join(project, stateDir, 'releases/test/check.cjs'), path.join(wt, 'check.cjs')].find((f) => fs.existsSync(f));
      const check = spawnSync(process.execPath, [checkFile], { cwd: wt, env, windowsHide: true });
      fs.writeFileSync(path.join(art, 'checks.json'), JSON.stringify([{ name: 'test', exitCode: check.status }]));
      const events = ['node_started', 'node_completed'].map(event_type => ({ workflow_run_id: id, event_type, step_name: 'review-r1', data: { attempt: { id: 'attempt-1' }, ...(event_type === 'node_completed' && { node_output: JSON.stringify({ verdict: 'approve', findings: [] }) }) } }));
      const status = check.status === 0 ? 'completed' : 'failed';
      const nodes = ['provenance', 'implement', 'verify', 'review-r1', 'final-gate'].map(nodeId => ({ nodeId, state: nodeId === 'verify' || nodeId === 'final-gate' ? status : 'completed', ...(nodeId === 'implement' && { sessionIds: ['implementation'] }), ...(nodeId === 'review-r1' && { sessionIds: ['review'], outputPreview: '{\"verdict\":\"approve\"}', execution: { attempt: { id: 'attempt-1' }, binding: { sessionOrigin: 'fresh' } } }) }));
      db.runs.push({ id, workflow_name: name, status, user_message: message });
      db.details[id] = { id, workflow_name: name, status, user_message: message, working_path: wt, checkout_baseline: { commit: baseline }, transcript_path: `${STATE.replaceAll('\\', '/')}/arch/logs/${id}.jsonl`, nodes, events };
      return id;
    }
    const art = at(`arch/artifacts/runs/${id}`);
    fs.mkdirSync(art, { recursive: true });
    // The run records the activation at its baseline, as the real provenance gate copies it from the release record.
    const active = (() => { try { return JSON.parse(fs.readFileSync(path.join(project, stateDir, 'active.json'), 'utf8')); } catch { return {}; } })();
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: id, workflow: name, task: message, release: active.release ?? 'test', lockFingerprint: active.lockFingerprint, builder: active.builder, baseline: target }));
    const states = { provenance: 'completed' };
    const forged = ['ff', 'noop', 'extra', 'tree', 'dirty'].includes(mode);
    if (mode === 'ff') git(wt, 'merge', '-q', '--ff-only', reviewed);
    if (!forged || ['extra', 'tree', 'dirty'].includes(mode)) states.merge = node(wt, 'integrate-merge', message).status === 0 ? 'completed' : 'failed';
    else states.merge = 'completed';
    if (mode === 'extra') {
      fs.writeFileSync(path.join(wt, 'extra.txt'), 'extra\n');
      git(wt, 'add', 'extra.txt');
      git(wt, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-qm', 'extra');
    }
    if (mode === 'tree') {
      fs.writeFileSync(path.join(wt, 'extra.txt'), 'extra\n');
      git(wt, 'add', 'extra.txt');
      git(wt, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '--amend', '--no-edit');
    }
    if (mode === 'dirty') fs.writeFileSync(path.join(wt, 'untracked.txt'), 'dirty\n');
    if (mode === 'forged-checks') fs.writeFileSync(path.join(art, 'checks.json'), JSON.stringify([{ name: 'test', command: 'x', exitCode: 0 }]));
    if (states.merge === 'completed') {
      states.candidate = forged || node(wt, 'integrate-candidate', message).status === 0 ? 'completed' : 'failed';
      if (mode === 'gate-fail') states.candidate = 'failed';
      if (states.candidate === 'completed') states['final-gate'] = 'completed';
    }
    const status = states['final-gate'] === 'completed' ? 'completed' : 'failed';
    const userMessage = mode === 'message' ? `${message} x` : message;
    db.runs.push({ id, workflow_name: name, status, user_message: userMessage });
    db.details[id] = {
      id, workflow_name: name, status, user_message: userMessage, working_path: wt, checkout_baseline: { commit: target },
      transcript_path: `${STATE.replaceAll('\\', '/')}/arch/logs/${id}.jsonl`,
      nodes: Object.entries(states).map(([nodeId, state]) => ({ nodeId, state })),
    };
    return id;
  };
  if (['late', 'held', 'adrift'].includes(mode)) {
    const until = (file) => { for (const deadline = Date.now() + 60_000; !fs.existsSync(at(file)) && Date.now() < deadline;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); };
    const id = `00000000-0000-4000-8000-${String(db.n + 1).padStart(12, '0')}`;
    const row = { id, workflow_name: name, status: mode === 'adrift' ? 'running' : 'pending', user_message: message };
    // The baseline is known from the start, so a reader that meets this row beside the new provenance.json accepts it.
    const detail = { ...row, checkout_baseline: { commit: message.match(/target=(\w+)/)[1] }, transcript_path: `${STATE.replaceAll('\\', '/')}/arch/logs/${id}.jsonl`, runs: [], events: [], nodes: [],
      ...(mode === 'adrift' && { metadata: { execution_owner: { host: require('node:os').hostname(), pid: readState('owner.json').pid } } }) };
    db.runs = db.runs.filter((r) => r.id !== id);
    db.runs.push(row);
    db.details[id] = detail;
    save();
    fs.writeSync(1, `log: ${STATE}/arch/logs/${id}.jsonl\n`);
    until('late.go');
    if (mode === 'held') git(project, 'fetch', '-q', 'origin', flag('--base'));
    // Read before the cut: from then on hb may put the tracking ref back.
    const tracking = git(project, 'rev-parse', `refs/remotes/origin/${flag('--base')}`).stdout.trim();
    db.runs.pop();
    try {
      make();
      if (mode === 'held') {
        fs.writeFileSync(at('cut.json'), JSON.stringify({ tracking, view: Object.values(env).find((v) => v?.endsWith('view.gitconfig')) }));
        until('end.go');
      }
    } catch (e) {
      if (!e.git) throw e;
      db.runs.push({ ...row, status: 'failed' });
      db.details[id] = { ...detail, status: 'failed', metadata: { stop_reason: { reason: 'launch_failed' }, error: `**Error:** Could not create isolated workspace (${e.git}).` } };
    }
  } else if (mode !== 'none') {
    const id = make();
    if (mode === 'two') make();
    else if (mode !== 'quiet') announcement = `log: ${STATE}/arch/logs/${id}.jsonl\n`;
  }
}
if (sub === 'run') {
  save();
  if (announcement) process.stdout.write(announcement);
}
process.exit(0);
