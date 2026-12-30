import { createHash } from 'node:crypto';
import { relative, resolve, sep } from 'node:path';
import { REQUIRED_ROLES, TASK_SIZES, openQuestions, shownHolder, sizeNumbers, sizeWord } from './format.mjs';
import { git } from './ledger.mjs';
import { LOCK_NAMES, STATE_DIRS } from './names.mjs';

// The lane's part of a size's numbers, under the names a selection records.
const laneOf = (n) => ({ maxCriteria: n.laneCriteria, maxFiles: n.sourceFiles, maxLines: n.sourceLines, maxSupportFiles: n.supportFiles, maxSupportLines: n.supportLines });
// The highest number `fastLane` itself may name, under both words of taskSize: an older release calls a higher one invalid
// and switches the lane off.
const { maxCriteria: _, ...LIMITS } = laneOf(TASK_SIZES.small);
const HARNESS_DIRS = [...STATE_DIRS, '.agents', '.claude', '.archon'];
const SENSITIVE_PATH = /schema|migration|auth|contract|security|safety|secret|credential|permission/i;
// Pictures, sound, video, fonts and PDF: a person opens them, also where git counts lines (SVG, a Git LFS pointer) (DH-3092).
const OPENABLE = /\.(png|jpe?g|gif|webp|avif|heic|bmp|tiff?|ico|svg|mp3|wav|ogg|opus|flac|m4a|aac|aiff?|mp4|m4v|webm|mov|mkv|avi|ogv|mpe?g|woff2?|ttf|otf|eot|pdf)$/i;

// The lane's limits for one word of taskSize: the project's, unless the caller names the word of a card. The project's
// `fastLane` numbers only lower them. `recorded` gives the numbers instead of the project's own (selectedLane).
export function fastLaneSettings(hb = {}, size = sizeWord(hb), recorded) {
  const value = hb.fastLane;
  if (value === undefined) return { enabled: false, reason: 'fast lane is not configured' };
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((key) => key !== 'enabled' && key !== 'auto' && !Object.hasOwn(LIMITS, key))
    || typeof value.enabled !== 'boolean') return { enabled: false, reason: 'invalid fast lane settings' };
  const auto = Object.hasOwn(value, 'auto') ? value.auto : false;
  if (typeof auto !== 'boolean') return { enabled: false, reason: 'invalid fast lane settings' };
  let limits = recorded;
  if (!limits) try { limits = laneOf(sizeNumbers(hb, size)); } catch (e) { return { enabled: false, reason: e.message }; }
  for (const [key, max] of Object.entries(LIMITS)) {
    if (!Object.hasOwn(value, key)) continue;
    const set = value[key];
    if (!Number.isInteger(set) || set < 1 || set > max) return { enabled: false, reason: 'invalid fast lane limits' };
    limits[key] = Math.min(limits[key], set);
  }
  if (!value.enabled) return { enabled: false, reason: 'fast lane is disabled' };
  return { enabled: true, auto, ...limits };
}

// The lane of a task that was selected for it: the numbers its selection recorded, so no later taskLimits, taskSize or
// card moves them. A number an older release did not record is hb's own for the selection's word (without a word, small).
export function selectedLane(hb, selection) {
  const size = sizeWord({}, selection);
  const recorded = Object.entries(selection?.limits ?? {}).filter(([, n]) => Number.isInteger(n) && n > 0);
  return fastLaneSettings(hb, size, { ...laneOf(TASK_SIZES[size]), ...Object.fromEntries(recorded) });
}

// Classes come from the path alone; the coordinator still inspects the exact diff before attesting.
export function fastLanePathClass(file, { planned = false } = {}) {
  if (LOCK_NAMES.includes(file) || HARNESS_DIRS.some((dir) => file.startsWith(`${dir}/`))) return 'harness';
  const parts = file.split('/'), name = parts.at(-1);
  // Planned paths can name support folders without a trailing slash.
  if (!planned) parts.pop();
  if (parts.some((dir) => ['test', 'tests', 'docs', 'changelog.d', '.changeset'].includes(dir))
    || name.includes('.test.') || name === 'README.md' || name.startsWith('CHANGELOG')) return 'support';
  return 'source';
}

export function fastLaneCriteriaProblem(task, max) {
  const { description, scope, acceptance } = task.sections;
  if (!description.trim() || !scope.trim()) return 'description and scope are required';
  if (acceptance.length < 1 || acceptance.length > max || acceptance.some((c) => !c.text.trim())) return `one to ${max} nonempty acceptance criteria are required`;
  const block = task.body.match(/<!-- AC:BEGIN -->([\s\S]*?)<!-- AC:END -->/)?.[1] ?? '';
  const lines = block.split('\n').filter((line) => /^- \[([ xX])\]/.test(line));
  if (lines.length !== acceptance.length || lines.some((line, i) => !new RegExp(`^- \\[([ xX])\\] #${i + 1} \\S`).test(line))) return 'acceptance criteria must be numbered consecutively';
  return null;
}

const plannedPaths = (task) => (Array.isArray(task.meta.paths) ? task.meta.paths.filter((file) => file.trim()) : []);

const REQUIRED_META = [...REQUIRED_ROLES, 'baseline', 'integration', 'environment', 'permissions'];
// Every field the fast-lane READY gate refuses empty, so one observable choice is enough once they are filled (DH-2149).
export function fastLaneEmptyFields(task, roles) {
  const { description, scope, acceptance } = task.sections;
  return [
    ...[['description', description], ['scope', scope]].filter(([, text]) => !String(text ?? '').trim()).map(([key]) => key),
    ...(acceptance?.some((c) => c.text.trim()) ? [] : ['acceptance']),
    ...REQUIRED_META.filter((key) => REQUIRED_ROLES.includes(key)
      ? !shownHolder({ roles, meta: task.meta }, key) : !String(task.meta[key] ?? '').trim()),
    ...(plannedPaths(task).length ? [] : ['paths']),
  ];
}
const harnessReason = (file) => `planned path is harness-managed: ${file}`;
const sensitiveReason = (file) => `planned path names a sensitive area: ${file}`;

function plannedClass(file, project) {
  const path = file.replaceAll('\\', '/');
  const planned = relative(project, resolve(project, path)).replaceAll(sep, '/');
  return HARNESS_DIRS.includes(planned) || LOCK_NAMES.includes(planned)
    ? 'harness'
    : fastLanePathClass(path.endsWith('/') ? `${planned}/` : planned, { planned: true });
}

// The lane never lands a harness-managed path, so even a coordinator's observable choice is refused for one (DH-1997).
export function fastLaneHarnessProblem(task, project) {
  const managed = plannedPaths(task).filter((file) => plannedClass(file, project) === 'harness');
  return managed.length ? managed.map(harnessReason).join('; ') : null;
}

// An economy build of a task with such a path keeps its level (DH-2925).
export function fastLaneSensitiveProblem(task) {
  const named = plannedPaths(task).filter((file) => SENSITIVE_PATH.test(file));
  return named.length ? named.map(sensitiveReason).join('; ') : null;
}

export function fastLaneProposal(task, limits, { project, stage, condition, claim, parent, regrill, groomed, hasSelection, checksNone, roles }) {
  if (!limits.enabled || !['IDEA', 'REFINING'].includes(stage) || condition === 'PAUSED' || claim || parent || regrill || groomed || hasSelection) return null;
  const reasons = [];
  if (checksNone) reasons.push('the active release declares checks: none');
  const criteria = fastLaneCriteriaProblem(task, limits.maxCriteria);
  if (criteria) reasons.push(criteria);
  const empty = fastLaneEmptyFields(task, roles);
  const missing = empty.filter((key) => REQUIRED_META.includes(key));
  if (missing.length) reasons.push(`required fields are empty: ${missing.join(', ')}`);
  if (openQuestions(task).some((q) => q.material)) reasons.push('a material question is open');

  const paths = plannedPaths(task);
  if (empty.includes('paths')) reasons.push('field paths is empty');
  const files = { source: 0, support: 0 };
  for (const file of paths) {
    const kind = plannedClass(file, project);
    if (kind === 'harness') reasons.push(harnessReason(file));
    else files[kind]++;
    if (SENSITIVE_PATH.test(file)) reasons.push(sensitiveReason(file));
  }
  if (files.source > limits.maxFiles) reasons.push(`planned paths exceed the source cap of ${limits.maxFiles}`);
  if (files.support > limits.maxSupportFiles) reasons.push(`planned paths exceed the support cap of ${limits.maxSupportFiles}`);
  return { eligible: reasons.length === 0, reasons, auto: limits.auto === true };
}

export function fastLaneDiff(repo, base, head, limits, run = (cwd, args) => git(cwd, args).out, facts = (_a, _b, read) => read()) {
  if (!/^[a-f0-9]{40,64}$/.test(base ?? '') || !/^[a-f0-9]{40,64}$/.test(head ?? '')) return { reason: 'cannot read diff: invalid revision' };
  if (!limits?.enabled) return { reason: limits?.reason ?? 'fast lane disabled' };
  try {
    const { stats, digest } = facts(base, head, () => {
      const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
      const stats = run(repo, [...args, '--numstat', '-z', base, head]);
      const patch = run(repo, [...args, '--binary', base, head]);
      return { stats, digest: patch && createHash('sha256').update(JSON.stringify([base, head, patch])).digest('hex') };
    });
    const entries = stats.split('\0').filter(Boolean);
    const source = { files: 0, lines: 0 }, support = { files: 0, lines: 0 }, filesToOpen = [];
    for (const entry of entries) {
      const m = entry.match(/^(\d+|-)\t(\d+|-)\t([\s\S]+)$/);
      if (!m) return { reason: 'unreadable diff' };
      const openable = OPENABLE.test(m[3]);
      if (!openable && (m[1] === '-' || m[2] === '-')) return { reason: `binary or unreadable diff: ${m[3]}` };
      const kind = fastLanePathClass(m[3]);
      if (kind === 'harness') return { reason: `diff changes the harness-managed path ${m[3]}` };
      const count = kind === 'source' ? source : support;
      count.files += 1;
      if (openable) filesToOpen.push(m[3]);
      else count.lines += Number(m[1]) + Number(m[2]);
    }
    if (!entries.length || !digest) return { reason: 'empty or unreadable diff' };
    if (source.files > limits.maxFiles || source.lines > limits.maxLines) return { reason: `diff exceeds the fast lane source cap of ${limits.maxFiles} files and ${limits.maxLines} lines` };
    // A support overage is reviewed tests and docs: the coordinator or PO may attest it with a reason (DH-1534).
    const supportOver = support.files > limits.maxSupportFiles || support.lines > limits.maxSupportLines
      ? `diff exceeds the fast lane support cap of ${limits.maxSupportFiles} files and ${limits.maxSupportLines} lines` : undefined;
    return { files: entries.length, lines: source.lines + support.lines, source, support, filesToOpen, digest, ...(supportOver && { supportOver }) };
  } catch {
    return { reason: 'cannot read diff' };
  }
}
