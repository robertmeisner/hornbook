// Stand-in `claude` and `hb` programs for the bench-replay tests (DH-1448, DH-1449): no network and no model. Not a
// test file itself; test/bench-replay-run.test.mjs, test/bench-replay-report.test.mjs and test/bench-replay-arms.test.mjs
// share it.
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './backlog-helpers.mjs';

// The stand-ins log every start and write what they see into HB_REPLAY_FIXTURE_OUT. HB_REPLAY_FIXTURE_FIX names, per arm,
// the files the attempt writes: the accepted fix, or nothing. With HB_REPLAY_FIXTURE_ALPHA set, hb apply installs the
// hb-alpha skill and records it in the throwaway's install ledger (DH-1657).
const PRELUDE = `const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const OUT = process.env.HB_REPLAY_FIXTURE_OUT;
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(OUT, 'calls.jsonl'), JSON.stringify({ prog: PROG, cwd: process.cwd(), argv }) + '\\n');
const git = (...args) => execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8', windowsHide: true }).trim();
const fix = () => JSON.parse(process.env.HB_REPLAY_FIXTURE_FIX ?? '{}')[PROG === 'claude' ? 'direct' : 'harness'] ?? {};
const start = () => fs.writeFileSync(path.join(OUT, PROG + '-start.json'), JSON.stringify({ head: git('rev-parse', 'HEAD'),
  files: Object.fromEntries(JSON.parse(process.env.HB_REPLAY_FIXTURE_HELD).map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null])) }));
const write = (files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); } };
`;
const CLAUDE = `
start();
fs.writeFileSync(path.join(OUT, 'claude-prompt.txt'), argv.at(-1));
write(fix());
const session = '11111111-1111-4111-8111-111111111111';
process.stdout.write([{ type: 'system', session_id: session }, { type: 'result', session_id: session, total_cost_usd: 0.25, usage: { input_tokens: 10, output_tokens: 5 } }].map((e) => JSON.stringify(e)).join('\\n') + '\\n');
`;
const HB = `
const cwd = process.cwd();
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const stateFile = path.join(cwd, '.fixture-hb.json');
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { runs: 0 };
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
// The project's own state folder: the fixture project keeps the old name.
const stateDir = path.join(cwd, fs.existsSync(path.join(cwd, '.harness')) ? '.harness' : '.hornbook');
const [cmd, sub] = argv;
if (cmd === 'init') {
  start();
  const bare = cwd + '-origin.git';
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { windowsHide: true });
  git('remote', 'add', 'origin', bare);
  git('push', '-q', '-u', 'origin', 'main');
  fs.writeFileSync(path.join(cwd, '.git', 'info', 'exclude'), '.fixture-hb.json\\nbacklog/\\nruns/\\n');
  out({ manifest: 'kept' });
} else if (cmd === 'apply') {
  if (process.env.HB_REPLAY_FIXTURE_ALPHA) {
    const rel = '.claude/skills/hb-alpha/SKILL.md';
    write({ [rel]: process.env.HB_REPLAY_FIXTURE_ALPHA });
    const hash = require('node:crypto').createHash('sha256').update(process.env.HB_REPLAY_FIXTURE_ALPHA).digest('hex');
    write({ [path.join(stateDir, 'ledger.json')]: JSON.stringify({ files: { [rel]: hash }, preexisting: {}, reused: {} }) });
  }
  out({ setup: { ignored: [], release: null } });
}
else if (cmd === 'task' && sub === 'new') {
  fs.mkdirSync(path.join(cwd, 'backlog', 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'backlog', 'tasks', 'bx-1.md'), '## Description\\n\\n<!-- SECTION:DESCRIPTION:BEGIN -->\\n<!-- SECTION:DESCRIPTION:END -->\\n');
  out({ id: 'BX-1' });
} else if (cmd === 'task' && sub === 'show') out({ id: argv[2], file: 'tasks/bx-1.md' });
else if (cmd === 'task') out({ ok: true });
else if (cmd === 'run' && sub === '--wait') out({ run: argv[2], verdict: 'passed' });
else if (cmd === 'run') {
  const run = 'run-' + ++state.runs;
  save();
  const record = { run, workflow: sub, costUsd: 0.5, tokens: { nodes: [] } };
  if (sub === 'hornbook-groom') {
    fs.copyFileSync(path.join(cwd, 'backlog', 'tasks', 'bx-1.md'), path.join(OUT, 'hb-task.md'));
    // What this arm's first run sees, keyed by its folder (<instance>/<arm>), since <prog>-start.json holds the last arm only.
    // trusted: the Claude folders of HB_REPLAY_FIXTURE_TRUST whose .claude.json trusts this folder while the arm runs (DH-1962).
    const real = fs.realpathSync(cwd);
    const trusts = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8')).projects?.[real]?.hasTrustDialogAccepted === true; } catch { return false; } };
    const trusted = JSON.parse(process.env.HB_REPLAY_FIXTURE_TRUST ?? '[]').filter(trusts);
    fs.writeFileSync(path.join(OUT, 'run-' + path.basename(path.dirname(cwd)) + '-' + path.basename(cwd) + '.json'), JSON.stringify({ files: git('ls-files').split('\\n'), trusted }));
  }
  if (sub === 'hornbook-task') {
    git('checkout', '-q', '-B', 'hb/task/BX-1', 'main');
    const files = fix();
    write(files);
    if (Object.keys(files).length) { git('add', '--', ...Object.keys(files)); git('commit', '-qm', 'fixture build'); }
    Object.assign(record, { costUsd: 1.25, tokens: { nodes: [
      { node: 'implement', use: 'reported' }, { node: 'review-r1', use: 'reported' }, { node: 'fix-r2', use: 'reported' },
      { node: 'review-r2', use: 'unknown' }, { node: 'review-r1.child', includedIn: 'review-r1', use: 'reported' },
    ] } });
  }
  if (sub === 'hornbook-integrate') {
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'fixture integrate', 'hb/task/BX-1');
    git('push', '-q', 'origin', 'main');
    record.costUsd = 0.25;
  }
  const dir = path.join(cwd, 'runs', run);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-record.json'), JSON.stringify(record));
  fs.mkdirSync(stateDir, { recursive: true });
  fs.appendFileSync(path.join(stateDir, 'runs.jsonl'), JSON.stringify({ run, artifacts: dir }) + '\\n');
  out({ run });
} else { process.stderr.write('fixture hb: unknown ' + argv.join(' ') + '\\n'); process.exit(1); }
`;
// A folder holding the two stand-ins, made once per test process.
let bin;
export const standInBin = () => bin ??= (() => {
  const dir = path.join(tmp(), 'bin');
  fs.mkdirSync(dir);
  for (const [name, body] of Object.entries({ claude: CLAUDE, hb: HB })) {
    fs.writeFileSync(path.join(dir, name), `#!/usr/bin/env node\n'use strict';\nconst PROG = ${JSON.stringify(name)};\n${PRELUDE}${body}`);
    fs.chmodSync(path.join(dir, name), 0o755);
  }
  return dir;
})();
