import { createHash } from 'node:crypto';
import { git } from './ledger.mjs';

export function fastLaneSettings(hb = {}) {
  const value = hb.fastLane;
  if (value === undefined) return { enabled: false, reason: 'fast lane is not configured' };
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((key) => !['enabled', 'maxFiles', 'maxLines'].includes(key))
    || typeof value.enabled !== 'boolean') return { enabled: false, reason: 'invalid fast lane settings' };
  const { enabled, maxFiles = 2, maxLines = 200 } = value;
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 2
    || !Number.isInteger(maxLines) || maxLines < 1 || maxLines > 200) return { enabled: false, reason: 'invalid fast lane limits' };
  if (!enabled) return { enabled: false, reason: 'fast lane is disabled' };
  return { enabled, maxFiles, maxLines };
}

export function fastLaneDiff(repo, base, head, limits, run = (cwd, args) => git(cwd, args).out) {
  if (!/^[a-f0-9]{40,64}$/.test(base ?? '') || !/^[a-f0-9]{40,64}$/.test(head ?? '')) return { reason: 'cannot read diff: invalid revision' };
  if (!limits?.enabled) return { reason: limits?.reason ?? 'fast lane disabled' };
  try {
    const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
    const stats = run(repo, [...args, '--numstat', '-z', base, head]);
    const patch = run(repo, [...args, '--binary', base, head]);
    const entries = stats.split('\0').filter(Boolean);
    let lines = 0;
    for (const entry of entries) {
      const m = entry.match(/^(\d+|-)\t(\d+|-)\t[\s\S]+$/);
      if (!m || m[1] === '-' || m[2] === '-') return { reason: 'binary or unreadable diff' };
      lines += Number(m[1]) + Number(m[2]);
    }
    if (!entries.length || !patch) return { reason: 'empty or unreadable diff' };
    if (entries.length > limits.maxFiles || lines > limits.maxLines) return { reason: 'diff exceeds fast lane limits' };
    return { files: entries.length, lines, digest: createHash('sha256').update(JSON.stringify([base, head, patch])).digest('hex') };
  } catch {
    return { reason: 'cannot read diff' };
  }
}
