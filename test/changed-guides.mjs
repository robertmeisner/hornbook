import { spawnSync } from 'node:child_process';
import { refused, sources } from '../components/backlog/lib/documents.mjs';

const items = {
  'docs/guide/runs.md': { lead: '`hb ui [--project <dir>]...', limit: 2500 },
  'docs/guide/features.md': { lead: '`hb ui` opens one read-only page', limit: 260 },
};

// The hb ui item ends at the first line that isn't a nested bullet.
export function uiItem(file, lines) {
  const { lead, limit } = items[file];
  const at = lines.findIndex((line) => line.replace(/^- /, '').startsWith(lead));
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && /^ {2,}- /.test(lines[end])) end += 1;
  return { at, limit, lead: lines[at], nested: lines.slice(at + 1, end) };
}

export function scanGuides(cwd, read) {
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
    return result.status === 0 ? result.stdout : null;
  };
  const diff = git('diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff',
    '--diff-filter=AMT', '--merge-base', 'origin/main', 'HEAD', '--');
  if (diff === null) return null;
  const fields = diff.split('\0');
  const errors = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const file = fields[i + 1];
    if (!sources.some(([name]) => name === file) && !/^docs\/guide\/[a-z0-9-]+\.md$/.test(file)) continue;
    const [, mode, , oid] = fields[i].split(' ');
    if (mode === '160000') continue;
    const text = read ? read(file, oid) : git('cat-file', 'blob', oid);
    if (text === null) {
      errors.push(`${file}: cannot read changed document`);
      continue;
    }
    const lines = text.split(/\r\n?|\n/);
    lines.forEach((line, index) => {
      if (refused(line)) errors.push(`${file}:${index + 1}: refused by document copier`);
    });
    if (!items[file]) continue;
    const item = uiItem(file, lines);
    if (!item) continue;
    [item.lead, ...item.nested].forEach((line, index) => {
      if (line.length > item.limit) errors.push(`${file}:${item.at + index + 1}: hb ui item has ${line.length} characters, over ${item.limit}`);
    });
  }
  return errors;
}
