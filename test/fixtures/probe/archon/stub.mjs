#!/usr/bin/env node
// A stand-in Archon for the offline probe tests, named by HB_TEST_ARCHON. It answers the commands the four free
// probes run with the text of the installed 0.13.2, keeps one state file in ARCHON_HOME, and never calls a model.
// Like Archon 0.18.0, `workflow run` refuses a workflow whose YAML names a provider ARCHON_HOME has not installed,
// and the ignored-keys dry run echoes the step's script text in its JSON trace.
// HB_TEST_ARCHON_CANCEL makes it speak the forms of the installed 0.20.2 for the cancel probe instead, and names its
// answer to the cancel of a running run: stopped, refusal, error or ignored (a success that leaves the run going).
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const home = process.env.ARCHON_HOME;
if (!home) {
  process.stderr.write('stub archon: ARCHON_HOME is not set\n');
  process.exit(3);
}
const stateFile = path.join(home, 'stub-state.json');
const state = (() => {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return { next: 1, runs: [] }; }
})();
const save = () => {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state));
};
const cancelAnswer = process.env.HB_TEST_ARCHON_CANCEL;
// Only the process that runs the workflow writes the state file, so the 0.20 listings and the cancel keep their own.
const listingsFile = path.join(home, 'stub-listings');
const cancelledFile = path.join(home, 'stub-cancelled');
const PENDING_LISTINGS = 2;
const listings = () => (fs.existsSync(listingsFile) ? fs.statSync(listingsFile).size : 0);
const out = (line) => process.stdout.write(`${line}\n`);
const err = (line) => process.stderr.write(`${line}\n`);

if (args[0] === '--version') {
  out(`archon ${cancelAnswer ? '0.20.2' : '0.13.2'}-stub`);
  process.exit(0);
}

const json = (data, code) => {
  out(JSON.stringify(data, null, 2));
  process.exit(code);
};
const flag = (name) => args[args.indexOf(name) + 1];

if (cancelAnswer && args[0] === 'project' && args[1] === 'add' && args.includes('--path') && args.includes('--json')) {
  json({ ok: true, project: { id: 'stub-project', name: 'repo', kind: 'repo', key: '_local/repo', path: flag('--path'), baseBranch: null }, registered: true }, 0);
}
if (cancelAnswer && args[0] === 'workflow' && args[1] === 'run' && !(args.includes('--workflow') && flag('--project') === 'stub-project')) {
  err(`stub archon: 0.20 needs --workflow and the registered --project: ${args.join(' ')}`);
  process.exit(2);
}

if (args[0] === 'validate' && args[1] === 'workflows') {
  const root = path.join(process.cwd(), '.archon', 'workflows');
  const yamls = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name.endsWith('.yaml')) yamls.push(file);
    }
  };
  walk(root);
  if (yamls.length === 0) {
    err("Error: No default provider: set 'defaultAssistant' in the Archon settings or name a provider in the workflow");
    process.exit(1);
  }
  const text = yamls.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  if (/context:\s*\{\s*resume:/.test(text)) {
    err("Error: 'context.resume' is only supported on command and prompt nodes");
    process.exit(1);
  }
  out(`ok: ${yamls.length} workflow(s)`);
  process.exit(0);
}

if (args[0] === 'workflow' && args[1] === 'run') {
  const name = cancelAnswer ? flag('--workflow') : args[2];
  const yaml = path.join(process.cwd(), '.archon', 'workflows', 'probe', name, `${name}.yaml`);
  const source = fs.existsSync(yaml) ? fs.readFileSync(yaml, 'utf8') : '';
  const provider = source.match(/^provider:\s*(\S+)/m)?.[1];
  if (provider && !fs.existsSync(path.join(home, 'plugins', `archon-provider-${provider}`))) {
    const error = `Workflow '${name}' failed to load: Provider '${provider}' is not installed. Add it with: archon provider add ${provider}\n\nFix the YAML file and try again.`;
    if (args.includes('--json')) out(JSON.stringify({ ok: false, error }, null, 2));
    else err(`Error: ${error}`);
    process.exit(1);
  }
  if (name === 'probe-ignored-keys') {
    err("warning: the node sets env, baseUrl and apiKey; Archon ignores all three and passes only provider and model to a step");
    const base = process.env.ANTHROPIC_BASE_URL;
    // Like Archon 0.18.0's --json dry run, the trace echoes the step's script text beside its output.
    const script = source.match(/bash: \|\n([\s\S]*?)\n {4}\S/)?.[1] ?? '';
    out(JSON.stringify({ workflow: name, outcome: 'completed', trace: [{ nodeId: 'echo', nodeType: 'bash', resolvedText: script, output: base ? `ANTHROPIC_BASE_URL=${base}\n` : '' }] }, null, 2));
    process.exit(0);
  }
  if (name === 'probe-cancel') {
    const id = `stub-run-${state.next}`;
    state.next += 1;
    state.runs.push({ id, workflow_name: name, status: 'running' });
    save();
    out(`started ${id}`);
    setInterval(() => {}, 1000);
  } else {
    err(`stub archon: no fixture workflow named ${name}`);
    process.exit(2);
  }
} else if (args[0] === 'workflow' && args[1] === 'runs') {
  if (cancelAnswer && state.runs.length) {
    const status = fs.existsSync(cancelledFile) ? 'cancelled' : listings() < PENDING_LISTINGS ? 'pending' : 'running';
    fs.appendFileSync(listingsFile, '.');
    json({ runs: state.runs.map((run) => ({ ...run, status })) }, 0);
  }
  out(JSON.stringify({ runs: state.runs }));
  process.exit(0);
} else if (cancelAnswer && args[0] === 'workflow' && args[1] === 'cancel') {
  const run = args.includes('--json') && state.runs.find((r) => r.id === flag('--run'));
  if (!run) json({ ok: false, refusal: { code: 'unknown_run', message: `No run has id '${flag('--run')}'.` } }, 2);
  // The run counts as running only after a listing has said so.
  if (listings() <= PENDING_LISTINGS) json({ ok: false, refusal: { code: 'starting', message: 'The run is still starting.' } }, 2);
  if (cancelAnswer === 'refusal') json({ ok: false, refusal: { code: 'cannot_stop', message: 'The run cannot be stopped.' } }, 2);
  if (cancelAnswer === 'error') json({ ok: false, error: 'database disk image is malformed' }, 1);
  if (cancelAnswer === 'stopped') fs.writeFileSync(cancelledFile, run.id);
  json({ ok: true, runs: [{ runId: run.id, workflowName: run.workflow_name, cleanupWarnings: [], stop: 'stopped', pid: 1 }] }, 0);
} else if (args[0] === 'workflow' && args[1] === 'cancel') {
  const run = state.runs.find((r) => r.id === args[2]);
  if (!run) {
    err(`Error: no run ${args[2]}`);
    process.exit(1);
  }
  err('Error: cannot be stopped from here: the run belongs to another process');
  process.exit(1);
} else {
  err(`stub archon: unsupported command ${args.join(' ')}`);
  process.exit(2);
}
