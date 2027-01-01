import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { routeIntegration } from './app-worktrees.mjs';
import { applySetup, setupLines, setupRoute, setupTransfer, stageSetup as runStageSetup } from './apply.mjs';
import { observeUi, registerProviders, uiLine } from './archon.mjs';
import { runRoute, taskScript } from './task-branch.mjs';
import { buildRelease, builderIdentity, lockProject } from './build.mjs';
import { componentChanges } from './component-changes.mjs';
import { bumpThenForce, forceTaken } from './doctor.mjs';
import { planLines, projectPlan, releasePlan } from './diff.mjs';
import { checkSourcePayload, ownCheckout, refuseShared, releaseFailure, restoreReleaseFiles, saveReleaseFiles, sourceAgrees } from './source-release.mjs';
import { baseOf, releaseOrder } from './changes.mjs';
import { localRemotePath } from './edit.mjs';
import { readyIntegrations } from './integrate.mjs';
import { ensureIntegrationAllow } from './manifest.mjs';
import { providerProfileFacts } from './models.mjs';
import { manifestName, OLD_WORKFLOW_LAYOUT, stateRel, WORKFLOW_LAYOUT, workflowLayout, workflowMigration, statePath } from './names.mjs';
import { syncOriginPush } from './origin-push.mjs';
import { activate, install, needsStateReconciliation, readActive, releasePath } from './project.mjs';
import { enabledTools, installMissing, providerPlan, releaseProviders, toolPath } from './tools.mjs';
import { exists, git, readJson, run, sha256, treeHash } from './util.mjs';
import { validateRelease } from './validate.mjs';
import { replayRuns, replayText } from './replay.mjs';
import { deriver, heldMoves } from './upgrade-held.mjs';
import { markUpgrade } from './upgrade-mark.mjs';
import { commonDir, openCache, readAnswers } from '../components/backlog/lib/cache.mjs';
import { bashQuote } from '../components/backlog/lib/git-objects.mjs';
import { parseQuestions } from '../components/backlog/lib/goals.mjs';
import { ended, STAGE } from '../components/backlog/lib/state.mjs';
import { BRANCH, fetchLedger, git as routeGit, readLedger } from '../components/backlog/lib/ledger.mjs';
import { pushWorkflowRefs, resolveWorkflowRoute, splitRoutingRefusal } from '../components/backlog/lib/remotes.mjs';

// Whether two folders hold the same files with the same bytes.
function sameFiles(a, b) {
  const list = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort();
  const names = list(a);
  return names.join('\0') === list(b).join('\0') && names.every((f) => fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f))));
}

export function ledgerInputs(project, preview = false, config) {
  // On a private workflow route the ledger is the one the route tracks, never origin's (DH-1076).
  const route = config ? resolveWorkflowRoute(project, config, routeGit) : runRoute(project);
  const listed = git(project, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes/origin', ...(route.prefix ? [route.prefix] : []));
  if (!listed.ok && /not a git repository/.test(listed.stderr)) return { route };
  if (!listed.ok) throw new Error(`cannot read backlog refs: ${listed.stderr.trim()}`);
  const refs = new Map(listed.stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => { const [sha, ref] = line.split(' '); return [ref, sha]; }));
  const commit = refs.get(route.ref(BRANCH)) ?? refs.get(`refs/heads/${route.branch}`);
  if (preview && listed.stderr.trim()) throw new Error('incomplete refs');
  return { route, refs, commit };
}

export async function checkLedger(project, active, candidate, { preview = false, snapshot, activeDir, patches, beforeDiff } = {}) {
  const { route, refs, commit } = snapshot ?? ledgerInputs(project, preview) ?? {};
  if (!commit) return;
  if (!active.release) throw new Error('existing backlog has no active reader; restore the previous release before upgrading');
  const load = async (dir, label) => {
    try {
      for (const file of ['bin/lib/state.mjs', 'bin/lib/ledger.mjs']) if (!exists(path.join(dir, file))) throw new Error(`missing ${file}`);
      const state = await import(pathToFileURL(path.join(dir, 'bin/lib/state.mjs')).href);
      const ledger = await import(pathToFileURL(path.join(dir, 'bin/lib/ledger.mjs')).href);
      if (typeof state.buildModel !== 'function' || typeof state.deriveTask !== 'function' || typeof ledger.readLedger !== 'function') throw new Error('incompatible reader API');
      return { state, ledger, label };
    } catch (e) { throw new Error(`${label} backlog reader unavailable or incompatible: ${e.message}`); }
  };
  activeDir ??= releasePath(project, active.release);
  // An upgrade is the way off a release older than private routing. Neither reader is given the route there, as such a
  // release knows only origin and the stages would differ for that alone. A preview cannot judge the task tips that way.
  const unsplit = route.key ? [activeDir, candidate].map((dir) => splitRoutingRefusal(path.join(dir, 'bin/lib/remotes.mjs'), 'backlog reader')).find(Boolean) : null;
  if (preview && unsplit) throw unsplit;
  const old = await load(activeDir, 'active');
  const next = await load(candidate, 'candidate');
  // Loaded here, not at the top: a retained host (host.mjs) holds only components/backlog/lib.
  let answerMark, readMark, compareTasks, deriveFacts;
  if (preview) ({ compareTasks, deriveFacts } = await import('./upgrade-findings.mjs'));
  else ({ answerMark, readMark } = await import('../components/backlog/task.mjs'));
  // An older release may lack a file a mark names; without a mark nothing is lent.
  const markOf = (mark, dir) => { try { return mark(path.join(dir, 'bin')); } catch { return null; } };
  const hashOf = (dir) => treeHash(path.join(dir, 'bin')); // The task script's own hash, which names its cache folder.
  // The list ordinary commands keep, read only, while the code that reads it is this hb's own (DH-2630).
  const list = !preview && markOf(readMark, activeDir) === readMark() ? openCache(commonDir(project), hashOf(activeDir), route.key, { readOnly: true }) : null;
  const snap = snapshot?.ledger ?? readLedger(project, commit, list);
  const files = new Map(snap.files.map(([p, , content]) => [p, content]));
  const order = () => new Map(snap.order.map(([p, index, sha]) => [p, { index, commit: sha }]));
  const expected = [...files.keys()].filter((p) => /^tasks\/[^/]+\.md$/.test(p));
  // The answers kept on disk, read only: a reader's own, or another version's (DH-2000, DH-2004), whose `o` and `v` answers
  // (state.mjs, pointKey) are lent only by the same deciding code (DH-2333), and its `d` answers by the same read mark
  // (DH-2852). Each reader keeps its own new answers.
  const store = (dir) => {
    const own = new Map();
    const kept = readAnswers(commonDir(project), hashOf(dir), route.key, markOf(answerMark, dir), markOf(readMark, dir));
    return { answer: (k) => (own.has(k) ? own.get(k) : kept.answer(k)), remember: (k, v) => own.set(k, v) };
  };
  const stages = (reader, kept = null, derive = true) => {
    try {
      const model = reader.state.buildModel(new Map(files), order());
      if (!(model.tasks instanceof Map) || !Array.isArray(model.errors)) throw new Error('incompatible model');
      if (model.errors.length) throw new Error(model.errors.join('; '));
      const parsed = [...model.tasks.values()].map((t) => t.file);
      if (parsed.length !== expected.length || expected.some((f) => !parsed.includes(f))) throw new Error('missing or duplicate task files');
      if (!derive) return null;
      if (!unsplit) model.route = route;
      model.refs = new Map(refs);
      model.commit = commit;
      model.ask = kept ? reader.state.asker(project, kept) : reader.state.asker(project);
      // A reader that exports a point reader reads old commits through its own; an older one gets whole snapshots.
      if (typeof reader.ledger.pointReader === 'function') model.point = reader.ledger.pointReader(project);
      else model.history = (at) => reader.ledger.readLedger(project, at, null);
      if (preview) return deriveFacts(reader.state, model, project, !!patches, beforeDiff);
      const memo = new Map(), read = deriver(reader.state, model, project, memo);
      return Object.assign(new Map([...model.tasks.keys()].map((id) => {
        const d = read(id);
        if (typeof d.stage !== 'string') throw new Error(`${id}: missing stage`);
        // Only the stage is every reader's; the rest is for the refusal, so another version may lack it.
        return [id, { stage: d.stage, claimant: d.claim?.actor?.id ?? null, paused: d.condition === 'PAUSED', blocking: Array.isArray(d.open?.task) && Array.isArray(d.open?.code) ? [...d.open.task, ...d.open.code, ...(Array.isArray(d.open.owed) ? d.open.owed : [])].map((e) => `${e.receipt}#${e.finding}`) : null }];
      })), { derive: read });
    } catch (e) { throw new Error(`${reader.label} backlog reader: ${e.message}`); }
  };
  // Readers with the same bin/lib bytes cannot derive different stages.
  const alike = sameFiles(path.join(activeDir, 'bin/lib'), path.join(candidate, 'bin/lib'));
  // Preview needs evidence even then, and a cached Git answer could hide missing local history: one uncached pass gives
  // it for both sides (DH-3094).
  if (preview) {
    const facts = stages(old);
    return compareTasks(project, facts, alike ? facts : stages(next), patches);
  }
  // Without a preview the list is only read and built (DH-1986).
  if (alike) return void stages(next, null, false);
  // A candidate whose code that asks git differs asks it everything, so a wrong answer there shows as a different stage.
  const asks = (reader, dir) => { const file = path.join(dir, 'bin/lib/patch-id.mjs'); return `${reader.state.asker}\0${exists(file) ? fs.readFileSync(file, 'utf8') : ''}`; };
  const a = stages(old, store(activeDir)), b = stages(next, asks(old, activeDir) === asks(next, candidate) ? store(candidate) : null);
  const tasks = [...new Set([...a.keys(), ...b.keys()])].filter((id) => a.get(id)?.stage !== b.get(id)?.stage).map((id) => {
    const was = a.get(id), will = b.get(id);
    return { id, active: was?.stage ?? null, candidate: will?.stage ?? null, claimant: was?.claimant ?? null, paused: was?.paused ?? false,
      // null: a reader names none. At an earlier stage the new release has not come to these findings yet, so none stops blocking.
      noLongerBlocking: !was?.blocking || !will?.blocking ? null : STAGE[will.stage] < STAGE[was.stage] ? [] : [...new Set(was.blocking)].filter((f) => !will.blocking.includes(f)) };
  });
  if (!tasks.length) return;
  // Every task at once, so a coordinator can settle them all before the next try (issue #459).
  const lines = tasks.map((t) => `backlog task ${t.id}: active stage ${t.active ?? 'missing'}, candidate stage ${t.candidate ?? 'missing'}${t.claimant ? `; claimed by ${t.claimant}` : ''}${t.paused ? '; paused: a person must resume it before a decision on it counts' : ''}${t.noLongerBlocking?.length ? `; findings that would no longer block: ${t.noLongerBlocking.join(', ')}` : ''}`);
  throw Object.assign(new Error(`${lines.join('\n')}\nThe new release would read ${tasks.length} task(s) at another stage, so nothing was activated. Finish or settle each under the active release, then run hb upgrade again.`),
    { stageChanges: { ledger: commit, active: active.release, candidate: path.basename(candidate), tasks }, held: heldMoves(a.derive, b.derive, tasks) });
}

const workTree = (project) => git(project, 'rev-parse', '--is-inside-work-tree').stdout.trim() === 'true';

// Where a push of origin really goes: `get-url --push` names a configured pushurl, but not the url.*.insteadOf and
// pushInsteadOf rules git also applies to a push (and to a URL given on the command line), so a matching rule refuses
// it too, and so does a remote helper, which takes a push wherever it likes (hasUnmanagedOriginPushTarget in edit.mjs has the
// same rule). URLs and rules are compared against the project, since a relative remote URL is resolved there.
function pushTarget(project) {
  const local = path.resolve(localRemotePath(project));
  const listed = git(project, 'remote', 'get-url', '--push', '--all', 'origin');
  const urls = listed.ok ? listed.stdout.split('\n').filter(Boolean) : [];   // a space at the end belongs to the address
  if (!urls.length) return { ok: false, why: 'origin has no push URL' };
  const off = urls.find((url) => path.resolve(project, url) !== local);
  if (off) return { ok: false, why: `${off} is not the local bare repository hb init --local-remote makes` };
  // -z ends the name at a line end, so an address may hold a space. Git lists every setting and is given no pattern, because
  // on macOS none matches a name with an address that is not UTF-8. The list holds the last part of a name in lower case.
  const settings = git(project, 'config', '-z', '--list');
  if (!settings.ok) return { ok: false, why: 'git cannot list its settings, so a rule that rewrites a push would go unseen' };
  for (const line of settings.stdout.split('\0')) {
    if (line.split('\n', 1)[0] === 'remote.origin.vcs') return { ok: false, why: 'remote.origin.vcs hands a push to a remote helper, which may send it elsewhere' };
    const rule = /^(url\.[^\n]*\.(?:push)?insteadof)\n([^]*)$/i.exec(line);
    if (rule && urls.some((url) => url.startsWith(rule[2]))) return { ok: false, why: `${rule[1]} rewrites a push away from the local bare repository` };
  }
  return { ok: true };
}

// The project's origin is pushed only when it is exactly the local bare repository hb init --local-remote makes; any
// other origin, a branch's configured upstream included, is never pushed by an upgrade. Uncommitted setup comes first.
function pushReadiness(project, setup) {
  let route;
  try { route = setupRoute(project, setup); } catch (e) { return `push: the workflow route cannot be read (${e.message.split('\n')[0]}); nothing was pushed. Preserve the setup and verify the integration branch and remote with hb doctor before pushing`; }
  if (!route) return `push: nothing was pushed. ${setup.routeError}`;
  const pending = Boolean(setup.paths.length || setup.release || setup.olderReleases.length);
  const guidance = setupTransfer(setup, route.alias, pending);
  const transfer = guidance && `${guidance} with hb doctor`;
  const name = setup.branch;
  // A private route's activation goes to the private integration branch only; hb never pushes it (DH-1076).
  if (route.key) {
    const save = pending ? 'commit only the reviewed setup and ' : '';
    return transfer ? `private push: ${transfer}`
      : `private push: ${save}if authorized, run git push ${route.alias} ${name}. Only the owner publishes to origin by hand. Verify with hb doctor`;
  }
  if (!name) return `origin push: HEAD is detached. ${transfer}`;
  const next = transfer ?? `${pending ? 'commit only the reviewed setup first, then ' : ''}run: git push origin ${name}`;
  const origin = git(project, 'remote', 'get-url', 'origin');
  const url = origin.ok ? origin.stdout.trim() : '';
  if (!url) return 'origin push: no origin remote. Preserve the setup and verify the integration branch and remote with hb doctor before pushing';
  if (path.resolve(project, url) !== path.resolve(localRemotePath(project))) return `origin push: ${url} is not the local bare repository hb init --local-remote makes; nothing was pushed; ${next}`;
  const target = pushTarget(project);
  if (!target.ok) return `origin push: ${target.why}; nothing was pushed; ${transfer ?? 'verify the push destination before pushing'}`;
  if (pending) return `origin push: the setup files are not committed; ${transfer ?? `commit them first, then run: git push origin ${name}`}`;
  const pushed = pushWorkflowRefs(project, routeGit, [], [name]);
  if (!pushed.ok) {
    const why = (pushed.err || pushed.out).split('\n').map((line) => line.trim()).filter(Boolean).join('; ');
    return `origin push refused: ${why || `git exited ${pushed.status}`}; ${next}`;
  }
  const head = git(project, 'rev-parse', 'HEAD').stdout.trim();
  return `origin push: pushed ${name} to the local bare origin; origin/${name} is ${head}${transfer ? `. ${transfer}` : ''}`;
}

// The goal questions of docs/goals.md and their reviews, as the active task script's `goals show --json` prints them; null
// when there is no task script, docs/goals.md has no goal questions (the ledger is not read then) or the script is too
// old to have goals (it prints its usage). An unreadable ledger throws.
export function readGoals(project) {
  if (!exists(statePath(project, 'bin/task.mjs'))) return null;
  const file = path.join(project, 'docs/goals.md');
  if (!parseQuestions(exists(file) ? fs.readFileSync(file, 'utf8') : null).length) return null;
  let old = false;
  const exec = (...a) => { const r = run(...a); old = !r.ok && !r.stderr.trim() && String(r.stdout).startsWith('usage: task.mjs'); return r; };
  try { return taskScript(project, ['goals', 'show', '--json'], { exec }); } catch (e) {
    if (old) return null;
    throw new Error(`the goal reviews cannot be read, so a minor or major release is refused: ${e.message}`);
  }
}

// DH-1300: a minor or major release waits until the coordinator has reviewed the project's goal questions in the current
// release cycle (major.minor of the manifest version, which such a release moves). Returns the refusal, or null.
export function goalReviewRefusal(bump, goals) {
  if (!['minor', 'major'].includes(bump) || !goals?.questions?.length) return null;
  const last = goals.lastReview;
  if (last && last.cycle === goals.cycle) return null;
  return `a ${bump} release waits for a goal review of release cycle ${goals.cycle ?? 'unknown'}: ${last ? `the last review, ${last.id}, was of cycle ${last.cycle ?? 'unknown'}` : 'no goal review is recorded'}. Answer the goal questions of docs/goals.md with hb task goals review --as <coordinator>, then run this again; nothing was built. A patch release is not gated`;
}

// What an upgrade leaves ready besides the new release, in one line each: an integration.allow entry for the actor, the
// activation commit on the project's own bare origin, and the integration journals that would block a launch. The allow
// write comes before the setup list is computed, so the manifest is listed as a path to save.
function readiness(project, actor, { stage = false } = {}) {
  let branch = null;
  try { branch = routeIntegration(project, runRoute(project)); } catch { /* the push line below names an unreadable route */ }
  const allow = ensureIntegrationAllow(project, actor, { branch });
  const setup = applySetup(project);
  const lines = [allow.line, pushReadiness(project, setup), ...readyIntegrations(project)];
  // Staging runs after the setup and the readiness lines, so the push advice still waits for the commit, and it never
  // throws: a failed command leaves the release active and the section prints the commands to run by hand.
  if (stage) setup.staged = runStageSetup(project, setup);
  return { setup, lines };
}

function guardPluginMigrations(project, previousId, candidate, activateNow) {
  if (!previousId) return [];
  let previous;
  try { previous = readJson(path.join(releasePath(project, previousId), 'release.json'), null); }
  catch { return []; } // A missing migration notice must not block recovery by upgrade.
  if (!Array.isArray(previous?.plugins)) return [];
  const notices = [];
  for (const id of ['read-guard', 'shell-guard']) {
    const old = previous.plugins.find((plugin) => plugin?.id === id);
    const next = candidate?.plugins?.find((plugin) => plugin.id === id);
    if (old?.name !== id || next?.name !== `hb-${id}`) continue;
    const when = activateNow ? 'With the new release active, replace' : 'Wait until the new release is active, then replace';
    notices.push(`Claude plugin migration: ${when} ${old.name}@skills-dir with ${next.name}@skills-dir in your workflow plugins: entries. Include .claude/skills/${next.dir}/.claude-plugin/plugin.json with the activation files on the run's actual base on its workflow remote. Before a worktree run, confirm the new ID is enabled with claude plugin list --json under that run's Claude configuration.`);
  }
  return notices;
}

// Registers the AI providers the engine of a built release still lacks; a release that runs on none needs none. The release
// is not installed yet, so its provider profiles are read from the build folder and handed on as one list of every
// provider the checks look for.
function registerEngine(project, built, dir, exec) {
  const engine = enabledTools(built).find(([name]) => name === 'archon')?.[1];
  const providers = releaseProviders(built, providerProfileFacts(built, dir));
  if (!engine || !providers.length) return;
  const release = { ...built, providerProfiles: null, archon: { ...built.archon, providers } };
  try { registerProviders(project, release, engine.version, toolPath('archon', engine), exec); }
  catch (err) {
    // The ones still missing; none when hb refused the registration, whose cause then names the provider.
    const { add } = providerPlan(project, release, engine.version);
    throw new Error(`could not register the AI providers ${add.length ? `${add.join(', ')} ` : ''}with archon ${engine.version}: ${err.message}`, { cause: err });
  }
}

// What nobody may accept of the moves { id, active, candidate }: a task that would finish or open again, or that one
// release cannot read. `held` (heldMoves) takes out the accepted tasks that only waited for a dependency (DH-3136).
// Returns the sentence that says so, with a line for each wait the person can settle, or null.
export function neverAccepted(moves, held = new Map()) {
  const never = moves.filter((t) => (!t.active || !t.candidate || ended(t.active) || ended(t.candidate)) && !held.get(t.id)?.covered);
  const waits = new Set(never.flatMap((t) => held.get(t.id)?.waits ?? []).map(({ task, dependency, stage }) => `${task} waits for ${dependency}, which ${stage ? `is ${stage}` : 'has no card any more'}. Settle that under the active release: hb task override ${task} --dependency ${dependency} --reason "<why>" --as <name>`));
  return never.length ? [`This cannot be accepted: ${never.map((t) => t.id).join(', ')} would finish or open again, or cannot be read by one of the releases.`, ...waits].join('\n') : null;
}

// What an acceptance covers (DH-3062): the candidate, the facts of each moved task the refusal lists, and the replay's
// changes. Nothing else of the backlog is in it, so an unrelated write leaves it valid; sorted, as a renamed file moves its task.
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const acceptanceOf = (candidate, tasks, report) => sha256(JSON.stringify([
  candidate.id, candidate.content, report.fingerprint,
  tasks.map((t) => ({ ...t, noLongerBlocking: t.noLongerBlocking && [...t.noLongerBlocking].sort(byText) })).sort((a, b) => byText(a.id, b.id)),
]));

// Written by the candidate's own task script: the installed one is still the old release and may not know the record.
function recordAcceptance(project, dir, record, actor) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-upgrade-'));
  try {
    const file = path.join(folder, 'accepted.json');
    fs.writeFileSync(file, JSON.stringify(record));
    taskScript(project, ['accept-upgrade', '--file', file, '--as', actor], { script: path.join(dir, 'bin/task.mjs') });
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
}

// One step from "is there anything newer?" to an activated, validated release. Nothing is activated
// unless validation passes, a failed upgrade leaves the manifest and the lock as they were, and the
// previous release stays one `hb rollback` away.
// accept ({ fingerprint, reason }, the --accept and --reason pair, by `actor`) lets an activation through whose moved tasks
// and replay of recent runs (DH-1269) are exactly those of that fingerprint; acceptReplay, with the replay's own
// fingerprint, only one that moves no task. build and replay stand in for buildRelease and replayRuns.
// fetchTools: before the checks, download the tools the new release pins and register its engine's providers (DH-2674);
// exec stands in for that engine.
export async function upgrade(project, { only = [], bump = 'minor', activateNow = true, validate = validateRelease, build = buildRelease, replay = replayRuns, acceptReplay = null, accept = null, plan = releasePlan, locked = false, health, ignoreUnreadableRuns, actor = null, stageSetup = true, fetchTools = true, exec = run } = {}) {
  if (accept && acceptReplay) throw new Error('--accept cannot be combined with --accept-replay; nothing written');
  const given = accept ?? acceptReplay, option = accept ? '--accept' : '--accept-replay';
  if (given) {
    if (!given.fingerprint || given.reason === undefined) throw new Error(`${option} <fingerprint> and --reason <text> go together; nothing written`);
    if (typeof given.reason !== 'string' || !given.reason.trim()) throw new Error('--reason must say why the difference is accepted; nothing written');
    if (!activateNow) throw new Error(`${option} cannot be combined with --no-activate, which activates nothing; nothing written`);
  }
  if (accept && !actor?.trim()) throw new Error('--accept needs a name: --as <host:name> or HB_ACTOR; nothing written');
  if (locked && only.length) throw new Error('--locked cannot be combined with component updates');
  refuseShared(project, 'upgrade', [...only, ...(bump ? ['--bump', bump] : []), ...(locked ? ['--locked'] : []), ...(!activateNow ? ['--no-activate'] : []), ...(ignoreUnreadableRuns ? ['--ignore-unreadable-runs'] : []), ...(given ? [option, given.fingerprint, '--reason', given.reason] : []), ...(actor ? ['--as', actor] : [])]);
  const active = readActive(project);
  const own = ownCheckout(project);
  const saved = saveReleaseFiles(project, own);
  let switched = false, switchedId = null, restorationAttempted = false, recorded = false;
  let probed = null; // the build under the version in force, for the advice on an edited file (DH-2387)
  const restore = (err) => { restorationAttempted = true; restoreReleaseFiles(project, saved, err); };
  const unmark = activateNow ? markUpgrade(project) : () => {};
  try {
    const { diff } = await lockProject(project, { refresh: !locked, only, locked });
    // Up to date means a release built now, under the active version number, would hold exactly the active content
    // and say the same of every component: a switched one may change no file (DH-2969).
    // This also catches edits to checks, policy and settings in the manifest, which change no pin. It also needs this hb to
    // be the one that built or activated the active release: else the release gate refuses, and only a new release clears it.
    let why = null;
    if (active.release) {
      const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-upgrade-'));
      try {
        const probe = await buildRelease(project, { outDir: probeDir, recovery: true });
        const record = JSON.parse(fs.readFileSync(path.join(probe.dir, 'release.json'), 'utf8')), { content, version } = record;
        probed = { id: probe.id, content };
        if (probe.id === active.release && content === active.content) {
          if (releaseOrder(builderIdentity(), active) === 'newer' || (own && active.builder?.sourceContent && builderIdentity().sourceContent !== active.builder.sourceContent)) why = 'the release content is unchanged; a new release records this hb as its builder. ';
        }
        if (probe.id === active.release && content === active.content && own) {
          checkSourcePayload(releasePath(project, active.release), active.release, version);
          if (!exists(releasePath(project, active.release))) throw new Error(`active release ${active.release} is missing; restore it or build a new release`);
          checkSourcePayload(statePath(project, 'build', active.release), active.release, version);
          if (!sourceAgrees(project, version)) why = 'checkout version records differ; preparing a new release. ';
        }
        let was = null;
        try { was = readJson(path.join(releasePath(project, active.release), 'release.json'), null); } catch { /* a damaged record cannot be compared, and must not block recovery by upgrade */ }
        // Another payload under this id is not what is active: the activation below refuses it. With other files in the release,
        // most components differ in their records, so only the switched, added and removed ones are named.
        const settings = probe.id === active.release && content === active.content;
        const changes = was?.components && was.content === active.content ? componentChanges(was, record, { settings }) : [];
        if (changes.length) why = `${changes.join(' ')} ${why ?? ''}`;
        if (probe.id === active.release && content === active.content && !why) {
          restore();
          if (activateNow && needsStateReconciliation(project)) {
            restorationAttempted = false;
            const result = activate(project, active.release, { expectedActive: active, ignoreUnreadableRuns, onSwitch: (id) => { switched = true; switchedId = id; } });
            const ui = await observeUi(project, { health });
            const ready = workTree(project) ? readiness(project, actor, { stage: stageSetup }) : null;
            return {
              release: active.release, lockDiff: diff, activated: true, previous: active.previous ?? null, written: result.written,
              active: ui.active ?? active.release, pin: ui.pin, ui, base: baseOf(releasePath(project, active.release)),
              message: `${active.release} is active. Reconciled ownership for the moved project state folder.`,
              ...(ready && { setup: ready.setup, readiness: ready.lines }),
            };
          }
          // Nothing is activated here, but the project's route may have changed since the last local setup.
          if (activateNow) syncOriginPush(project);
          const ui = await observeUi(project, { health });
          return {
            upToDate: true, active: ui.active ?? active.release, pin: ui.pin, ui, base: baseOf(releasePath(project, active.release)),
            message: 'nothing newer: a release built now would match the active one',
            ...(activateNow && workTree(project) && { readiness: readiness(project, actor).lines }),
          };
        }
      } finally { fs.rmSync(probeDir, { recursive: true, force: true }); }
    }
    const refusal = ['minor', 'major'].includes(bump) && goalReviewRefusal(bump, readGoals(project));
    if (refusal) throw new Error(refusal);
    // A release left built by a refused activation, and never active, is replaced rather than refused as taken (DH-1537).
    const built = await build(project, { bump, replaceUnactivated: true });
    const replaced = built.replaced ? `Replaced never-activated ${built.replaced}.\n` : '';
    const candidate = readJson(path.join(built.dir, 'release.json'), null);
    const stopped = async (failure, failed) => {
      restore(new Error([failure, ...validationLines(failed)].join('; ')));
      const ui = await observeUi(project, { health });
      // validationLines shows three failed checks. Relative, so a project folder with a space needs no quoting.
      const all = failed.length > 3 ? `\nTo list every failed check, run in the project folder: hb validate ${path.relative(project, built.dir).replaceAll('\\', '/')}` : '';
      return { release: built.id, lockDiff: diff, activated: false, failed, active: ui.active, pin: ui.pin, ui, base: baseOf(built.dir),
        message: `${replaced}${failure}; nothing was activated, ${active.release ?? 'no release'} stays active, and the original manifest, lock and package metadata are unchanged; the candidate remains built${all}` };
    };
    if (fetchTools) {
      try {
        await installMissing(candidate);
        registerEngine(project, candidate, built.dir, exec);
      } catch (err) {
        return await stopped(`${built.id} was not checked`, [{ name: 'tools and providers', ok: false, detail: `${err.message}; run hb upgrade again, it fetches only what is missing` }]);
      }
    }
    const validation = await validate(built.dir);
    if (!validation.ok) return await stopped(`${built.id} failed validation`, validation.results?.filter((r) => !r.ok) ?? []);
    // The candidate's gates judge the project's recent runs again. A difference there and a task at another stage are
    // refused together, unless exactly these were accepted with a reason. Restored like a failed validation: the
    // candidate stays built.
    // An acceptance is judged on the backlog everybody shares, not on the copy this clone last fetched.
    let unreached = null;
    if (accept) {
      const { route, commit } = ledgerInputs(project);
      if (commit) try { fetchLedger(project, route); } catch (e) { unreached = e; }
    }
    const moved = await checkLedger(project, active, built.dir).then(() => null, (e) => { if (!e.stageChanges || !activateNow) throw e; return e; });
    let accepted = null;
    if (activateNow) {
      const report = replay(project, { limit: 20, release: candidate });
      const tasks = moved?.stageChanges.tasks ?? [];
      const never = neverAccepted(tasks, moved?.held);
      const fingerprint = never || (!moved && report.ok) ? null : acceptanceOf(candidate, tasks, report);
      // The options that decide which release is built are repeated: another candidate has another fingerprint.
      // So is the project when the person stands elsewhere, or the command would upgrade the one of that folder.
      const here = path.resolve(project) === process.cwd();
      const hb = !own ? 'hb' : `node ${here ? 'bin/hb.mjs' : bashQuote(path.resolve(project, 'bin/hb.mjs'))}`;
      const options = [...only, ...(locked ? ['--locked'] : []), ...(bump ? ['--bump', bump] : []), ...(ignoreUnreadableRuns ? ['--ignore-unreadable-runs'] : []), ...(here ? [] : ['--project', bashQuote(path.resolve(project))])];
      const accepting = (flag, value) => `${hb} upgrade ${options.join(' ')} --${flag} ${value} --reason "<why>" --as <name>`;
      // Without the remote only the replay can be judged, as --accept-replay reads nothing but this checkout (DH-3084).
      if (unreached) {
        const alone = 'a changed replay alone can be accepted offline with --accept-replay';
        throw new Error([`nothing was activated, ${active.release ?? 'no release'} stays active: --accept needs the shared backlog, and the backlog could not be fetched; run the same command again once that works`,
          moved ? `${alone}, but here tasks change their stage too, which needs the remote` : report.ok ? alone : `${alone}: ${accepting('accept-replay', report.fingerprint)}`, unreached.message.trim()].join('\n'));
      }
      const agreed = fingerprint && (accept ? accept.fingerprint === fingerprint : !moved && acceptReplay?.fingerprint === report.fingerprint);
      if (agreed && !report.ok) accepted = { fingerprint: report.fingerprint, reason: given.reason };
      if (!agreed && (moved || !report.ok)) {
        const wrong = !given ? '' : moved && acceptReplay ? '--accept-replay accepts no changed stage; ' : `the accepted fingerprint ${given.fingerprint} is not the current one; `;
        const command = accepting('accept', fingerprint);
        if (moved) {
          const next = never ?? `${wrong}if the listed changes are intended, accept exactly these: ${command}`;
          throw Object.assign(new Error([moved.message, ...(report.ok ? [] : replayText(report).split('\n').slice(0, -1)), next].join('\n')),
            { stageChanges: moved.stageChanges, fingerprint, ...(!report.ok && { replay: report }) });
        }
        const runs = new Set(report.changes.map((c) => c.run)).size;
        restore(new Error(`${built.id} replay differs: fingerprint ${report.fingerprint}`));
        const ui = await observeUi(project, { health });
        return { release: built.id, lockDiff: diff, activated: false, replay: report, fingerprint, active: ui.active, pin: ui.pin, ui, base: baseOf(built.dir),
          message: `${replaced}${wrong}${built.id} judges recent runs differently (replay fingerprint ${report.fingerprint}: ${report.changes.length} change(s) in ${runs} run(s)); nothing was activated, ${active.release ?? 'no release'} stays active, and the original manifest, lock and package metadata are unchanged; the candidate remains built. If the difference is intended, run: ${command}` };
      }
    }
    const pluginMigrations = guardPluginMigrations(project, active.release, candidate, activateNow);
    const workflowMigrations = active.release && (workflowLayout(releasePath(project, active.release)) === OLD_WORKFLOW_LAYOUT ||
      workflowLayout(project, 'installed') === OLD_WORKFLOW_LAYOUT) &&
      workflowLayout(built.dir) === WORKFLOW_LAYOUT && exists(path.join(built.dir, WORKFLOW_LAYOUT.release))
      ? workflowMigration(manifestName(project)) : [];
    const releasePlanned = projectPlan(project, built.dir, plan);
    // Before the switch, so no release is active whose moves nobody can read about; a record that cannot be written stops here.
    if (moved) {
      recordAcceptance(project, built.dir, { ledger: moved.stageChanges.ledger, fingerprint: accept.fingerprint, reason: accept.reason, from: active.release, to: built.id, tasks: moved.stageChanges.tasks }, actor);
      recorded = true;
    }
    const result = install(project, built.dir, { activateNow, ignoreUnreadableRuns, onSwitch: (id) => { switched = true; switchedId = id; } });
    // Machine-local and ignored like runs.jsonl; one line per accepted upgrade, never trimmed.
    if (accepted) fs.appendFileSync(statePath(project, 'replay-accepted.jsonl'), `${JSON.stringify({ ...accepted, release: built.id, actor: actor ?? null, at: new Date().toISOString() })}\n`);
    const ui = await observeUi(project, { health });
    const out = {
      release: built.id, lockDiff: diff, activated: activateNow, previous: active.release ?? null, written: result.written ?? 0,
      ...(releasePlanned && { plan: releasePlanned }), base: baseOf(built.dir),
      active: ui.active ?? (activateNow ? built.id : active.release), pin: ui.pin, ui,
      message: activateNow
        ? `${replaced}${why ?? ''}${built.id} is active${accepted ? ` with the accepted replay difference ${accepted.fingerprint}, recorded in ${statePath(project, 'replay-accepted.jsonl')}` : ''}${moved ? `${accepted ? ' and' : ' with'} ${moved.stageChanges.tasks.length} accepted task move(s), recorded in the backlog` : ''}. Review the changes. hb rollback returns to ${active.release ?? 'nothing'}.`
        : `${replaced}${why ?? ''}${built.id} is installed but not active; hb activate ${built.id} switches to it (direct activation is outside the source version-record guarantee).`,
      ...(pluginMigrations.length && { pluginMigrations }),
      ...(workflowMigrations.length && { workflowMigrations }),
    };
    // The files the person still has to save, as hb apply lists them, and what an upgrade leaves ready beside the
    // release; a folder that is not a Git work tree, and --no-activate, add neither.
    if (activateNow && workTree(project)) {
      const ready = readiness(project, actor, { stage: stageSetup });
      out.setup = ready.setup;
      out.readiness = ready.lines;
    }
    // The installed release is not the active one: its pin is a plan, never the pinned CLI this project runs.
    if (!activateNow) out.planned = { status: 'planned', release: built.id, pin: candidate?.tools?.archon?.version ?? null, activated: false };
    return out;
  } catch (err) {
    if (restorationAttempted) throw err;
    // hb apply --force would build the taken version again and refuse too, so the refusal names the steps that work.
    if (!switched && probed && /\n {2}modified: /.test(err.message) && forceTaken(project, probed)) {
      const files = [...err.message.matchAll(/\n {2}modified: (.+) was edited/g)].map((m) => m[1]).join(', ');
      err = new Error(`${err.message}\n  ${bumpThenForce(files, stateRel(project, 'replaced'), probed.id)}`, { cause: err });
    }
    // The activation speaks for the project's files only; the backlog already holds the acceptance.
    if (recorded && !switched) {
      err = Object.assign(new Error(`${err.message.replace(/nothing (?:was )?written/, 'no project file was written')}\nThe acceptance is already recorded in the backlog. When the cause above is solved, run the same command again; it adds no second record.`, { cause: err }),
        { acceptance: { recorded: true, fingerprint: accept.fingerprint } });
    }
    releaseFailure(project, saved, switched, switchedId, err);
  } finally { unmark(); }
}

// 1 when the upgrade stopped before activating: a failed validation or a replay difference.
export const upgradeExitCode = (result) => (result?.activated === false && (result.failed?.length || result.replay) ? 1 : 0);

export function validationLines(failed = []) {
  const lines = [];
  const groups = Map.groupBy(failed.slice(0, 3), (step) => step.cause || step);
  for (const steps of groups.values()) {
    const [first] = steps;
    if (steps.length === 1) {
      const reasons = new Set([first.detail, first.cause].filter(Boolean));
      lines.push(`  FAIL ${first.name}: ${[...reasons].join('; ') || 'failed'}`);
    } else {
      const names = steps.map(({ name, detail, cause }) => detail && detail !== cause ? `${name}: ${detail}` : name);
      lines.push(`  FAIL ${first.cause}`, `    steps: ${names.join(', ')}`);
    }
  }
  if (failed.length > 3) lines.push(`  ${failed.length - 3} more failed`);
  return lines;
}

export function formatUpgrade(result) {
  const lines = [];
  for (const line of result.lockDiff ?? []) lines.push(`  ${line}`);
  if (result.replay) lines.push(...replayText(result.replay).split('\n').map((line) => `  ${line}`));
  lines.push(...validationLines(result.failed));
  lines.push(...planLines(result.plan));
  if (result.base) lines.push(result.base.line);
  lines.push(`active release: ${result.active ?? 'none'}`);
  lines.push(`pinned Archon CLI: ${result.pin ?? 'none'}`);
  if (result.planned) lines.push(`planned release: ${result.planned.release} with Archon ${result.planned.pin ?? 'none'} (installed, not active)`);
  lines.push(uiLine(result.ui));
  lines.push(result.message);
  lines.push(...(result.pluginMigrations ?? []), ...(result.workflowMigrations ?? []));
  if (result.setup) lines.push(...setupLines(result.setup));
  for (const line of result.readiness ?? []) lines.push(line);
  return lines.join('\n');
}

// `hb update` refreshes the lock only. Its Archon pin is a candidate: even when it differs from the pinned CLI the
// active release runs, it is reported as planned and never as activated or running.
export async function updateReport(project, { only = [], lock = lockProject, health } = {}) {
  const { diff, lock: resolved } = await lock(project, { refresh: true, only });
  const ui = await observeUi(project, { health });
  const candidate = resolved.components?.archon?.version ?? null;
  return {
    lockFingerprint: resolved.fingerprint,
    changes: diff,
    active: ui.active,
    pin: ui.pin,
    planned: candidate !== null && candidate !== ui.pin ? { status: 'planned', pin: candidate, activated: false } : null,
    ui,
  };
}
