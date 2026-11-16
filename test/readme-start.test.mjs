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
  // Everything the person answers comes first, in one step, before the first command that needs it: the install mode,
  // the agent's own name (hb apply --as), the owner, and Codex or Claude Code only.
  const order = ['node --version', 'What name should I use for myself', 'Under what name do you accept the work?', 'Should the AI steps run on Claude Code only, or on Codex too?',
    'npm install -g', 'hb init', 'hb apply', 'git add -f -- .harness/releases', 'hb task role-default owner=', 'hb doctor --pointer >> AGENTS.md', 'git push',
    'hb task new', 'hb task goal-fit', 'hb run harness-groom', 'hb build --bump patch', 'hb sync', 'hb doctor', 'hb start', 'hb brief'];
  // The last three are found in their own steps: the final check, then every session's first commands (hb start first,
  // which marks the agent session as knowing this hb and release).
  const from = { 'hb doctor': '**Verify.**', 'hb brief': '**Every session.**', 'hb start': '**Every session.**' };
  const at = order.map((s) => section.indexOf(s, from[s] ? section.indexOf(from[s]) : 0));
  assert.ok(at.every((i) => i >= 0), order.filter((_, i) => at[i] < 0).join(', '));
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'steps in order');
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
