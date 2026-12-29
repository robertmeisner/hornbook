// DH-2841: what the help of hb says, in one light file, so a changed help text starts no test file with slow setup. A case
// that reads `hb --help`, `hb <command> --help` or `hb help ...` belongs here, whichever command it is about.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { usageBlock } from '../src/guide.mjs';
import { EXAMPLE, HELP, WAKE_HELP } from '../src/help-text.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
const start = (args, env = process.env) => spawnSync(process.execPath, [HB, ...args], { cwd: TEST_TMP, encoding: 'utf8', env, windowsHide: true });
// Each question is asked of hb once; every case reads that answer.
const answers = new Map();
const hb = (...args) => {
  const key = args.join(' ');
  if (!answers.has(key)) answers.set(key, start(args));
  return answers.get(key);
};

test('run help describes the stored verdict and possible task note', () => {
  const help = hb('run', '--help');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /not reverified or re-recorded/);
  assert.match(help.stdout, /may note a pending or changed build record on the task/);
  assert.match(help.stdout, /--reverify verifies it again/);
  assert.doesNotMatch(help.stdout, /nothing is written/);
});

test('hb --help and hb run --help name the message file option', () => {
  assert.match(hb('--help').stdout, /run <workflow> --message-file <path>/);
  assert.match(hb('run', '--help').stdout, /--message-file path/);
});

test('hb release --help prints its usage', () => {
  const help = hb('release', '--help');
  assert.equal(help.status, 0);
  assert.match(`${help.stdout}${help.stderr}`, /^usage: hb release .*--accept-release-commands/m);
});

test('the CLI exposes admission only for delivery', () => {
  const usage = hb('--help');
  assert.equal(usage.status, 0, usage.stderr);
  assert.match(usage.stdout, /--admission/);
  assert.match(usage.stdout, /Admission defaults to auto below parallel\.max/);
  assert.match(usage.stdout, /hb task set admission declared/);
  const help = hb('help', 'deliver');
  assert.match(help.stdout, /admission defaults to auto below parallel\.max/);
  assert.match(help.stdout, /hb task set admission declared/);
  const other = hb('version', '--admission', 'basis');
  assert.equal(other.status, 1);
  assert.match(other.stderr, /--admission applies only to hb deliver/);
  assert.match(usage.stdout, /deliver <task> --as host:name \[--admission text\] \[--digest sha256\] \[--profile <id>\]/);
  const digest = hb('version', '--digest', 'a'.repeat(64));
  assert.equal(digest.status, 1);
  assert.match(digest.stderr, /--digest applies only to hb deliver and hb run --check/);
});

test('hb help deliver names the options hb deliver takes', () => {
  assert.match(hb('help', 'deliver').stdout, /^usage: hb deliver <task> --as host:name \[--admission text\] \[--digest sha256\] \[--profile <id>\]/m);
});

test('hb promote without a task or --to exits 2 with the usage; it is in hb --help and has its own help', () => {
  for (const args of [['promote', '--to', 'main'], ['promote', 'DH-1']]) {
    const res = hb(...args);
    assert.equal(res.status, 2, args.join(' '));
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'hb: usage: hb promote <task>... --to <branch>\n');
  }
  const all = hb('--help');
  assert.equal(all.status, 0);
  assert.match(all.stdout, /^ {2}promote <task>\.\.\. --to <branch> /m);
  const one = hb('promote', '--help');
  assert.equal(one.status, 0);
  assert.match(one.stdout, /^usage: hb promote <task>\.\.\. --to <branch>$/m);
  assert.match(one.stdout, /^example: hb promote APP-3 APP-4 --to main$/m);
});

test('help refuses a person\'s name in an agent session before any writes', () => {
  // A process tree under a fake /proc: hb was started by a shell that Claude Code started (as in person-name.test.mjs).
  const proc = path.join(TEST_TMP, 'proc');
  for (const [pid, ppid, argv] of [[300, 200, ['bash', '-c', 'hb x']], [200, 1, ['claude']]]) {
    fs.mkdirSync(path.join(proc, String(pid)), { recursive: true });
    fs.writeFileSync(path.join(proc, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(proc, String(pid), 'stat'), `${pid} (${argv[0]}) S ${ppid} ${'0 '.repeat(17)}777 0 0\n`);
  }
  const fresh = path.join(TEST_TMP, 'fresh');
  fs.mkdirSync(fresh);
  for (const word of ['--help', 'help']) {
    const result = start([word, '--project', fresh, '--as', 'human:pat'], { ...process.env, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: proc, HB_PROC_START: '300' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /^hb: an agent session cannot act under a person's name; show the person this line to type: (.*)$/m);
    assert.deepEqual(fs.readdirSync(fresh), []);
  }
});

test('hb help <command> prints the usage and one example of every command, and hb help task <command> one backlog command', () => {
  const usage = usageBlock(fs.readFileSync(HB, 'utf8'));
  const commands = new Set(Array.from(usage.matchAll(/^  ([a-z][a-z0-9-]*)(?=[,\s]|$)/gm), m => m[1]));
  for (const name of ['start', 'help', 'bench', 'bench-replay', 'run', 'lane']) assert.ok(commands.has(name), name);

  // One branch of bin/hb.mjs prints every command's help from these two lists, so the lists are checked here and hb starts
  // only for the commands whose own text is checked below.
  assert.deepEqual(Object.keys(HELP).sort(), [...commands].sort());
  assert.deepEqual(Object.keys(EXAMPLE).sort(), [...commands].sort());
  for (const command of commands) {
    assert.equal(/^hb (\S+)/.exec(HELP[command])?.[1], command);
    assert.match(EXAMPLE[command], /^hb [^\n]*$/, command);
  }
  const help = new Map();
  for (const command of ['run', 'lane', 'events']) {
    const res = hb('help', command);
    assert.equal(res.status, 0, command);
    assert.ok(res.stdout.startsWith(`usage: ${HELP[command]}\n`), res.stdout);
    assert.ok(res.stdout.endsWith(`\nexample: ${EXAMPLE[command]}\n`), res.stdout);
    help.set(command, res.stdout);
  }
  assert.ok(help.get('events').includes(WAKE_HELP));
  // What only the usage text held: the integration, adjudication and recheck forms of run, and who may run them.
  const runHelp = help.get('run');
  assert.match(runHelp, /^  run hornbook-adjudicate --task ID \[--subject task\|code\] --as host:name\r?$/m);
  assert.match(runHelp, /^  run hornbook-recheck --task ID --subject task\|code \[--head SHA\] --as host:name\r?$/m);
  for (const s of [
    'hornbook-integrate --task ID',
    'run hornbook-adjudicate --task ID [--subject task|code] --as host:name',
    'run hornbook-recheck --task ID --subject task|code [--head SHA] --as host:name',
    '--recover-launch',
    '--reconcile | --close',
    "Only the\n    task's coordinator or PO may launch and finish it",
  ]) assert.ok(runHelp.includes(s), s);
  assert.match(help.get('lane'), /Only the coordinator or PO of every task may land/);
  // The task script as a project has it; its help needs no ledger.
  const project = path.join(TEST_TMP, 'project');
  const script = path.join(project, '.harness/bin/task.mjs');
  fs.cpSync(path.join(ROOT, 'components/backlog'), path.dirname(script), { recursive: true });
  const claim = hb('help', 'task', 'claim', '--project', project);
  assert.equal(claim.status, 0, claim.stderr);
  assert.match(claim.stdout, /^usage: hb task <command>\n {2}claim <id> \|[^\n]*\nexample: hb task claim APP-3 --as codex:worker-1\n/);
  const save = hb('help', 'task', 'save', '--project', project);
  assert.equal(save.status, 0, save.stderr);
  assert.match(save.stdout, /Open Questions and Implementation Notes are edited and saved without a new task version/);
  const all = spawnSync(process.execPath, [script, 'help'], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(all.status, 0);
  assert.match(all.stdout, /^usage: task\.mjs/);
});
