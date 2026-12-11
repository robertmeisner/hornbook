#!/usr/bin/env node
// A stand-in Archon for the offline probe tests, named by HB_TEST_ARCHON. It answers the commands the four free
// probes run with the text of the installed 0.13.2, keeps one state file in ARCHON_HOME, and never calls a model.
// Like Archon 0.18.0, `workflow run` refuses a workflow whose YAML names a provider ARCHON_HOME has not installed,
// and the ignored-keys dry run echoes the step's script text in its JSON trace.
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
const out = (line) => process.stdout.write(`${line}\n`);
const err = (line) => process.stderr.write(`${line}\n`);

if (args[0] === '--version') {
  out('archon 0.13.2-stub');
  process.exit(0);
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
  const name = args[2];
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
  out(JSON.stringify({ runs: state.runs }));
  process.exit(0);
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
