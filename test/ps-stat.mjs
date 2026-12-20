import { spawnSync } from 'node:child_process';

// ps lstart has only second precision. The leak guard still authenticates the endpoint before stopping a child.
export function psStat(pid) {
  const r = spawnSync('ps', ['-p', String(pid), '-o', 'stat=', '-o', 'lstart='], { encoding: 'utf8', windowsHide: true });
  const row = r.status === 0 && /^(\S+)\s+(.+)$/.exec(r.stdout.trim());
  return row ? { zombie: /^[ZX]/.test(row[1]), startTime: row[2] } : null;
}
