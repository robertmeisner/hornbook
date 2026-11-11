// What a release changed for agents (the shipped policy's rules and the skills), the hb that runs, and the list of
// projects this hb has run in. An agent believes the rules it learnt before, so after an update it reads what changed.
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { builderIdentity, compareHb, hbId, unknownWhy } from './identity.mjs';
import { readActive } from './project.mjs';
import { git, readJson, sha256, userHome, writeJsonAtomic } from './util.mjs';

export { compareHb, compareVersions, hbId } from './identity.mjs';

// --- what a release changed ---

// A release's content as the project holds it: the install ledger (.harness/ledger.json, committed with the project)
// names every file the release installed and its hash, so what changed is read from the project and its history, not
// from .harness/releases/, which is ignored in some projects and absent in worktrees and fresh clones.

// The generated hb-guide names its release in three header lines; they are left out, so a new release id alone is no change.
const HEADER = /^- (Release|Lock fingerprint|Builder version): .*$/gm;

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
    const s = skills.get(m[1]) ?? { name: m[1].split('/').pop(), path: `${m[1]}/SKILL.md`, parts: [] };
    s.parts.push(`${m[2]} ${content}`);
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
  return { skills, rules, prose: prose.join('\n'), policyPath };
}

// The install ledger of `release` and the commit that holds it, from the project's history of .harness/ledger.json:
// one search for the commits that added or removed the release's id there (newest first), then at most a few reads.
function ledgerAt(project, release) {
  const log = git(project, 'log', '--format=%H', '-S', JSON.stringify(release), '--', '.harness/ledger.json');
  for (const commit of log.ok ? log.stdout.split('\n').filter(Boolean).slice(0, 6) : []) {
    const shown = git(project, 'show', `${commit}:.harness/ledger.json`);
    try { const l = JSON.parse(shown.stdout); if (shown.ok && l.release === release) return { commit, files: { ...l.files, ...l.preexisting } }; } catch { /* not a ledger */ }
  }
  return null;
}

const diff = (a, b, same) => ({
  added: [...b.keys()].filter((k) => !a.has(k)).sort(),
  changed: [...b.keys()].filter((k) => a.has(k) && !same(a.get(k), b.get(k))).sort(),
  removed: [...a.keys()].filter((k) => !b.has(k)).sort(),
});

// The policy rules, the policy's other text and the skills the active release added, changed or removed against `since`
// (default: the release before it). When the project's history holds no ledger of that release, everything is to be read.
export function releaseChanges(project, { since } = {}) {
  const active = readActive(project);
  if (!active.release) throw new Error('no active release in this project; run hb apply first');
  const ledger = readJson(path.join(project, '.harness/ledger.json'), null);
  if (!ledger || ledger.release !== active.release) throw new Error(`the install ledger (.harness/ledger.json) does not record ${active.release}; run hb doctor`);
  const now = snapshotOf({ ...ledger.files, ...ledger.preexisting }, (rel) => { try { return fs.readFileSync(path.join(project, rel), 'utf8'); } catch { return null; } });
  const from = since ?? active.previous ?? null;
  const before = from ? ledgerAt(project, from) : null;
  const then = before ? snapshotOf(before.files, (rel) => { const s = git(project, 'show', `${before.commit}:${rel}`); return s.ok ? s.stdout : null; }) : { skills: new Map(), rules: new Map(), prose: '' };
  const rules = diff(then.rules, now.rules, (x, y) => x === y);
  const skills = diff(then.skills, now.skills, (x, y) => x.hash === y.hash);
  const show = (map) => (k) => ({ name: map.get(k).name, path: map.get(k).path });
  return {
    release: active.release, since: from, previousMissing: !before,
    rules: { added: rules.added.map((name) => ({ name, text: now.rules.get(name) })), changed: rules.changed.map((name) => ({ name, text: now.rules.get(name) })), removed: rules.removed.map((name) => ({ name })) },
    policyText: before && then.prose !== now.prose ? now.policyPath : null,
    skills: { added: skills.added.map(show(now.skills)), changed: skills.changed.map(show(now.skills)), removed: skills.removed.map(show(then.skills)) },
  };
}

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
  lines.push('then: hb start --as <host>:<name> prints your role card and marks this agent session as knowing this release');
  return lines.join('\n');
}

// --- this hb ---

// This hb: its version, a hash of its own code (bin, src, package.json), its commit when its code is committed and the
// source fingerprint of everything a release takes from it (src/identity.mjs): what a release records as its builder.
export function thisHb() {
  try {
    const { version, fingerprint, revision, source } = builderIdentity();
    return { version, fingerprint, revision, source };
  } catch { return { version: null, fingerprint: null, revision: null, source: null }; } // a copy without package.json: unknown
}

// The three versions doctor states, and what is true when they differ.
// The order of this hb and the release, as the gate decides it: the hb that activated the release counts as current
// (a rollback activates an older release on purpose), else the hb that built it.
export const releaseOrder = (me, active) => (compareHb(me, active.activatedBy) === 'same' ? 'same' : compareHb(me, active.builder));

// What hb can and cannot tell, said where the versions are shown.
export const ORDER_LIMIT = 'hb compares everything a release takes from it (its code, components/, profiles/ and the guide, as committed where hb is a git checkout); hb tells a newer hb from an older one by the version in package.json and, at the same version, by git ancestry of the two commits; an hb installed without git, or a release built from uncommitted hb files, has no commit, so at the same version it is never called older and nothing is refused';

export function versionsOf(project, me = thisHb()) {
  const active = readActive(project);
  if (!active?.release) return null;
  const order = releaseOrder(me, active);
  return {
    hb: hbId(me), built: hbId(active.builder), activatedBy: active.activatedBy ? hbId(active.activatedBy) : null, release: active.release, differs: order !== 'same', order, limit: ORDER_LIMIT,
    note: { same: null,
      newer: "the project's release is older than this hb, so hb refuses every command but the way out until the project is updated: its coordinator runs hb upgrade --bump patch",
      older: 'this hb is older than the hb that built the release, so hb refuses every command but the way out until hb itself is updated',
      unknown: active.builder?.version ? `hb cannot tell which of the two is newer (${me.version ? unknownWhy(me, active.builder) : 'this hb has no readable version'}); nothing is refused` : 'the release does not record which hb built it; nothing is refused, and hb upgrade --bump patch records it' }[order],
  };
}

// What the active release installed into the project, part by part, and whether each part is current with this hb:
// 'current' (built by this hb, unchanged since), 'older' (built by an older hb), 'newer than this hb', 'unknown', or
// 'changed after activation' when a file of the part differs from what the release installed.
const PARTS = [
  ['hooks', (f) => /^\.claude\/skills\/[^/]+\/hooks\//.test(f)],
  ['policy', (f) => /^\.claude\/skills\/[^/]+\/policy\.md$|^\.archon\/workflows\/harness\/\.shared\/policy\.md$/.test(f)],
  ['skills and plugins for Claude Code', (f) => f.startsWith('.claude/skills/')],
  ['skills for Codex', (f) => f.startsWith('.agents/skills/')],
  ['workflows', (f) => f.startsWith('.archon/workflows/harness/')],
  ['task script', (f) => f.startsWith('.harness/bin/')],
  ['rules', (f) => f.startsWith('.harness/rules/')],
];
export function partsOf(project, { me = thisHb(), drift = [] } = {}) {
  const active = readActive(project);
  if (!active?.release) return [];
  const base = { same: 'current', newer: 'older', older: 'newer than this hb', unknown: 'unknown' }[releaseOrder(me, active)];
  const owned = Object.keys(readJson(path.join(project, '.harness/ledger.json'), { files: {} }).files ?? {});
  const changed = new Set(drift.map((p) => p.replace(/^[a-z ]+: /, '')));
  const rows = PARTS.map(([part]) => ({ part, files: [] }));
  for (const f of owned) rows[PARTS.findIndex(([, has]) => has(f))]?.files.push(f);
  const out = rows.filter((r) => r.files.length).map((r) => {
    const edited = r.files.filter((f) => changed.has(f)).length;
    return { part: r.part, files: r.files.length, state: edited ? `changed after activation (${edited} file(s))` : base };
  });
  const lock = readJson(path.join(project, 'harness.lock.json'), null);
  if (lock) out.push({ part: 'lock', files: 1, state: lock.fingerprint && lock.fingerprint !== active.lockFingerprint ? "not the active release's lock" : base });
  return out;
}

// --- the projects this hb has run in ---

// One file under the hb home lists every project an hb command ran in: its path, its repository identity (the origin
// URL, else the git folder), the hb that last ran there, its active release and when. Machine-local, never committed.
export const projectsFile = (env = process.env) => path.join(userHome(env), '.dev-harness', 'projects.json');

function identityOf(project) {
  const dir = commonDir(project);
  if (!dir) return path.resolve(project);
  try {
    const url = fs.readFileSync(path.join(dir, 'config'), 'utf8').match(/\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/)?.[1];
    if (url) return url;
  } catch { /* no config file: the folder names the project */ }
  return path.resolve(dir);
}

// Records this command; returns an error text when the list cannot be read or written (the command goes on).
export function touchProject(project, { env = process.env, me = thisHb(), now = new Date().toISOString() } = {}) {
  let active = null;
  try { active = readActive(project); } catch { active = null; }
  if (!active?.release) return null;
  const file = projectsFile(env);
  try {
    const list = readJson(file, { projects: [] });
    const identity = identityOf(project);
    const projects = (Array.isArray(list.projects) ? list.projects : []).filter((p) => p.identity !== identity);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, { projects: [...projects, { identity, path: path.resolve(project), hb: { version: me.version, fingerprint: me.fingerprint, source: me.source }, release: active.release, builder: active.builder ?? null, activatedBy: active.activatedBy ?? null, at: now }] });
    return null;
  } catch (e) { return `cannot record this project in ${file}: ${e.message.split('\n')[0]}`; }
}

// hb projects: every project the list holds, with its release against this hb: behind when an older hb built it.
export function projectsList({ env = process.env, me = thisHb() } = {}) {
  const list = readJson(projectsFile(env), { projects: [] });
  const state = { same: 'current', newer: 'behind', older: 'ahead', unknown: 'unknown' };
  return (Array.isArray(list.projects) ? list.projects : []).map((p) => ({
    path: p.path, identity: p.identity, release: p.release ?? null, hb: hbId(p.hb), state: state[releaseOrder(me, { builder: p.builder ?? p.hb, activatedBy: p.activatedBy })], at: p.at ?? null,
  })).sort((a, b) => (a.path < b.path ? -1 : 1));
}
export const projectsText = (rows) => (rows.length
  ? rows.map((p) => `${p.state.padEnd(8)} ${p.path}  release ${p.release ?? 'none'}  last hb ${p.hb}  at ${p.at ?? '-'}`).join('\n')
  : 'hb has not run a command in a project yet');
