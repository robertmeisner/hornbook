// The Setup page reads only the two aggregates. No paths or removal instructions are saved.
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIRS, statePath } from './names.mjs';
import { sha256, writeJsonAtomic } from './util.mjs';

const file = 'retrospective/clean-preview.json';
const identity = project => sha256(path.resolve(project));
const natural = value => Number.isSafeInteger(value) && value >= 0;
const valid = estimates => ['successful', 'failed'].every(name => {
  const group = estimates?.[name];
  return natural(group?.count) && natural(group.bytes) && (group.count || !group.bytes);
});

export function savePreview(project, estimates) {
  if (!valid(estimates)) throw new Error('Invalid worktree estimates');
  const state = statePath(project);
  const target = path.join(state, file);
  for (const dir of [state, path.dirname(target)]) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Cannot save a cleanup preview through a linked directory');
    }
  }
  writeJsonAtomic(target, { project: identity(project), capturedAt: Date.now(), estimates });
}

export async function readPreview(project, now) {
  try {
    // Select the current or legacy state folder without synchronous state discovery.
    const dirs = await Promise.all(STATE_DIRS.map(async name => {
      const dir = path.join(project, name);
      try { return (await fs.promises.lstat(dir)).isDirectory() ? dir : null; }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }));
    const present = dirs.filter(Boolean);
    if (present.length !== 1) return null;
    const target = path.join(present[0], file);
    const handle = await fs.promises.open(target, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 4096) return null;
      const buffer = Buffer.alloc(stat.size);
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead !== stat.size) return null;
      const data = JSON.parse(buffer.toString());
      if (data.project === identity(project) && natural(data.capturedAt) && data.capturedAt <= now && valid(data.estimates)) return data;
    } finally { await handle.close(); }
  } catch { /* Missing or unreadable local history leaves the preview command available. */ }
  return null;
}
