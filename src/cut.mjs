// hb cut: the commands and release notes that publish a soaked version. It checks the soak, lists the tasks delivered since
// the previous published version (the newest v<x.y.z> tag on origin) and prints the tag, push and GitHub release commands.
// The notes are the version's entry in CHANGELOG.md at the commit, else that list of tasks; the GitHub command names a file
// with them in the system's temporary folder. It tags, pushes and publishes nothing; its fetches move only remote-tracking
// refs, as every hb read does. A refusal names every cause and prints no command to run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { originRoute } from '../components/backlog/lib/remotes.mjs';
import { fetchBranch, runRoute, taskScript } from './archon.mjs';
import { showState, statePath } from './names.mjs';
import { readActive, readRelease } from './project.mjs';
import { originPushOff } from './origin-push.mjs';
import { holds } from './promote.mjs';
import { soak, soakLines } from './soak.mjs';
import { exists, git, run } from './util.mjs';
import { versionNotes } from './version-notes.mjs';

const FULL = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;
const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/;
const GITHUB = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;
const short = (sha) => String(sha).slice(0, 12);
const why = (r) => r.stderr.trim() || `git exited ${r.status}`;
export const NOT_CHECKED = [
  'the sweep of everything that becomes public (files, history, commit messages, ledger) for secrets and private material',
  'the cold-start trial: a fresh install from the commit to tag',
  'the update trial: an existing project updated to the commit to tag',
  "the owner's current instruction to publish",
];

// origin's v<x.y.z> tags, each { name, commit, parts }, newest first, and every tag name origin holds; peeled (^{}) lines
// name the commit an annotated tag points at.
function originTags(project) {
  const r = git(project, 'ls-remote', '--tags', 'origin');
  if (!r.ok) return { error: `cannot list origin's tags: ${why(r)}` };
  const commits = new Map();
  for (const line of r.stdout.split('\n').filter(Boolean)) {
    const [sha, ref] = line.split('\t');
    const name = ref.replace(/^refs\/tags\//, '').replace(/\^\{\}$/, '');
    if (ref.endsWith('^{}') || !commits.has(name)) commits.set(name, sha);
  }
  const published = [...commits].filter(([name]) => VERSION.test(name)).map(([name, commit]) => ({ name, commit, parts: name.match(VERSION).slice(1).map(Number) }))
    .sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2]);
  return { names: new Set(commits.keys()), published };
}

// Each receipt's parsed JSON at the ledger commit, in one `git cat-file --batch`; null for one that cannot be read.
export function readReceipts(project, ledger, files) {
  if (!files.length) return [];
  const r = run('git', ['cat-file', '--batch'], { cwd: project, input: Buffer.from(files.map((f) => `${ledger}:${f}\n`).join('')), encoding: 'buffer', allowFail: true });
  const out = Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.alloc(0);
  let at = 0;
  return files.map(() => {
    const end = out.indexOf(10, at);
    if (end < 0) return null;
    const header = out.subarray(at, end).toString('utf8').split(' ');
    at = end + 1;
    if (header[1] !== 'blob') return null;
    const size = Number(header[2]);
    const body = out.subarray(at, at + size).toString('utf8');
    at += size + 1;
    try { return JSON.parse(body); } catch { return null; }
  });
}

// The commit of the private integration branch that stands for `commit`: itself when that branch holds it, else the newest
// one with the same files (a release commit has no private history behind it), or null. An older match would lose tasks.
function privateCommit(project, ref, commit) {
  if (holds(project, ref, commit) === true) return commit;
  const tree = git(project, 'rev-parse', '--verify', '--quiet', `${commit}^{tree}`).stdout.trim();
  const log = tree && git(project, 'log', '--date-order', '--format=%H %T', ref).stdout.split('\n').find((l) => l.endsWith(` ${tree}`));
  return log ? log.split(' ')[0] : null;
}

// Runs fn with every git process this one starts, the task script's ledger fetches and the soak's included, set to follow
// no tags: git's tag following would create local tags, and this command changes no tag or branch ref.
function followingNoTags(fn) {
  const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const set = { GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: 'remote.origin.tagOpt', [`GIT_CONFIG_VALUE_${n}`]: '--no-tags' };
  const saved = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

// Writes the notes to a file of their own in the system's temporary folder; returns its path with forward slashes, which
// Bash and PowerShell both take on Windows.
function notesFile(notes) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hb-cut-')), 'notes.md');
  fs.writeFileSync(file, notes);
  return file.split(path.sep).join('/');
}

// { ok: true, lines, notes } for a version that can be published, or { ok: false, causes } naming every reason it cannot.
export const cut = (project, opts) => followingNoTags(() => cutting(project, opts));

function cutting(project, { commit, release, since, workFault = [], urgent, now = new Date() }) {
  if (!exists(statePath(project, 'bin/task.mjs'))) throw new Error('this project has no harness backlog to read; run hb apply');
  if (urgent !== undefined && !String(urgent).trim()) throw new Error('--urgent needs the reason in words');
  const causes = [];
  if (!FULL.test(commit ?? '')) return { ok: false, causes: [`${commit} is not a full commit id; name the commit by its full hash so the tag cannot move`] };

  // One fresh read of the ledger; the task list is pinned to the same commit.
  const { ledger, history } = taskScript(project, ['history', '--json'], { env: { ...process.env, HB_FETCH_WINDOW: '0' } });
  const listed = taskScript(project, ['list', '--json', '--ref', ledger]);
  const integration = listed.settings?.integration;

  // The commit: on origin's integration branch, holding the named release as the active one.
  const route = runRoute(project);
  const fetched = (from) => {
    const f = fetchBranch(project, integration, from);
    if (!f.ref) causes.push(f.missing ? `${from.alias} has no branch ${integration}` : f.invalid ? `${integration} is not a branch name` : `cannot fetch ${integration} from ${from.alias}: ${f.error}`);
    return f.ref;
  };
  let privateRef = null;
  if (!integration) causes.push('the ledger names no integration branch (its integration setting)');
  else {
    const ref = fetched(originRoute);
    if (ref) {
      const on = holds(project, ref, commit);
      if (on !== true) causes.push(on === false ? `${commit} is not on origin/${integration}` : `cannot compare ${commit} with origin/${integration}: ${on}`);
    }
    if (route.key) privateRef = fetched(route);
  }
  const id = release ?? readActive(project).release;
  let version = null;
  if (!id) causes.push('no release is active here; name one with --release <release-id>');
  else {
    const shown = showState((spec) => git(project, 'show', spec), commit, 'active.json');
    let named;
    try { named = shown.status === 0 ? JSON.parse(shown.stdout).release : undefined; } catch { named = undefined; }
    if (named !== id) causes.push(named === undefined ? `${commit} holds no readable active.json in its state folder` : `the active.json at ${short(commit)} names release ${named}, not ${id}`);
    const r = readRelease(project, id);
    if (!r.release) causes.push(`release ${id} cannot be read: ${r.missing ? 'it is not installed here' : 'its files do not match its release.json'}`);
    else if (typeof r.release.version !== 'string' || !git(project, 'check-ref-format', `refs/tags/v${r.release.version}`).ok) causes.push(`release ${id} has no usable version in its release.json`);
    else version = r.release.version;
  }

  // The tag must be new on origin and here; the previous published version starts the notes' range.
  const tag = version && `v${version}`;
  const tags = originTags(project);
  if (tags.error) causes.push(tags.error);
  if (tag && tags.names?.has(tag)) causes.push(`tag ${tag} already exists on origin`);
  if (tag && git(project, 'rev-parse', '--verify', '--quiet', `refs/tags/${tag}`).ok) causes.push(`tag ${tag} already exists here`);
  let from = null;
  if (since !== undefined) {
    const r = git(project, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${since}^{commit}`);
    if (r.ok) from = { label: since, commit: r.stdout.trim() };
    else causes.push(`--since ${since} is not a commit or tag here`);
  } else if (tags.published?.length) {
    const p = tags.published[0];
    if (git(project, 'cat-file', '-e', `${p.commit}^{commit}`).ok) from = { label: p.name, commit: p.commit };
    else causes.push(`the previous published version ${p.name} names commit ${p.commit}, which this clone does not hold; fetch it or name the start with --since`);
  } else if (tags.published) causes.push('origin has no published version (no v<x.y.z> tag); name the start of the notes with --since <commit-or-tag>');

  // On a private route the integrated commits lie on the private branch, so the range runs between its commits. Without one
  // for the end the notes stay as they are, with a warning; without one for the start alone they would name every task.
  const privateBranch = `${route.alias}/${integration}`;
  const end = privateRef && privateCommit(project, privateRef, commit);
  const start = end && from && privateCommit(project, privateRef, from.commit);
  if (end && from && !start) causes.push(`no commit of ${privateBranch} has the files of ${from.label} (${short(from.commit)}), so the start of the notes is unknown; name one of its commits with --since <commit-or-tag>`);

  let soaked = null;
  if (id) {
    try { soaked = soak(project, { release: id, workFault, now }); } catch (e) { causes.push(e.message.split('\n')[0]); }
    if (soaked && !soaked.ok && urgent === undefined) causes.push(`${id} has not soaked; not met: ${soaked.conditions.filter((c) => !c.met).map((c) => c.name).join('; ')}`);
  }
  if (causes.length) return { ok: false, causes };

  // Each task once, by its last verify or direct receipt, when its integrated commit lies in the range.
  const range = git(project, 'rev-list', `${start || from.commit}..${end || commit}`);
  if (!range.ok) return { ok: false, causes: [`cannot list the commits from ${from.label} to ${short(commit)}: ${why(range)}`] };
  const inRange = new Set(range.stdout.split('\n').filter(Boolean));
  const last = new Map();
  for (const r of history) if ((r.type === 'verify' || r.type === 'direct') && r.task !== '*') last.set(r.task, r.receipt);
  const titles = new Map(listed.tasks.map((t) => [t.id, t.title]));
  const read = readReceipts(project, ledger, [...last.values()]);
  const delivered = [], unreadable = [];
  [...last.keys()].forEach((task, i) => {
    const integrated = read[i]?.integrated;
    if (typeof integrated !== 'string' || !FULL.test(integrated)) unreadable.push(task);
    else if (inRange.has(integrated)) delivered.push(task);
  });

  const tasks = [
    `Delivered since ${from.label}:`,
    ...(delivered.length ? delivered.map((t) => `- ${t} ${titles.get(t) ?? '(title not on the ledger)'}`) : ['- no task']),
  ].join('\n');
  const repository = git(project, 'config', '--get', 'remote.origin.url').stdout.trim().match(GITHUB)?.[1];
  const changelog = git(project, 'show', `${commit}:CHANGELOG.md`);
  const entry = changelog.ok ? versionNotes(changelog.stdout, version, repository) : null;
  const notes = `${urgent !== undefined ? `Urgent: ${String(urgent).trim()}\n\n` : ''}${entry ?? tasks}`;
  const file = repository && notesFile(notes);
  const commands = [
    `git tag -a ${tag} ${commit} -m ${tag}`,
    // While hb keeps a push to origin off, the owner pushes to origin's address; Bash and PowerShell both fill it in.
    `git push ${originPushOff(project) ? '"$(git remote get-url origin)"' : 'origin'} ${tag}`,
    // Bash and PowerShell both read either quoted form as written; double quotes only for a path with an apostrophe.
    ...(file ? [`gh release create ${tag} --verify-tag --title ${tag} --notes-file ${file.includes("'") ? `"${file}"` : `'${file}'`}`] : []),
  ];
  return {
    ok: true,
    notes,
    lines: [
      `hb cut ${commit}: read only${file ? `, apart from the notes file ${file}` : ''}; nothing was tagged, pushed or published`, '',
      ...soakLines(soaked),
      ...(soaked.ok ? [] : [`publishing before the soak for the urgent reason given: ${String(urgent).trim()}`]), '',
      ...(changelog.ok && !entry ? [`CHANGELOG.md at ${short(commit)} has no text for ${version}; the notes are the list of tasks`, ''] : []),
      `version ${tag} of release ${id}, notes from ${entry ? `CHANGELOG.md at ${short(commit)}:` : `${from.label} (${short(from.commit)}) to ${short(commit)}:`}`, '', notes, '',
      ...(entry ? ['not part of the notes, for comparison:', ...tasks.split('\n'), ''] : []),
      ...(unreadable.length ? [`warning: not in the list of tasks, their last verify or direct receipt names no readable integrated commit: ${unreadable.join(', ')}`, ''] : []),
      ...(privateRef && !end ? [`warning: the list of tasks may leave out delivered ones: no commit of ${privateBranch} has the files of ${short(commit)}`, ''] : []),
      "on the owner's current instruction to publish, run:",
      ...commands, '',
      'not checked here; the coordinator does these before publishing:',
      ...NOT_CHECKED.map((s) => `- ${s}`),
    ],
  };
}
