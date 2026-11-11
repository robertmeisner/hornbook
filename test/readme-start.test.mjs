// README's first section is what an agent given only the repository's name reads first. Every hb command and option
// it names must exist, so the section cannot fall behind the CLI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runSync } from '../components/backlog/task.mjs';
import { usageBlock } from '../src/guide.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const readme = fs.readFileSync(path.join(REPO, 'README.md'), 'utf8');
const hbUsage = usageBlock(fs.readFileSync(path.join(REPO, 'bin/hb.mjs'), 'utf8'));
const taskUsage = runSync(['--help'], { project: REPO }).stdout;
const hbCommands = new Set([...hbUsage.matchAll(/^ {2}([a-z]+)\b/gm)].map((m) => m[1]));

test('README opens with the start-here section, in the order a new agent needs it', () => {
  assert.match(readme, /^# Hornbook\n\n## Start here\n/);
  const section = readme.split('## Start here\n')[1].split('\n## ')[0];
  const order = ['node --version', 'npm install -g', 'hb init', 'hb apply', 'git add -f -- .harness/releases', 'hb doctor --pointer >> AGENTS.md', 'git push', 'hb task role-default', 'hb build --bump patch', 'hb sync', 'hb doctor', 'hb start', 'hb brief'];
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
