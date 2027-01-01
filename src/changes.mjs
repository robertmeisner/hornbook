// What a release changed for agents (the shipped policy's rules and the skills), the hb that runs, and the list of
// projects this hb has run in. An agent believes the rules it learnt before, so after an update it reads what changed.
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { builderIdentity, compareHb, compareVersions, hbId, unknownWhy } from './identity.mjs';
import { withLock } from './integrate.mjs';
import { readActive, releasePath } from './project.mjs';
import { gitDirOf } from './project-events.mjs';
import { git, readJson, sha256, storeDir, writeJsonAtomic } from './util.mjs';
import { lockPath, RELEASE_LOCK, showState, STATE_DIRS, statePath, stateRel, WORKFLOW_LAYOUT, OLD_WORKFLOW_LAYOUT } from './names.mjs';

export { compareHb, compareVersions, hbId } from './identity.mjs';

// --- what a release changed ---

// A release's content as the project holds it: the install ledger (ledger.json in the state folder, committed with the project)
// names every file the release installed and its hash, so what changed is read from the project and its history, not
// from the state folder's releases/, which is ignored in some projects and absent in worktrees and fresh clones.

// The generated hb-guide names its release in three header lines, and in its Components list the hash of each part hb
// builds itself; both are left out, so a new release alone is no change of the guide.
const HEADER = /^- (?:Release|Lock fingerprint|Builder version): .*$|(?<=^- `[^`\n]+`: .*version )local-[0-9a-f]+/gm;
const HOOKS = /(^|\/)hooks\//;

// Each skill folder the release installed, per surface (Claude and Codex copies are separate entries), with a hash of
// its files, and the policy file. read(path) gives a file's content at that snapshot.
function snapshotOf(files, read) {
  const skills = new Map();
  // A Claude plugin folder (it holds .claude-plugin/) carries its skills under skills/; its hooks and agents are not skills.
  const plugins = new Set(Object.keys(files).map((f) => /^(\.claude\/skills\/[^/]+)\/\.claude-plugin\//.exec(f)?.[1]).filter(Boolean));
  for (const [rel, hash] of Object.entries(files).sort()) {
    const m = /^(\.claude\/skills\/[^/]+\/skills\/[^/]+|\.agents\/skills\/[^/]+|\.claude\/skills\/[^/]+)\/(.+)$/.exec(rel);
    if (!m || plugins.has(m[1])) continue;
    const content = m[1].endsWith('/hb-guide') && m[2] === 'SKILL.md' ? sha256(String(read(rel) ?? '').replace(HEADER, '')) : hash;
    const s = skills.get(m[1]) ?? { name: m[1].split('/').pop(), folder: m[1], path: `${m[1]}/SKILL.md`, parts: [], rels: [] };
    s.parts.push(`${m[2]} ${content}`);
    if (!HOOKS.test(rel)) s.rels.push(rel); // hook files are the hooks part's, not the skill's
    skills.set(m[1], s);
  }
  for (const s of skills.values()) s.hash = sha256(s.parts.join('\n'));
  const policyPath = Object.keys(files).find((f) => /^\.claude\/skills\/[^/]+\/policy\.md$/.test(f)) ?? Object.keys(files).find((f) => f.endsWith('/policy.md'));
  const text = policyPath ? String(read(policyPath) ?? '') : '';
  const rules = new Map();
  const prose = [];
  for (const line of text.split('\n')) {
    const r = /^- ([^:]{1,60}): /.exec(line);
    if (r) rules.set(r[1], line); else if (line.trim()) prose.push(line.trim());
  }
  return { skills, rules, prose: prose.join('\n'), policyPath, files, read };
}

// The install ledger of `release` and the commit that holds it, from the project's history of the state folder's ledger.json:
// one search for the commits that added or removed the release's id there (newest first), then at most a few reads.
function ledgerAt(project, release) {
  const log = git(project, 'log', '--format=%H', '-S', JSON.stringify(release), '--', ...STATE_DIRS.map((d) => `${d}/ledger.json`));
  for (const commit of log.ok ? log.stdout.split('\n').filter(Boolean).slice(0, 6) : []) {
    const shown = showState((spec) => git(project, 'show', spec), commit, 'ledger.json');
    try { const l = JSON.parse(shown.stdout); if (shown.ok && l.release === release) return { commit, files: { ...l.files, ...l.preexisting } }; } catch { /* not a ledger */ }
  }
  return null;
}

const diff = (a, b, same) => ({
  added: [...b.keys()].filter((k) => !a.has(k)).sort(),
  changed: [...b.keys()].filter((k) => a.has(k) && !same(a.get(k), b.get(k))).sort(),
  removed: [...a.keys()].filter((k) => !b.has(k)).sort(),
});

// The active release and the snapshot of the release `from` (an empty one when the project's history holds no install
// ledger of it, or none is named), both as snapshotOf reads them.
function compare(project, from) {
  const active = readActive(project);
  if (!active.release) throw new Error('no active release in this project; run hb apply first');
  const ledger = readJson(statePath(project, 'ledger.json'), null);
  if (!ledger || ledger.release !== active.release) throw new Error(`the install ledger (${stateRel(project, 'ledger.json')}) does not record ${active.release}; run hb doctor`);
  const now = snapshotOf({ ...ledger.files, ...ledger.preexisting }, (rel) => { try { return fs.readFileSync(path.join(project, rel), 'utf8'); } catch { return null; } });
  const before = from ? ledgerAt(project, from) : null;
  const then = before ? snapshotOf(before.files, (rel) => { const s = git(project, 'show', `${before.commit}:${rel}`); return s.ok ? s.stdout : null; }) : { skills: new Map(), rules: new Map(), prose: '', files: {}, read: () => null };
  return { active, from, before, now, then, rules: diff(then.rules, now.rules, (x, y) => x === y), skills: diff(then.skills, now.skills, (x, y) => x.hash === y.hash) };
}

// The policy rules, the policy's other text and the skills the active release added, changed or removed against `since`
// (default: the release before it). When the project's history holds no ledger of that release, everything is to be read.
export function releaseChanges(project, { since } = {}) {
  const { active, from, before, now, then, rules, skills } = compare(project, since ?? readActive(project).previous ?? null);
  const show = (map) => (k) => ({ name: map.get(k).name, path: map.get(k).path });
  return {
    release: active.release, since: from, previousMissing: !before,
    rules: { added: rules.added.map((name) => ({ name, text: now.rules.get(name) })), changed: rules.changed.map((name) => ({ name, text: now.rules.get(name) })), removed: rules.removed.map((name) => ({ name })) },
    policyText: before && then.prose !== now.prose ? now.policyPath : null,
    skills: { added: skills.added.map(show(now.skills)), changed: skills.changed.map(show(now.skills)), removed: skills.removed.map(show(then.skills)) },
  };
}

// --- what hb start puts into an agent's context after an update ---

const isText = (t) => typeof t === 'string' && !t.includes('\0');
const lineSet = (t) => new Set(String(t ?? '').split('\n').map((l) => l.trimEnd()));
// The lines of `now` that `old` (null: a new file) does not have, blank lines left out.
const addedLines = (old, now) => { const had = lineSet(old); return now.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !had.has(l)); };
const diffKeys = (a, b) => diff(a, b, (x, y) => x === y);

// A workflow file's steps: id -> { text (release ids and hashes left out, so a new release alone is no change), first line of the prompt or command }.
function stepsOf(text, ids) {
  const steps = new Map();
  const norm = (t) => ids.reduce((x, id) => x.split(id).join('<release>'), t).replace(/\b[0-9a-f]{64}\b/g, '<hash>');
  let cur = null;
  for (const line of String(text ?? '').split('\n')) {
    const id = /^ {2}- id: (\S+)/.exec(line)?.[1];
    if (id) { cur = { id, lines: [] }; steps.set(id, cur); }
    if (cur) cur.lines.push(line);
  }
  for (const s of steps.values()) {
    const at = s.lines.findIndex((l) => /^\s*(prompt|command|bash|script):/.test(l));
    const inline = at < 0 ? '' : s.lines[at].replace(/^\s*\w+:\s*/, '');
    s.first = at < 0 ? '(no prompt)' : /^[|>][+-]?$/.test(inline) ? (s.lines.slice(at + 1).find((l) => l.trim()) ?? '').trim() : inline;
    s.text = norm(s.lines.join('\n'));
  }
  return steps;
}

// The hooks of a hooks.json: "<event> [<matcher>]" -> its commands.
function hooksOf(text) {
  const out = new Map();
  let json = null;
  try { json = JSON.parse(text); } catch { return out; }
  for (const [event, groups] of Object.entries(json?.hooks ?? {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      const key = `${event}${g.matcher ? ` [${g.matcher}]` : ''}`;
      const cmds = (g.hooks ?? []).map((h) => [h.command, ...(h.args ?? [])].join(' '));
      out.set(key, [...(out.get(key) ?? []), ...cmds]);
    }
  }
  return new Map([...out].map(([k, v]) => [k, v.join(' ; ')]));
}

// The usage lines of the task script's help text, grouped by command word: word -> its lines.
function usageOf(text) {
  const out = new Map();
  const help = /const HELP = `([\s\S]*?)`;/.exec(String(text ?? ''))?.[1] ?? '';
  let word = null;
  for (const line of help.split('\n').slice(1)) {
    const head = /^ {2}(\S+)/.exec(line);
    if (head) word = head[1];
    if (word && line.trim()) out.set(word, [...(out.get(word) ?? []), line.trimEnd()]);
  }
  return out;
}

// What the active release changed for agents against the release `since` (null: none, so everything is new), as the
// ordered units startScreen prints: the policy, workflows, task commands, hooks, what was removed, then skill files by path. `n` counts
// each policy rule, skill, workflow file, hook and task command added, changed or removed. A unit is { kind, path, lines,
// isNew, summary, listable, skill, also }: summary units (workflows, task commands, hooks, removals) never count as printed in full.
export function startChanges(project, { since = null } = {}) {
  const { active, from, before, now, then, rules, skills } = compare(project, since);
  const ids = [active.release, from].filter(Boolean);
  const units = [];
  const textOf = (snap, rel, guide) => { const t = snap.files[rel] === undefined ? null : snap.read(rel); return isText(t) ? (guide ? t.replace(HEADER, '') : t) : null; };
  // A skill is installed once for Claude and once for Codex. While one copy is left an agent still has it (hb doctor names the missing one).
  const copies = (name) => [...now.skills.values()].filter((s) => s.name === name);
  const removed = skills.removed.filter((key) => !copies(then.skills.get(key).name).length);
  let n = rules.added.length + rules.changed.length + rules.removed.length + skills.added.length + skills.changed.length + removed.length;
  // The policy file: its new and changed lines.
  if (now.policyPath) {
    const old = textOf(then, now.policyPath), cur = textOf(now, now.policyPath);
    if (cur !== null && cur !== old) units.push({ kind: 'policy', path: now.policyPath, lines: addedLines(old, cur), isNew: old === null });
  }
  // Workflow files: the steps added, removed or changed.
  const names = (snap, re) => Object.keys(snap.files).filter((f) => re.test(f));
  const WF = /^\.archon\/workflows\/(?:hornbook|harness)\/(?!\.shared\/).+\.ya?ml$/;
  for (const rel of [...new Set([...names(now, WF), ...names(then, WF)])].sort()) {
    const a = stepsOf(textOf(then, rel), ids), b = stepsOf(textOf(now, rel), ids);
    const d = diff(a, b, (x, y) => x.text === y.text);
    if (!d.added.length && !d.changed.length && !d.removed.length) continue;
    n += 1;
    const lines = [...d.added.map((id) => `  step ${id} added: ${b.get(id).first}`), ...d.changed.map((id) => `  step ${id} changed: ${b.get(id).first}`), ...d.removed.map((id) => `  step ${id} removed`)];
    units.push({ kind: 'workflow', path: rel, lines, summary: true, listable: b.size > 0 });
  }
  // Task commands: the usage lines the task script's help text gained or changed.
  const TASK = stateRel(project, 'bin/task.mjs');
  const u = diff(usageOf(textOf(then, TASK)), usageOf(textOf(now, TASK)), (x, y) => x.join('\n') === y.join('\n'));
  if (u.added.length + u.changed.length + u.removed.length) {
    n += u.added.length + u.changed.length + u.removed.length;
    const nowU = usageOf(textOf(now, TASK)), oldU = usageOf(textOf(then, TASK));
    const lines = [...u.added, ...u.changed].flatMap((w) => { const had = new Set(oldU.get(w) ?? []); return nowU.get(w).filter((l) => !had.has(l)); });
    if (lines.length) units.push({ kind: 'task', path: TASK, lines, summary: true, listable: false });
    else units.push({ kind: 'task', path: TASK, lines: [`  command${u.removed.length > 1 ? 's' : ''} removed: ${u.removed.join(', ')}`], summary: true, listable: false });
  }
  // Hooks: each hooks.json's entries added, removed or changed, and each hook script changed or new.
  const HOOKJSON = /(^|\/)hooks\/[^/]*hooks\.json$/;
  const hookFiles = (snap) => names(snap, HOOKS).filter((f) => f.startsWith('.claude/skills/') || f.startsWith('.agents/skills/'));
  for (const rel of [...new Set([...hookFiles(now), ...hookFiles(then)])].sort()) {
    const cur = textOf(now, rel), old = textOf(then, rel);
    if (cur === old) continue;
    if (HOOKJSON.test(rel)) {
      const d = diffKeys(hooksOf(old), hooksOf(cur));
      const a = hooksOf(old), b = hooksOf(cur);
      n += d.added.length + d.changed.length + d.removed.length;
      if (!(d.added.length + d.changed.length + d.removed.length)) continue;
      units.push({ kind: 'hook', path: rel, summary: true, listable: cur !== null,
        lines: [...d.added.map((k) => `  hook added: ${k}: ${b.get(k)}`), ...d.changed.map((k) => `  hook changed: ${k}: ${b.get(k)}`), ...d.removed.map((k) => `  hook removed: ${k}: ${a.get(k)}`)] });
    } else {
      n += 1;
      units.push({ kind: 'hook', path: rel, lines: [cur === null ? '  hook script removed' : old === null ? '  hook script added' : '  hook script changed'], summary: true, listable: cur !== null });
    }
  }
  // Skills the release took out, and files it took out of a skill it changed: one line each, once no copy is left.
  const gone = new Map();
  const goes = (name, rel) => { if (!gone.has(name)) gone.set(name, { kind: 'removed', path: rel, lines: [`  removed: ${name}`], summary: true, listable: false }); };
  for (const key of removed) goes(then.skills.get(key).name, then.skills.get(key).path);
  for (const key of skills.changed) {
    const s = then.skills.get(key);
    for (const rel of s.rels) {
      const page = rel.slice(s.folder.length);
      if (s.name === 'hb-guide' && page.startsWith('/guide/')) continue; // the pages stay with hb since DH-3173
      if (!copies(s.name).some((c) => now.files[`${c.folder}${page}`] !== undefined)) goes(`${s.name}${page}`, rel);
    }
  }
  units.push(...gone.values());
  // Skill files: every file of a skill folder the release added or changed whose content (guide header left out) differs.
  const found = new Map();
  for (const key of [...skills.changed, ...skills.added]) {
    const s = now.skills.get(key);
    for (const rel of s.rels) {
      const guide = s.name === 'hb-guide';
      const cur = textOf(now, rel, guide), old = textOf(then, rel, guide);
      if (cur === null || cur === old) continue;
      const sub = rel.slice(s.folder.length);
      const id = `${s.name}${sub}\n${old === null}\n${cur}`;
      const unit = { kind: 'skill', path: rel, skill: s.name, lines: addedLines(old, cur), isNew: old === null, also: [] };
      const dup = found.get(id);
      if (!dup) found.set(id, unit);
      else if (rel.startsWith('.claude/') && !dup.path.startsWith('.claude/')) { unit.also = [dup.path, ...dup.also]; found.set(id, unit); } else dup.also.push(rel);
    }
  }
  units.push(...[...found.values()].sort((x, y) => (x.path < y.path ? -1 : 1)));
  return { release: active.release, since: from, noSnapshot: !before, n, units, addedSkills: skills.added.map((k) => now.skills.get(k).name) };
}

// The count the first line of hb start gives.
export const countLine = (c) => `${c.n} policy rules, skills, workflow files, hooks and task commands changed since ${c.since ?? 'none'}`;

export const READ_NOW = 'read each of these in full now, before your next write';
export const NOTHING_TO_READ = 'no file has to be read in full now: what changed is printed above';
export const CAP = 15000;
// hb start stays below this as a whole: Claude Code's shell tool shows an agent only the first 2 KB of a longer output.
export const OUTPUT_LIMIT = 30000;

// The screen after the role rules: what changed, then the reading list. A new session gets no text printed, only the list:
// the policy and the files of its required skills. After an update the changed text is printed within the cap (a file
// whole or not at all, in order) and the list holds only the files that changed and were not printed whole, so nothing
// unchanged is read again; `newActor`: the session acted under another name before, so it also gets the skills of its
// roles now, which it may never have read. The guide's index and topic pages are there to look things up and the command help is no file:
// each has a line above the list. `pathOf(skill)` is where the session finds a skill; `hbChanged`: the hb itself changed
// since the mark. Returns the lines and `read`: every path listed or printed whole, whose rules need no second print.
export function startScreen(c, { required, pathOf, hbChanged = false, newActor = false, cap = CAP }) {
  const everything = !c.since || c.noSnapshot;
  const need = [...new Set(['hb-guide', ...required])];
  const units = everything ? c.units.filter((x) => x.kind === 'policy' || (x.kind === 'skill' && need.includes(x.skill))) : c.units;
  const out = [], shown = new Set();
  let used = 0;
  for (const x of everything ? [] : units) {
    const body = [`--- ${x.path}`, ...(x.lines.length ? x.lines : ['  (only lines were removed)'])];
    const size = body.reduce((sum, l) => sum + l.length + 1, 0);
    if (used + size > cap) break;
    out.push(...body);
    used += size;
    shown.add(x);
  }
  const whole = (x) => shown.has(x) && x.isNew && !x.summary;
  const guide = units.filter((x) => x.skill === 'hb-guide' && !x.path.endsWith('/hb-guide/SKILL.md'));
  const listed = units.filter((x) => x.kind !== 'task' && x.listable !== false && !whole(x) && !guide.includes(x));
  const printed = new Set(units.filter(whole).flatMap((x) => [x.path, ...(x.also ?? [])]));
  const roles = everything ? need : newActor ? need.filter((s) => s !== 'hb-guide') : [];
  const list = [...new Set([...listed.map((x) => x.path), ...roles.map(pathOf).filter((p) => p && !printed.has(p))])];
  const other = everything ? [...new Set(c.addedSkills)].filter((s) => !need.includes(s)) : [];
  const help = everything ? [] : [...(units.some((x) => x.kind === 'task') ? ['hb task help'] : []), ...(hbChanged ? ['hb help'] : [])];
  return {
    lines: [...out, ...(other.length ? [`other skills this release has, by name only: ${other.join(', ')}`] : []), ...(help.length ? [`commands may have changed; run this for how to call them now: ${help.join(', ')}`] : []),
      ...guideLine(guide.filter((x) => !shown.has(x)), everything), ...(list.length ? readingList(list) : [NOTHING_TO_READ])],
    read: new Set([...list, ...printed, ...listed.flatMap((x) => [x.path, ...(x.also ?? [])])]),
  };
}

// The line above the list on the guide: where its index (guide.md) is and which command prints a page. An older release holds the
// pages too (guide/): how many there are and the index for a new session, else the changed ones by name.
function guideLine(units, everything) {
  if (!units.length) return [];
  const folder = units[0].path.replace(/(\/hb-guide\/).*$/, '$1');
  const names = [...new Set(units.map((x) => x.path.split('/hb-guide/')[1]))]; // one name for a Claude and a Codex copy that differ
  const topics = names.filter((n) => n !== 'guide.md').length;
  if (!topics) return [`the guide's index${everything ? '' : ' changed and'} is not in the list below; open it when you need it: ${folder}guide.md; hb guide <page> prints a page`];
  if (!everything) return [`guide pages that changed, not in the list below; open them when you need them, in ${folder}: ${names.join(', ')}`];
  return [`guide pages, not in the list below: ${topics}; open one when you need it, from their index ${folder}guide.md`];
}

export const readingList = (list) => [READ_NOW, ...list.map((p, i) => `${i + 1}. ${p}`)];

// The list an agent reads after an update.
export function changesText(c) {
  const lines = [c.previousMissing
    ? `release ${c.release}: ${c.since ? `the project's history holds no install record of the release before it, ${c.since}` : 'no release before it is recorded'}, so read all of it before you go on`
    : `release ${c.release} against ${c.since}: read these before you go on`];
  const block = (title, items, show) => { if (items.length) lines.push(`${title}:`, ...items.map(show)); };
  block('policy rules changed', c.rules.changed, (r) => `  ${r.text}`);
  block('policy rules added', c.rules.added, (r) => `  ${r.text}`);
  block('policy rules removed', c.rules.removed, (r) => `  - ${r.name}`);
  if (c.policyText) lines.push(`policy text outside the rules changed: read ${c.policyText}`);
  block('skills changed', c.skills.changed, (s) => `  ${s.name} (${s.path})`);
  block('skills added', c.skills.added, (s) => `  ${s.name} (${s.path})`);
  block('skills removed', c.skills.removed, (s) => `  ${s.name} (${s.path})`);
  if (c.previousMissing) lines.push('read the hb-guide skill and the skill of each role you hold in full');
  else if (lines.length === 1) lines.push('no policy rule, policy text or skill changed');
  lines.push('every agent session runs `hb start --as <host>:<name>` and reads each file it lists in full before its next write');
  return lines.join('\n');
}

// --- this hb ---

// This hb: its version, a hash of its own code (bin, src, package.json), its commit when its code is committed and the
// source fingerprint of everything a release takes from it (src/identity.mjs): what a release records as its builder.
export function thisHb(options) {
  try {
    const { version, fingerprint, revision, source, sourceContent } = builderIdentity(options);
    return { version, fingerprint, revision, source, sourceContent };
  } catch { return { version: null, fingerprint: null, revision: null, source: null }; } // a copy without package.json: unknown
}

// The three versions doctor states, and what is true when they differ.
// The order of this hb and the release, as the gate decides it: the hb that activated the release counts as current
// (a rollback activates an older release on purpose), else the hb that built it.
export const releaseOrder = (me, active) => (compareHb(me, active.activatedBy) === 'same' ? 'same' : compareHb(me, active.builder));

// What hb can and cannot tell, said where the versions are shown.
export const ORDER_LIMIT = 'hb compares everything a release takes from it (its code, components/, profiles/ and the guide, as committed where hb is a git checkout); hb tells a newer hb from an older one by the version in package.json and, at the same version, by git ancestry of the two commits; an hb installed without git, or a release built from uncommitted hb files, has no commit, so at the same version it is never called older and nothing is refused';

// DH-2854: the Hornbook base that supplies a release's workflows, when its version is another than this hb's:
// { ref, version, order, line }, else null. Bases are recorded from the project down, so a Hornbook base is the last one.
// It is known by its folder (profiles/<name>) and its workflows source: a harness on hb:default, or one with workflows
// of its own, has a last base too, whose version is no Hornbook version.
export function baseOf(releaseDir, me = thisHb()) {
  try {
    const [ref, pin] = Object.entries(readJson(path.join(releaseDir, 'bases.json'), {})).at(-1) ?? [];
    if (!pin?.tag || !me.version || !/\/\/profiles\/[^/]+\/?$/.test(ref)) return null;
    if (readJson(path.join(releaseDir, RELEASE_LOCK)).components.workflows?.source?.path !== '../../components/workflows') return null;
    const order = Math.sign(compareVersions(pin.version, me.version));
    if (!order) return null;
    const step = order > 0 ? 'update hb first, before the project goes on with this base'
      : `move the base to ${me.version}: raise the version where extends names it, then run hb upgrade`;
    return { ref, version: pin.version, order: order > 0 ? 'newer' : 'older', line: `Hornbook versions differ: this hb is ${me.version}, the base that supplies the workflows is ${pin.version}; ${step}` };
  } catch { return null; } // it informs only: an unreadable record stops no update and no doctor
}

export function versionsOf(project, me = thisHb()) {
  const active = readActive(project);
  if (!active?.release) return null;
  const order = releaseOrder(me, active);
  const base = baseOf(releasePath(project, active.release), me);
  return {
    hb: hbId(me), built: hbId(active.builder), activatedBy: active.activatedBy ? hbId(active.activatedBy) : null, release: active.release, differs: order !== 'same', order,
    limit: base ? `${ORDER_LIMIT}; here policy, skills, workflows and task script come from the base, which that comparison leaves out` : ORDER_LIMIT, ...(base && { base }),
    note: { same: null,
      newer: "the project keeps working on its active release. Runs, deliveries and lanes use its verified retained host, and hb task uses its installed task script. To take the newer hb, its coordinator runs hb upgrade --bump patch when ready",
      older: 'this hb is older than the hb that built the release, so hb refuses every command but the way out until hb itself is updated',
      unknown: active.builder?.version ? `hb cannot tell which of the two is newer (${me.version ? unknownWhy(me, active.builder) : 'this hb has no readable version'}); nothing is refused` : 'the release does not record which hb built it; nothing is refused, and hb upgrade --bump patch records it' }[order],
  };
}

// What the active release installed into the project, part by part, and whether each part is current with this hb:
// 'current' (built by this hb, unchanged since), 'older' (built by an older hb), 'newer than this hb', 'unknown', or
// 'changed after activation' when a file of the part differs from what the release installed. A part that a Hornbook
// base of another version supplies names that version instead (baseOf).
const inState = (f, rel) => STATE_DIRS.some((d) => f.startsWith(`${d}/${rel}`));
const PARTS = [
  ['hooks', (f) => /^\.claude\/skills\/[^/]+\/hooks\//.test(f)],
  ['policy', (f) => /^\.claude\/skills\/[^/]+\/policy\.md$|^\.archon\/workflows\/(?:hornbook|harness)\/\.shared\/policy\.md$/.test(f)],
  ['skills and plugins for Claude Code', (f) => f.startsWith('.claude/skills/')],
  ['skills for Codex', (f) => f.startsWith('.agents/skills/')],
  ['workflows', (f) => [WORKFLOW_LAYOUT, OLD_WORKFLOW_LAYOUT].some(({ installed }) => f.startsWith(`${installed}/`))],
  ['task script', (f) => inState(f, 'bin/')],
  ['rules', (f) => inState(f, 'rules/')],
];
const FROM_BASE = new Set(['policy', 'skills and plugins for Claude Code', 'skills for Codex', 'workflows', 'task script']);
export function partsOf(project, { me = thisHb(), drift = [] } = {}) {
  const active = readActive(project);
  if (!active?.release) return [];
  const base = { same: 'current', newer: 'older', older: 'newer than this hb', unknown: 'unknown' }[releaseOrder(me, active)];
  const supplied = baseOf(releasePath(project, active.release), me);
  const owned = Object.keys(readJson(statePath(project, 'ledger.json'), { files: {} }).files ?? {});
  const changed = new Set(drift.map((p) => p.replace(/^[a-z ]+: /, '')));
  const rows = PARTS.map(([part]) => ({ part, files: [] }));
  for (const f of owned) rows[PARTS.findIndex(([, has]) => has(f))]?.files.push(f);
  const out = rows.filter((r) => r.files.length).map((r) => {
    const edited = r.files.filter((f) => changed.has(f)).length;
    return { part: r.part, files: r.files.length, state: edited ? `changed after activation (${edited} file(s))` : supplied && FROM_BASE.has(r.part) ? `from the base, version ${supplied.version}` : base };
  });
  const lock = readJson(lockPath(project), null);
  if (lock) out.push({ part: 'lock', files: 1, state: lock.fingerprint && lock.fingerprint !== active.lockFingerprint ? "not the active release's lock" : base });
  return out;
}

// --- the projects this hb has run in ---

// One file under the hb home lists every project an hb command ran in: its path, its repository identity (the origin
// URL, else the git folder), the hb that last ran there, its active release and when. Machine-local, never committed.
export const projectsFile = (env = process.env) => path.join(storeDir(env), 'projects.json');

export function identityOf(project) {
  const dir = commonDir(project);
  if (!dir) return path.resolve(project);
  try {
    const value = fs.readFileSync(path.join(dir, 'config'), 'utf8').match(/\[remote "origin"\][^[]*?\burl\s*=[ \t]*(\S.*)$/m)?.[1];
    // Git puts an address with # or ; in quotes, escapes quotes and backslashes, and takes an unquoted # or ; for a comment.
    const url = value?.replace(/(\\.)|"((?:\\.|[^"\\])*)"|\s*[#;].*/g, (_, escaped, quoted) => escaped ?? quoted ?? '').trim().replace(/\\(.)/g, '$1');
    // Git reads an address without a scheme, a host or a leading slash from the folder that holds .git, so its words alone
    // name another repository per project.
    if (url) return /^[^\\/]*:|^[\\/]/.test(url) ? url : path.resolve(path.basename(dir) === '.git' ? path.dirname(dir) : project, url);
  } catch { /* no config file: the folder names the project */ }
  return path.resolve(dir);
}

const LOCK_WAIT_MS = 3000;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// withLock refuses at once a lock another process holds; the writers of the project list and of the
// notes between projects wait for it a bounded few seconds instead.
export function withProjectsLock(file, fn) {
  const deadline = performance.now() + LOCK_WAIT_MS;
  for (;;) {
    try { return withLock(file, fn); } catch (e) {
      if (e.code !== 'lock-held' || performance.now() >= deadline) throw e;
      pause(50);
    }
  }
}

// The project folder in the repository's primary checkout (DH-2248): the workflow route's primary, at the folder's place
// below the worktree root, accepted only when it owns the shared Git directory, as the event feed proves it; null when
// it cannot be proven (no git, a linked worktree of a bare repository, an unprovable separate Git directory).
export function primaryOf(project) {
  try {
    const { primary, checkout } = workflowConfig(project, routeGit);
    const common = commonDir(checkout);
    if (!common || fs.realpathSync(gitDirOf(primary)) !== fs.realpathSync(common)) return null;
    return path.join(primary, path.relative(checkout, fs.realpathSync(project)));
  } catch { return null; }
}

const activeOf = (dir) => { try { return readActive(dir); } catch { return null; } };

// Records this command under the primary checkout and its release when that checkout has one, else under the folder the
// command ran in, so a linked worktree that comes and goes never moves the entry; returns an error text when the list
// cannot be read or written (the command goes on).
export function touchProject(project, { env = process.env, me = thisHb(), now = new Date().toISOString() } = {}) {
  const primary = primaryOf(project);
  const primaryActive = primary && activeOf(primary);
  const [where, active] = primaryActive?.release ? [primary, primaryActive] : [path.resolve(project), activeOf(project)];
  if (!active?.release) return null;
  const file = projectsFile(env);
  try {
    return withProjectsLock(`${file}.lock`, () => {
      const list = readJson(file, { projects: [] });
      const identity = identityOf(project);
      // An entry naming the same folder goes too: a nested project's identity is its own folder, which differs per checkout.
      const projects = (Array.isArray(list.projects) ? list.projects : []).filter((p) => p.identity !== identity && p.path !== where);
      writeJsonAtomic(file, { projects: [...projects, { identity, path: where, hb: { version: me.version, fingerprint: me.fingerprint, source: me.source, sourceContent: me.sourceContent }, release: active.release, builder: active.builder ?? null, activatedBy: active.activatedBy ?? null, at: now }] });
      return null;
    });
  } catch (e) { return `cannot record this project in ${file}: ${e.message.split('\n')[0]}`; }
}

// An entry of the list is this project's when its path field is the project folder or that folder in the primary checkout:
// the identity key (the origin URL) changes once hb uninstall --all has removed origin, so it cannot find the entry then.
// The primary is found once, before the list's lock, so no git runs per entry or while the lock is held.
const listedHere = (project) => {
  const here = new Set([path.resolve(project), primaryOf(project)].filter(Boolean));
  return (p) => typeof p?.path === 'string' && here.has(path.resolve(p.path));
};
const listedEntries = (env) => { const list = readJson(projectsFile(env), { projects: [] }); return { list, entries: Array.isArray(list.projects) ? list.projects : [] }; };

// The list's entries for this project folder. Reads only; a missing or unreadable file has none.
export const listedProjects = (project, { env = process.env } = {}) => listedEntries(env).entries.filter(listedHere(project));

// hb uninstall --all --yes drops this project's entries (DH-887); other projects' entries stay. Returns how many it dropped and
// throws when the file cannot be written.
export function forgetProject(project, { env = process.env } = {}) {
  const file = projectsFile(env);
  const mine = listedHere(project);
  return withProjectsLock(`${file}.lock`, () => {
    const { list, entries } = listedEntries(env);
    const kept = entries.filter((p) => !mine(p));
    if (kept.length === entries.length) return 0;
    writeJsonAtomic(file, { ...list, projects: kept });
    return entries.length - kept.length;
  });
}

// hb projects: projects whose folders still exist, with its release against this hb: behind when an older hb built it.
export function projectsList({ env = process.env, me = thisHb() } = {}) {
  const { entries } = listedEntries(env);
  const state = { same: 'current', newer: 'behind', older: 'ahead', unknown: 'unknown' };
  return entries.filter((p) => {
    try { return fs.statSync(p.path).isDirectory(); } catch { return false; }
  }).map((p) => ({
    path: p.path, identity: p.identity, release: p.release ?? null, hb: hbId(p.hb), state: state[releaseOrder(me, { builder: p.builder ?? p.hb, activatedBy: p.activatedBy })], at: p.at ?? null,
  })).sort((a, b) => (a.path < b.path ? -1 : 1));
}
export const projectsText = (rows) => (rows.length
  ? rows.map((p) => `${p.state.padEnd(8)} ${p.path}  release ${p.release ?? 'none'}  last hb ${p.hb}  at ${p.at ?? '-'}`).join('\n')
  : 'hb has not run a command in a project yet');
