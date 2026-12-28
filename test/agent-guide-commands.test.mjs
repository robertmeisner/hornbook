// The agent guide is the first thing an agent in a project reads: every command it names must exist in the usage
// text of hb or of the task script, unless the guide names it conditionally ("where `hb x` exists").
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runSync } from '../components/backlog/task.mjs';
import { usageBlock } from '../src/guide.mjs';
import { guideText } from './guide-text.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const guide = fs.readFileSync(path.join(REPO, 'docs/agent-guide.md'), 'utf8');
const hbUsage = usageBlock(fs.readFileSync(path.join(REPO, 'bin/hb.mjs'), 'utf8'));
const taskUsage = runSync(['--help'], { project: REPO }).stdout;

// Commands named in code spans, without those the sentence makes conditional.
const named = (pattern) => [...new Set([...guide.matchAll(pattern)]
  .filter((m) => !/\bwhere $/i.test(guide.slice(Math.max(0, m.index - 6), m.index))).map((m) => m[1]))];

test('every hb task subcommand the agent guide names is in the task script usage', () => {
  // `hb task help` is how the usage is printed, so it is not a line of it.
  const subs = named(/`hb task ([a-z][a-z-]*)/g).filter((s) => s !== 'help');
  assert.ok(subs.includes('claim') && subs.includes('refresh'), subs.join(', '));
  for (const s of subs) assert.match(taskUsage, new RegExp(`(?:^  |\\| )${s}(?: |$)`, 'm'), `hb task ${s}`);
});

test('every hb command the agent guide names is in the hb usage, with the flags the route depends on', () => {
  const commands = named(/`hb ([a-z][a-z-]*)/g);
  assert.ok(commands.includes('deliver') && commands.includes('brief'), commands.join(', '));
  for (const c of commands) assert.match(hbUsage, new RegExp(`^  ${c}(?: |$)`, 'm'), `hb ${c}`);
  assert.match(hbUsage, /^  deliver <task> --as host:name \[--admission text\]/m);
  assert.match(hbUsage, /^  run --wait <run-id> --as host:name/m);
});

// The first-run route in the README must not fail in an empty folder or commit a path from the person's machine.
const readme = fs.readFileSync(path.join(REPO, 'docs/readme-reference.md'), 'utf8');
const guideDoc = guideText();

test('the README route runs git init before hb init, and the first commit works in an empty folder', () => {
  const step = readme.split('\n').find((l) => l.startsWith('   - `git init` unless'));
  assert.ok(step && step.indexOf('`git init`') < step.indexOf('`hb init`') && /refuses outside a git work tree/.test(step));
  assert.match(readme, /git commit -m "First commit"\s+# in an empty folder, create a file first/);
  const start = readme.split('## Start here')[1].split('## ')[0];
  const add = readme.split('## Add it to a project')[1].split('## ')[0];
  assert.match(start, /`git push --set-upstream origin main`/);
  assert.match(add, /^git push --set-upstream origin main$/m);
  for (const section of [start, add]) assert.doesNotMatch(section, /git push --set-upstream \S+ HEAD/);
});

test('the README per-project install pins a published version in the git form and says to read package.json before it is staged', () => {
  const step = readme.split('\n').find((l) => l.startsWith('   - *Per project*'));
  assert.match(step, /npm install --save-dev git\+<its URL>#v<x\.y\.z>/);
  assert.doesNotMatch(step, /#<commit>/);
  assert.match(step, /read `package\.json` before you stage it/);
});

// DH-2656: `git add -A` in the setup pushed a person's unfinished change and an unignored `.env`.
test('no setup text tells anyone to stage a whole folder', () => {
  const files = ['README.md', 'docs/readme-reference.md', 'docs/guide/getting-started.md', 'docs/cold-start.md', 'components/authoring/hb-archon/SKILL.md'];
  const found = files.flatMap((file) => [...fs.readFileSync(path.join(REPO, file), 'utf8').matchAll(/git add ([^`\n;&|#]*)/g)]
    .map(([command, args]) => ({ command, args: args.trim().split(/\s+/) }))
    .filter(({ args }) => args.some((a) => ['-A', '--all', '.'].includes(a)) && !args.some((a) => a.startsWith('--pathspec-from-file') || !/^(?:-|\.$)/.test(a)))
    .map(({ command }) => `${file}: ${command.trim()}`));
  assert.deepEqual(found, []);
});

test('the first setup stops in a subfolder, offers a private remote before hb apply, commits by name and asks before the first AI run', () => {
  const start = fs.readFileSync(path.join(REPO, 'docs/readme-reference.md'), 'utf8').split('## Start here\n')[1].split('\n## ')[0];
  const at = (text) => { const i = start.indexOf(text); assert.ok(i >= 0, text); return i; };
  assert.ok(at('`git rev-parse --show-prefix`') < at('`hb init`'), 'the top folder is checked before hb init');
  assert.ok(at('`workflowRemote`') < at('- `hb apply --as'), 'the private remote is offered before hb apply');
  assert.ok(at('git push --set-upstream hb-private') > at('- `hb apply --as'), 'the push of the setup has a private form');
  assert.ok(!start.includes('git restore --staged'), 'nobody is told to take staged work of the person out of the index');
  const commits = [...start.matchAll(/`(git commit [^`]*)`/g)].map((m) => m[1]);
  assert.ok(commits.length >= 3, commits.join(' | '));
  assert.deepEqual(commits.filter((c) => !/ -- \S| --pathspec-from-file=/.test(c)), [], 'every commit names its files');
  assert.ok(at('May I start it?') < at('`hb deliver <id>'), 'the person is asked before the first AI run');
});

test('the guide says a preflight run ends with the hb brief hint', () => {
  assert.ok(!guideDoc.includes('`--preflight` ends with an `unmet:` line'));
  assert.match(guideDoc, /last line is the `hb brief` hint/);
  const bullet = guideDoc.split('\n').find((l) => l.startsWith('- **Launch checks.**'));
  assert.match(bullet, /missing integration branch for `hornbook-groom` or `hornbook-task` ends with the `hb brief` hint/);
  assert.match(bullet, /Early argument or recheck-target validation errors can instead end with the `unmet:` line/);
  assert.match(bullet, /launch checks pass, the last line is `launch checks: /);
});
