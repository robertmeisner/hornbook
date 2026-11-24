// The privacy check for a queued suggestion: its text may be published only when it names nothing private.
// Pure apart from one `git remote get-url origin`, whose failure is ignored. Returns rule names, never the text found.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { manifestPath, STATE_DIRS, WORKFLOW_LAYOUT, OLD_WORKFLOW_LAYOUT } from './names.mjs';
import { readJson } from './util.mjs';

const HARNESS_PATHS = [`${WORKFLOW_LAYOUT.installed}/`, `${OLD_WORKFLOW_LAYOUT.installed}/`, '.claude/skills/hb-', '.agents/skills/hb-', ...STATE_DIRS.map((d) => `${d}/`)];
// Punctuation around a word in prose is not part of the token.
const trim = (t) => t.replace(/^["'`([{<]+/, '').replace(/[\]"'`)}>.,;:!?]+$/, '');

// The project's names: the manifest's `name`, its folder, and the origin repository's owner and name.
export function projectNames(project) {
  const names = [path.basename(project)];
  try { names.push(readJson(manifestPath(project), {}).name); } catch { /* an unreadable manifest names nothing */ }
  const origin = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: project, encoding: 'utf8', windowsHide: true, timeout: 5000 });
  if (origin.status === 0) {
    const parts = origin.stdout.trim().replace(/\.git$/, '').split(/[/:\\]/).filter(Boolean);
    names.push(...parts.slice(-2));
  }
  return [...new Set(names.filter((n) => typeof n === 'string' && n.length >= 3).map((n) => n.toLowerCase()))];
}

// { public, blocked: [rule...] } for the item's change and evidence.
export function checkPublic({ change, evidence }, names = []) {
  const text = `${change ?? ''} ${evidence ?? ''}`;
  const lower = text.toLowerCase();
  const blocked = new Set();
  if (names.some((n) => lower.includes(n))) blocked.add('project-name');
  if (text.includes('://')) blocked.add('url');
  if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(text)) blocked.add('email');
  if (/\b[A-Z][A-Z0-9]*-\d+\b/.test(text)) blocked.add('task-id');
  // Anywhere in the text, so `human:pat,please` and `pool:123` count; prose like "note:this" fails closed.
  if (/\w[\w.-]*:\w/.test(text)) blocked.add('actor-id');
  for (const raw of text.split(/\s+/)) {
    const t = trim(raw);
    if (/^(\/.|~\/|[A-Za-z]:\\)/.test(t)) blocked.add('absolute-path');
    else if (t.includes('/') && !t.includes('://') && !HARNESS_PATHS.some((p) => t.startsWith(p))) blocked.add('path');
  }
  return blocked.size ? { public: false, blocked: [...blocked] } : { public: true, blocked: [] };
}
