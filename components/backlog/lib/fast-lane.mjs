import { createHash } from 'node:crypto';
import { git } from './ledger.mjs';
import { LOCK_NAMES, STATE_DIRS } from './names.mjs';

const LIMITS = { maxFiles: 3, maxLines: 300, maxSupportFiles: 6, maxSupportLines: 600 };

export function fastLaneSettings(hb = {}) {
  const value = hb.fastLane;
  if (value === undefined) return { enabled: false, reason: 'fast lane is not configured' };
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((key) => key !== 'enabled' && !Object.hasOwn(LIMITS, key))
    || typeof value.enabled !== 'boolean') return { enabled: false, reason: 'invalid fast lane settings' };
  const limits = { ...LIMITS };
  for (const [key, max] of Object.entries(LIMITS)) {
    const set = Object.hasOwn(value, key) ? value[key] : max;
    if (!Number.isInteger(set) || set < 1 || set > max) return { enabled: false, reason: 'invalid fast lane limits' };
    limits[key] = set;
  }
  if (!value.enabled) return { enabled: false, reason: 'fast lane is disabled' };
  return { enabled: true, ...limits };
}

// Classes come from the path alone; the coordinator still inspects the exact diff before attesting.
export function fastLanePathClass(file) {
  if (LOCK_NAMES.includes(file) || [...STATE_DIRS, '.agents', '.claude', '.archon'].some((dir) => file.startsWith(`${dir}/`))) return 'harness';
  const parts = file.split('/'), name = parts.pop();
  if (parts.some((dir) => ['test', 'tests', 'docs', 'changelog.d', '.changeset'].includes(dir))
    || name.includes('.test.') || name === 'README.md' || name.startsWith('CHANGELOG')) return 'support';
  return 'source';
}

export function fastLaneDiff(repo, base, head, limits, run = (cwd, args) => git(cwd, args).out) {
  if (!/^[a-f0-9]{40,64}$/.test(base ?? '') || !/^[a-f0-9]{40,64}$/.test(head ?? '')) return { reason: 'cannot read diff: invalid revision' };
  if (!limits?.enabled) return { reason: limits?.reason ?? 'fast lane disabled' };
  try {
    const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
    const stats = run(repo, [...args, '--numstat', '-z', base, head]);
    const patch = run(repo, [...args, '--binary', base, head]);
    const entries = stats.split('\0').filter(Boolean);
    const source = { files: 0, lines: 0 }, support = { files: 0, lines: 0 };
    for (const entry of entries) {
      const m = entry.match(/^(\d+|-)\t(\d+|-)\t([\s\S]+)$/);
      if (!m || m[1] === '-' || m[2] === '-') return { reason: 'binary or unreadable diff' };
      const kind = fastLanePathClass(m[3]);
      if (kind === 'harness') return { reason: `diff changes the harness-managed path ${m[3]}` };
      const count = kind === 'source' ? source : support;
      count.files += 1;
      count.lines += Number(m[1]) + Number(m[2]);
    }
    if (!entries.length || !patch) return { reason: 'empty or unreadable diff' };
    if (source.files > limits.maxFiles || source.lines > limits.maxLines) return { reason: `diff exceeds the fast lane source cap of ${limits.maxFiles} files and ${limits.maxLines} lines` };
    if (support.files > limits.maxSupportFiles || support.lines > limits.maxSupportLines) return { reason: `diff exceeds the fast lane support cap of ${limits.maxSupportFiles} files and ${limits.maxSupportLines} lines` };
    return { files: entries.length, lines: source.lines + support.lines, source, support, digest: createHash('sha256').update(JSON.stringify([base, head, patch])).digest('hex') };
  } catch {
    return { reason: 'cannot read diff' };
  }
}
