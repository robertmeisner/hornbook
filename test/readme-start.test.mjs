// README's first section is what an agent given only the repository's name reads first. Every hb command and option
// it names must exist, so the section cannot fall behind the CLI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runSync } from '../components/backlog/task.mjs';
import { usageBlock } from '../src/guide.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const readme = fs.readFileSync(path.join(REPO, 'docs/readme-reference.md'), 'utf8');
const hbUsage = usageBlock(fs.readFileSync(path.join(REPO, 'bin/hb.mjs'), 'utf8'));
const taskUsage = runSync(['--help'], { project: REPO }).stdout;
const hbCommands = new Set([...hbUsage.matchAll(/^ {2}([a-z]+)\b/gm)].map((m) => m[1]));

test('README opens with the start-here section, in the order a new agent needs it', () => {
  assert.match(readme, /^# Hornbook\n\n## Start here\n/);
  const section = readme.split('## Start here\n')[1].split('\n## ')[0];
  // Everything the person answers comes first, in one step, before the first command that needs it: the three questions,
  // then the one message with the defaults, the agent's own name (hb apply --as) among them.
  const order = ['node --version', 'Under what name do you accept the work?', 'I work under the name `claude:coordinator`',
    'npm install -g', 'hb init', 'hb apply', 'git add -f -- .hornbook/releases', 'hb task role-default owner=', 'hb doctor --pointer >> AGENTS.md', 'git push',
    'hb task new', 'hb task goal-fit', 'hb deliver', 'hb build --bump patch', 'hb sync', 'hb doctor', 'hb start', 'hb brief'];
  // The last three are found in their own steps: the final check, then every session's first commands (hb start first,
  // which marks the agent session as knowing this hb and release).
  const from = { 'hb doctor': '**Verify.**', 'hb brief': '**Every session.**', 'hb start': '**Every session.**' };
  const at = order.map((s) => section.indexOf(s, from[s] ? section.indexOf(from[s]) : 0));
  assert.ok(at.every((i) => i >= 0), order.filter((_, i) => at[i] < 0).join(', '));
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'steps in order');
});

test('the setup asks three questions and proposes the rest in one message, before anything is installed', () => {
  const section = readme.split('## Start here\n')[1].split('\n## ')[0];
  const setup = section.match(/^2\. [\s\S]*?(?=^3\. )/m)[0];
  assert.deepEqual(setup.match(/[^".?]*\?/g), ['In one sentence, what is this project for?', 'What should get better first?', 'Under what name do you accept the work?']);
  const message = setup.match(/^ +> (.+)$/m)?.[1] ?? '';
  for (const [what, text] of Object.entries({
    'hb for the whole computer': /installed once for this whole computer/,
    'the agent\'s own name': /under the name `claude:coordinator`/,
    'the tool that is signed in': /AI steps run on <Claude Code or Codex>, which I found signed in/,
    'the merge': /hb merges finished work into `<branch>` by itself, without a pull request/,
    'when to correct the branch': /goes live by itself or takes changes only by pull request/,
    'the short route is off': /shorter, cheaper route [^.]*stays off/,
    'a yes or a correction': /Say yes, or tell me what to change/,
    'nothing before the yes': /install nothing and push nothing/,
  })) assert.match(message, text, what);
  assert.ok(section.indexOf(message) < section.search(/npm install|git clone|hb init/), 'the message comes before the first command that changes something');
  // What depends on a case is asked only there, and the first AI run always needs a yes.
  for (const words of ['Others can read your Git remote', 'You have unfinished work in this folder', 'My push takes these commits of yours along', 'Git does not ignore <file>',
    'starts the first AI run: agents refine the task on <tool and model>']) assert.ok(section.indexOf(words) > section.indexOf(message), words);
  assert.match(section, /May I start it\?/);
});

test('every hb command and option the start-here section names exists', () => {
  const section = readme.split('## Start here\n')[1].split('\n## ')[0];
  const spans = [...section.matchAll(/`(hb [^`]+)`/g)].map((m) => m[1]).filter((s) => !s.split(' ')[1].startsWith('<'));
  assert.ok(spans.length >= 8, spans.join(' | '));
  for (const span of spans) {
    const [, sub, third] = span.split(' ');
    const options = span.match(/--[a-z][a-z-]*/g) ?? [];
    if (sub === 'task') {
      assert.match(taskUsage, new RegExp(`(?:^ {2}|\\| )${third}(?: |$)`, 'm'), span);
      for (const o of options) assert.ok(taskUsage.includes(o) || hbUsage.includes(o), `${span}: ${o}`);
    } else {
      if (!sub.startsWith('--')) assert.ok(hbCommands.has(sub), `${span}: hb ${sub}`);
      for (const o of options) assert.ok(hbUsage.includes(o), `${span}: ${o}`);
    }
  }
});
