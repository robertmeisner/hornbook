// DH-1693: a stand-in Archon for tests with more than one Archon home. It is this process's Node executable placed under
// tools/archon (stand-in-binary.mjs) with a --require shim: `workflow runs` prints the `runs.json` of the ARCHON_HOME it
// runs under (an empty list when there is none), so each fixture home has a run list of its own; `workflow get` prints
// `detail.json` from the state folder, `workflow run` names `run` in its log line, and every other call ends empty.
import fs from 'node:fs';
import path from 'node:path';

// Writes the shim into `state` and returns the NODE_OPTIONS value that loads it.
export function homesShim(state, { run = '' } = {}) {
  fs.mkdirSync(state, { recursive: true });
  const shim = path.join(state, 'shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const read = (f, d) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : d);
  const sub = process.argv[2];
  if (path.basename(process.argv[1] ?? '') === 'project') fs.writeSync(1, '{"projects":[]}');
  else if (sub === 'runs') fs.writeSync(1, read(path.join(process.env.ARCHON_HOME, 'runs.json'), '{"runs":[]}'));
  else if (sub === 'get') fs.writeSync(1, read(path.join(${JSON.stringify(state)}, 'detail.json'), '{}'));
  else if (sub === 'run') fs.writeSync(1, 'run log logs/${run}.jsonl\\n');
  else fs.writeSync(1, '{"runs":[]}');
  process.exit(0);
}
`);
  return `--require="${shim.replaceAll('\\', '/')}"`;
}

// Sets an environment variable for one test and puts the old value back after it.
export function setEnv(t, key, value) {
  const prior = process.env[key];
  process.env[key] = value;
  t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
}

// Writes one fixture home's run list.
export function homeRuns(home, runs) {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ runs, total: runs.length }));
}
