import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_LIMITS, releaseLimits } from './limits.mjs';
import { parseNodes } from './models.mjs';
import { readActive, releasePath, shellArg } from './project.mjs';
import { diffLocks } from './resolve.mjs';
import { RELEASE_LOCK, stateRel, workflowLayout } from './names.mjs';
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
    const [removed, added] = [current, next].map((id) => walk(path.join(root, id, topicDir)).filter((f) => f.endsWith('.md')));
    // Pages that one release holds and the other lacks altogether moved out of or into the release: their number says it.
    const moved = !removed.length !== !added.length;
    const topics = moved ? [] : [...new Set([...removed, ...added])].sort().map((f) => `${topicDir}/${f}`);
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
    changes.push({ from: current, to: next, documents, ...(moved && { guidePages: { removed: removed.length, added: added.length } }) });
    current = next;
    if (current === last) {
      return { complete: false, changes, note: 'History is incomplete: stored guidance copies are unverified and may have been rebuilt after their release. Differences are observations of current copies, not proven release-time changes. Read the current guide and available release evidence.' };
    }
  }
  return unavailable(changes, 'Target release missing from activation history; read the current guide and available history.');
}

// The limits of both releases; no value for either when one is not whole and lacks them (src/release-whole.mjs).
const bothLimits = (...dirs) => { try { return dirs.map(releaseLimits); } catch { return [{}, {}]; } };

const LIMIT_KEYS = ['runUsd', 'runTokens', 'stepUsd', 'dayUsd', 'dayTokens'];

// The changes that give agents more power or remove a safeguard, read from what each release records as data.
function securityChanges(a, b, releases, workflows, checks, text) {
  const out = [];
  const add = (kind, item) => { if (!out.some((c) => c.kind === kind && c.item === item)) out.push({ kind, item }); };
  const locks = [a, b].map((dir) => readJson(path.join(dir, RELEASE_LOCK)).components ?? {});
  const enabled = releases.map((r) => r.components ?? {});
  for (const id of [...new Set([...Object.keys(locks[0]), ...Object.keys(locks[1])])].sort()) {
    const [x, y] = [locks[0][id], locks[1][id]];
    const pinned = x?.source?.type !== 'local' || y?.source?.type !== 'local';
    if (!x || !y || (pinned && (x.version !== y.version || x.commit !== y.commit)) ||
      (enabled[0][id] && enabled[1][id] && enabled[0][id].enabled !== enabled[1][id].enabled)) add('component', id);
  }
  const hooks = (dir) => (exists(path.join(dir, 'claude')) ? fs.readdirSync(path.join(dir, 'claude')) : [])
    .flatMap((plugin) => walk(path.join(dir, 'claude', plugin, 'hooks')).map((f) => `claude/${plugin}/hooks/${f}`));
  for (const f of [...new Set([...hooks(a), ...hooks(b)])].sort()) {
    if (!exists(path.join(a, f)) || !exists(path.join(b, f)) || !fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f)))) add('hook', f);
  }
  const policy = [a, b].map((dir) => text(dir, 'policy.md').split('\n').filter((line) => line.trim()));
  // shortcut: a policy too large for the ordered comparison counts only lines missing from the new one, so a moved line is not seen there.
  for (const line of changedLines(...policy)?.removed ?? policy[0].filter((line) => !policy[1].includes(line))) add('policy', line);
  for (const [key, command] of Object.entries(checks[0])) if (!(key in checks[1]) || (String(command ?? '').trim() && !String(checks[1][key] ?? '').trim())) add('check', key);
  if (releases[1].checks === 'none' && releases[0].checks !== 'none') add('check', 'checks: none');
  const limits = bothLimits(a, b);
  for (const key of LIMIT_KEYS) if (key in limits[0] && (!(key in limits[1]) || limits[1][key] > limits[0][key])) add('limit', key);
  for (const [file, status] of Object.entries(workflows)) {
    if (status === 'added') add('workflow', file);
    if (status !== 'changed') continue;
    const [before, after] = [a, b].map((dir) => parseNodes(text(dir, `${workflowLayout(dir).release}/${file}`)).nodes.map((n) => n.id));
    for (const id of after) if (!before.includes(id)) add('workflow', `${file} step ${id}`);
  }
  const providers = releases.map((r) => new Set([r.archon?.provider, ...(r.archon?.providers ?? [])].filter(Boolean)));
  for (const provider of providers[1]) if (!providers[0].has(provider)) add('provider', provider);
  return out;
}

export function diffReleases(a, b, history = []) {
  const releases = [a, b].map((dir) => readJson(path.join(dir, 'release.json')));
  const text = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
  const root = (dir) => workflowLayout(dir).release;
  // The build writes the release's id and digest into every workflow; they differ in each release and change no step.
  const unstamped = (i, file) => text([a, b][i], file).replaceAll(releases[i].id, '<release>').replace(/ verify <release> [0-9a-f]{64}\b/g, ' verify <release>');
  const files = [...new Set([a, b].flatMap((dir) => walk(path.join(dir, root(dir))).filter((f) => /\.ya?ml$/.test(f))))].sort();
  const workflows = Object.fromEntries(files.map((f) => {
    const [before, after] = [a, b].map((dir) => `${root(dir)}/${f}`);
    return [f, !exists(path.join(a, before)) ? 'added' : !exists(path.join(b, after)) ? 'removed' : unstamped(0, before) === unstamped(1, after) ? 'unchanged' : 'changed'];
  }));
  const checks = [a, b].map((dir) => readJson(path.join(dir, root(dir), '.shared/checks.json'), {}));
  const changed = (keys, [x, y]) => Object.fromEntries(keys.filter((key) => (x[key] ?? null) !== (y[key] ?? null)).map((key) => [key, { from: x[key] ?? null, to: y[key] ?? null }]));
  const [was, now] = releases.map((r) => r.components ?? {});
  const switched = Object.keys(now).filter((id) => was[id] && (was[id].enabled === false) !== (now[id].enabled === false)).sort().map((id) => `${id}: switched ${now[id].enabled === false ? 'off' : 'on'}`);
  return {
    security: securityChanges(a, b, releases, workflows, checks, text),
    guidance: guidanceHistory(a, b, history),
    components: [...diffLocks(...[a, b].map((dir) => readJson(path.join(dir, RELEASE_LOCK)).components)), ...switched],
    policy: text(a, 'policy.md') === text(b, 'policy.md') ? 'unchanged' : 'changed',
    workflows,
    checks: changed([...new Set([...Object.keys(checks[0]), ...Object.keys(checks[1])])].sort(), checks),
    limits: changed(Object.keys(DEFAULT_LIMITS), bothLimits(a, b)),
    archon: changed(['provider', 'model', 'effort'], releases.map((r) => r.archon ?? {})),
  };
}

// The plan of an update: the security-relevant changes first, the other changes without unchanged workflows or guidance history.
export function releasePlan(activeDir, newDir, command = `hb diff ${shellArg(activeDir)} ${shellArg(newDir)}`) {
  const { security, guidance, workflows, ...other } = diffReleases(activeDir, newDir);
  const id = (dir) => readJson(path.join(dir, 'release.json')).id ?? path.basename(dir);
  return { from: id(activeDir), to: id(newDir), security, other: { ...other, workflows: Object.fromEntries(Object.entries(workflows).filter(([, status]) => status !== 'unchanged')) }, command };
}

// The plan hb upgrade and hb apply print before activating newDir. It never throws: the plan informs and stops nothing.
// null when newDir is already the active release.
export function projectPlan(project, newDir, plan = releasePlan) {
  try {
    const from = readActive(project).release;
    if (!from) return { none: true };
    const to = readJson(path.join(newDir, 'release.json')).id;
    if (to === from) return null;
    const installed = (id) => shellArg(stateRel(project, `releases/${id}`));
    return plan(releasePath(project, from), newDir, `hb diff ${installed(from)} ${installed(to)}`);
  } catch (err) {
    return { unavailable: err.message };
  }
}

const securityLines = (security) => security.length
  ? ['Security-relevant changes:', ...security.map(({ kind, item }) => `  ${kind}: ${item}`)]
  : ['Security-relevant changes: none'];

// A heading stands only above entries; Components and Policy always say whether they changed.
function otherLines(diff) {
  const part = (heading, entries, show) => entries.length ? [heading, ...entries.map(([key, value]) => `  ${key}: ${show(value)}`)] : [];
  const values = ({ from, to }) => `${JSON.stringify(from)} -> ${JSON.stringify(to)}`;
  return [
    'Components:', diff.components.join('\n') || '(unchanged)', `Policy: ${diff.policy}`,
    ...part('Workflows:', Object.entries(diff.workflows), (status) => status),
    ...part('Checks:', Object.entries(diff.checks), values),
    ...part('Limits:', Object.entries(diff.limits), values),
    ...part('Archon:', Object.entries(diff.archon), values),
  ];
}

export function planLines(plan) {
  if (!plan) return [];
  if (plan.none) return ['Release plan: no active release to compare'];
  if (plan.unavailable !== undefined) return [`Release plan unavailable: ${plan.unavailable}`];
  return [
    `Release plan: ${plan.from} -> ${plan.to}`, ...securityLines(plan.security),
    'Other changes:', ...otherLines(plan.other).join('\n').split('\n').map((line) => `  ${line}`),
    `Compare them in full: ${plan.command}`,
  ];
}

export function printDiff(diff) {
  for (const line of securityLines(diff.security)) console.log(line);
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
    if (change.guidePages) {
      const { removed, added } = change.guidePages;
      console.log(`    guide pages: ${removed ? `${removed} removed, ${change.to}` : `${added} added, ${change.from}`} holds none; hb guide <page> prints each`);
    }
  }
  console.log(otherLines(diff).join('\n'));
}
