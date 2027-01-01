import fs from 'node:fs';

// Only after the watched command has failed cleanup. Unlike the signalling loop
// we need a complete view, including zombies. Never use these reads to send signals.
export function exitedGroup({ left, watch, draining, outside, files = fs, platform = process.platform }) {
  if (platform !== 'linux' || !left?.length || watch.busy || watch.state.retryUnconfirmed) return;
  const group = process.pid;
  try {
    const expected = new Set([group, ...left]);
    if (expected.size !== left.length + 1) return;
    const starts = new Map();
    for (let pass = 0; pass < 2; pass++) {
      if (files.statSync(draining, { throwIfNoEntry: false }) || outside?.left()) return;
      const missing = new Set(expected);
      for (const name of files.readdirSync('/proc')) {
        if (!/^\d+$/.test(name)) continue;
        const stat = files.readFileSync(`/proc/${name}/stat`, 'utf8');
        // comm can contain spaces and closing parentheses. Field 22 identifies a PID across reads.
        const end = stat.lastIndexOf(')');
        if (!stat.startsWith(name + ' (') || end < 0 || stat[end + 1] !== ' ') return;
        const fields = stat.slice(end + 2).trim().split(/\s+/);
        const [state, parent, pgid] = fields, start = fields[19];
        if (!/^[A-Za-z]$/.test(state) || !/^\d+$/.test(parent) || !/^\d+$/.test(pgid)
          || fields.slice(3, 19).some(value => !/^-?\d+$/.test(value)) || !/^\d+$/.test(start)) return;
        if (Number(pgid) !== group) continue;
        const pid = Number(name);
        if (!missing.delete(pid) || (pid !== group && (state !== 'Z' || parent !== '1'))) return;
        if (pass && starts.get(pid) !== start) return;
        starts.set(pid, start);
      }
      if (missing.size) return;
    }
    return group;
  } catch { /* Missing or unreadable evidence leaves the ordinary cleanup warning. */ }
}
