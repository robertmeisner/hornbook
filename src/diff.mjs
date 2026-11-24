import fs from 'node:fs';
import path from 'node:path';
import { diffLocks } from './resolve.mjs';
import { RELEASE_LOCK, workflowLayout } from './names.mjs';
import { exists, readJson, walk } from './util.mjs';


// Preserve ordering: moving a line can change its meaning even if the words are unchanged.
function changedLines(before, after) {
  if ((before.length + 1) * (after.length + 1) > 2_000_000) return null;
  const rows = Array.from({ length: before.length + 1 }, () => new Uint32Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      rows[i][j] = before[i] === after[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
    }
  }
  const removed = [], added = [];
  let i = 0, j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) { i++; j++; }
    else if (rows[i + 1][j] >= rows[i][j + 1]) removed.push(before[i++]);
    else added.push(after[j++]);
  }
  removed.push(...before.slice(i));
  added.push(...after.slice(j));
  return { removed, added };
}

// Only recorded activation edges establish the path between versions.
export function guidanceHistory(a, b, history = []) {
  const first = path.basename(path.resolve(a)), last = path.basename(path.resolve(b));
  const root = path.dirname(path.resolve(b));
  const unavailable = (changes, note) => ({ complete: false, changes, note });
  if (path.dirname(path.resolve(a)) !== root) return unavailable([], 'Release directories are not in the same store; history unavailable.');
  if (first === last) return { complete: true, changes: [], note: 'Same release; no update.' };
  if (!Array.isArray(history)) return unavailable([], 'Activation history is invalid; read the current guide and available history.');
  const positions = history.map((h, i) => h?.release === first ? i : -1).filter((i) => i >= 0);
  if (!positions.length && history[0]?.from === first) positions.push(-1);
  if (positions.length !== 1) return unavailable([], 'Prior release missing or ambiguous in activation history; read the current guide and available history.');
  if (history.slice(positions[0] + 1).filter((h) => h?.release === last).length !== 1) return unavailable([], 'Target release is missing or ambiguous in activation history.');
  let current = first;
  const changes = [];
  for (const entry of history.slice(positions[0] + 1)) {
    if (!entry || entry.from !== current || typeof entry.release !== 'string' || !/^[\w+-][\w.+-]*$/.test(entry.release)) {
      return unavailable(changes, 'Activation history incomplete; read the current guide and available history.');
    }
    const next = entry.release;
    const identified = (id) => {
      try { return readJson(path.join(root, id, 'release.json')).id === id; } catch { return false; }
    };
    if (!identified(current) || !identified(next)) return unavailable(changes, 'Release metadata is missing or mismatched; history incomplete.');
    // The topic files of either release follow the three documents, so documents[0..2] keep their positions.
    const topicDir = 'skills/hb-guide/guide';
    const topics = [...new Set([current, next].flatMap((id) => walk(path.join(root, id, topicDir)).filter((f) => f.endsWith('.md'))))].sort().map((f) => `${topicDir}/${f}`);
    const files = ['skills/hb-guide/SKILL.md', 'skills/hb-guide/guide.md', 'skills/hb-delivery/coordinator-playbook.md', ...topics];
    const lines = (f) => (f ? fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').split('\n').filter(Boolean) : []);
    const documents = files.map((file) => {
      const paths = (id) => file === 'skills/hb-delivery/coordinator-playbook.md'
        ? [path.join(root, id, file), path.join(root, id, 'claude/hb-delivery/skills/hb-delivery/coordinator-playbook.md')]
        : [path.join(root, id, file)];
      const oldFile = paths(current).find(exists), newFile = paths(next).find(exists);
      // A topic held by one release only is compared with an empty file: its lines show as added or removed.
      if ((!oldFile || !newFile) && !topics.includes(file)) return { file, available: false };
      const delta = changedLines(lines(oldFile), lines(newFile));
      return delta ? { file, available: true, verified: false, ...delta } : { file, available: false, reason: 'guidance too large for a bounded comparison' };
    });
    changes.push({ from: current, to: next, documents });
    current = next;
    if (current === last) {
      return { complete: false, changes, note: 'History is incomplete: stored guidance copies are unverified and may have been rebuilt after their release. Differences are observations of current copies, not proven release-time changes. Read the current guide and available release evidence.' };
    }
  }
  return unavailable(changes, 'Target release missing from activation history; read the current guide and available history.');
}

export function diffReleases(a, b, history = []) {
  const releases = [a, b].map((dir) => readJson(path.join(dir, 'release.json')));
  const text = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
  const root = (dir) => workflowLayout(dir).release;
  const files = [...new Set([a, b].flatMap((dir) => walk(path.join(dir, root(dir))).filter((f) => /\.ya?ml$/.test(f))))].sort();
  const workflows = Object.fromEntries(files.map((f) => {
    const [before, after] = [a, b].map((dir) => `${root(dir)}/${f}`);
    return [f, !exists(path.join(a, before)) ? 'added' : !exists(path.join(b, after)) ? 'removed' : text(a, before) === text(b, after) ? 'unchanged' : 'changed'];
  }));
  const checks = [a, b].map((dir) => readJson(path.join(dir, root(dir), '.shared/checks.json'), {}));
  return {
    guidance: guidanceHistory(a, b, history),
    components: diffLocks(...[a, b].map((dir) => readJson(path.join(dir, RELEASE_LOCK)).components)),
    policy: text(a, 'policy.md') === text(b, 'policy.md') ? 'unchanged' : 'changed',
    workflows,
    checks: Object.fromEntries([...new Set([...Object.keys(checks[0]), ...Object.keys(checks[1])])].sort().filter((key) => checks[0][key] !== checks[1][key]).map((key) => [key, { from: checks[0][key] ?? null, to: checks[1][key] ?? null }])),
    archon: Object.fromEntries(['provider', 'model', 'effort'].map((key) => [key, { from: releases[0].archon[key] ?? null, to: releases[1].archon[key] ?? null }])),
  };
}

export function printDiff(diff) {
  console.log('Guidance history: ' + diff.guidance.note);
  for (const change of diff.guidance.changes) {
    console.log('  ' + change.from + ' -> ' + change.to + ':');
    for (const doc of change.documents) {
      console.log('    ' + doc.file + ': ' + (doc.available ? 'unverified stored-copy comparison' : 'unavailable'));
      if (doc.available) {
        for (const line of doc.removed) console.log('      - ' + line);
        for (const line of doc.added) console.log('      + ' + line);
      }
    }
  }
  console.log(`Components:\n${diff.components.join('\n') || '(unchanged)'}\nPolicy: ${diff.policy}\nWorkflows:`);
  for (const [file, status] of Object.entries(diff.workflows)) console.log(`  ${file}: ${status}`);
  console.log('Checks:');
  for (const [key, value] of Object.entries(diff.checks)) console.log(`  ${key}: ${JSON.stringify(value.from)} -> ${JSON.stringify(value.to)}`);
  console.log('Archon:');
  for (const [key, value] of Object.entries(diff.archon)) console.log(`  ${key}: ${JSON.stringify(value.from)} -> ${JSON.stringify(value.to)}`);
}
