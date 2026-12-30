// hb intake github: the open issues that carry a label, read once through gh and filed through hb task intake.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { taskScript } from './task-branch.mjs';
import { run } from './util.mjs';

const GH_ARGS = (label) => ['issue', 'list', '--label', label, '--state', 'open', '--limit', '100', '--json', 'number,title,body,url'];

// gh and task are seams for tests: gh(args) returns { ok, status, stdout, stderr, error }, task(project, args) the parsed JSON.
export function intakeGithub(project, { label, actor }, {
  gh = (args) => run('gh', args, { cwd: project, allowFail: true }),
  task = taskScript,
} = {}) {
  if (typeof label !== 'string' || !label || /[\r\n]/.test(label) || label.length > 50 || label.startsWith('-')) {
    throw new Error('intake github: --label needs a label of 1 to 50 characters, on one line, not starting with -');
  }
  if (!actor) throw new Error('intake github: name the actor with --as <host:name>');
  const res = gh(GH_ARGS(label));
  if (res.error || !res.ok) throw new Error(`intake github: gh issue list failed: ${(res.error?.message ?? res.stderr ?? '').trim() || `exited ${res.status}`}`);
  let issues;
  try { issues = JSON.parse(res.stdout); } catch { issues = null; }
  if (!Array.isArray(issues)) throw new Error('intake github: gh issue list printed no JSON array of issues');
  const events = [...issues].sort((a, b) => a.number - b.number)
    .map((i) => ({ source: i.url, title: `Issue #${i.number}: ${i.title}`, body: i.body ?? '' }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-intake-'));
  try {
    const file = path.join(dir, 'events.json');
    fs.writeFileSync(file, JSON.stringify(events));
    return { read: issues.length, ...task(project, ['intake', '--events', file, '--json', '--as', actor]) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
