// hb bench-replay run (DH-1448): each replay instance is attempted twice from its baseline commit with the same text,
// once through the harness (a throwaway task delivered by hb run, keeping the project's own checks) and once by one plain
// Claude Code session, on one model and effort. Each attempt is graded by DH-1447 and saved as a card per arm. --arms
// (DH-1657) names 2 to 4 arms instead, each a harness or direct kind with an optional overlay of files; a harness-kind arm
// may run on its own provider profile or models file, compared within one model class (DH-1962).
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { BENCH_LIMITS, applyOverlay, chooseModel, deliverThrowaway, directSession, harnessStep, insideCheckout, manifestCap, projectRelease, readOverlay, runRecords, withBatchClaim } from './bench.mjs';
import { sessionCause } from './bench-outside-cause.mjs';
import { gradeAttempt, graderOf, readReplaySet } from './bench-replay-grade.mjs';
import { reads } from './bench-replay-select.mjs';
import { modelClassOf, readProjectModelClasses } from './model-classes.mjs';
import { EFFORTS, parseModels, readModelSet } from './models.mjs';
import { baseManifestPath } from './names.mjs';
import { exists, readJson, run, writeJsonAtomic } from './util.mjs';

// Without --arms: the harness arm, then the direct arm, which the report takes as the reference (DH-1448).
export const DEFAULT_ARMS = [{ name: 'harness', kind: 'harness' }, { name: 'direct', kind: 'direct' }];
const KINDS = ['harness', 'direct'];
const ARM_NAME = /^[a-z][a-z0-9-]{0,30}$/;
const ARM_KEYS = ['name', 'kind', 'overlay', 'profile', 'models'];
// More attempts (instances times arms) than this in one set are a paid heavy run, which the owner reserves (DH-1412,
// DH-1657): today's 2 instances of 2 arms.
const MAX_UNAPPROVED_ATTEMPTS = 4;
// The most instances a set of these arms may hold without --approved.
export const maxUnapproved = (arms) => Math.floor(MAX_UNAPPROVED_ATTEMPTS / arms.length);
const SETTINGS_FILE = 'batch.json';
const APPROVAL_FILE = 'approved.txt';
const RESERVED = new Set(['cards', 'archon-home']);

const fail = (message) => { throw new Error(message); };

// The arms file: { "arms": [{ "name", "kind", "overlay"?, "profile"? | "models"? }] }, 2 to 4 arms; a relative overlay or
// models file resolves against the file's folder and is saved absolute. A profile is saved with its definition from the
// project's hornbook.json and a models file with its text, so a resume compares and uses the same setups.
export function readArms(file, project) {
  const where = `bench-replay run --arms ${file}`;
  const manifestFile = baseManifestPath(project) ?? path.join(project, 'hornbook.json');
  let profiles = {};
  try { profiles = JSON.parse(fs.readFileSync(manifestFile, 'utf8')).providerProfiles?.profiles ?? {}; } catch { /* no profile is defined */ }
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail(`${where}: cannot read the arms file: ${e.message}`); }
  const arms = parsed?.arms;
  if (!Array.isArray(arms) || arms.length < 2 || arms.length > 4) fail(`${where}: "arms" must list 2 to 4 arms`);
  const names = new Set();
  return arms.map((a) => {
    const { name, kind, overlay, profile, models } = a ?? {};
    if (typeof name !== 'string' || !ARM_NAME.test(name) || name.endsWith('-head') || RESERVED.has(name)) {
      fail(`${where}: the arm name ${JSON.stringify(name)} must match ${ARM_NAME.source}, not end in -head and not be cards or archon-home`);
    }
    if (names.has(name)) fail(`${where}: the arm name ${name} is declared twice`);
    names.add(name);
    if (!KINDS.includes(kind)) fail(`${where}: the arm ${name} has kind ${JSON.stringify(kind)}; it must be harness or direct`);
    const unknown = Object.keys(a).find((k) => !ARM_KEYS.includes(k));
    if (unknown) fail(`${where}: the arm ${name} has the key ${JSON.stringify(unknown)}, which is not an arm setting; use ${ARM_KEYS.join(', ')}`);
    const arm = { name, kind };
    if (overlay !== undefined) {
      if (typeof overlay !== 'string' || !overlay) fail(`${where}: the arm ${name} needs its overlay as a folder path`);
      arm.overlay = path.resolve(path.dirname(file), overlay);
      try { readOverlay(arm.overlay); } catch (e) { fail(`${where}: the arm ${name}: ${e.message}`); }
    }
    if (profile === undefined && models === undefined) return arm;
    if (kind === 'direct') fail(`${where}: the arm ${name} is direct-kind, so it takes no profile or models; it runs one Claude Code session on the run's model`);
    if (profile !== undefined && models !== undefined) fail(`${where}: the arm ${name} names both a profile and a models file; name one`);
    if (profile !== undefined) {
      if (typeof profile !== 'string' || !Object.hasOwn(profiles, profile)) fail(`${where}: the arm ${name} names the profile ${JSON.stringify(profile)}, which ${manifestFile} does not define`);
      Object.assign(arm, { profile, definition: profiles[profile] });
    } else {
      if (typeof models !== 'string' || !models) fail(`${where}: the arm ${name} needs its models as a file path`);
      arm.models = path.resolve(path.dirname(file), models);
      try { arm.mapping = fs.readFileSync(arm.models, 'utf8'); } catch (e) { fail(`${where}: the arm ${name}: cannot read the models file ${arm.models}: ${e.message}`); }
    }
    try { armMapping(arm); } catch (e) { fail(`${where}: the arm ${name}: ${e.message}`); }
    return arm;
  });
}

// An arm's step models as parseModels gives them: its profile's model set or mapping, or its models file; null without.
function armMapping(arm) {
  if (arm.profile) {
    const def = arm.definition ?? {};
    return def.modelSet ? readModelSet(def.modelSet)
      : parseModels(Object.entries(def.mapping ?? {}).map(([key, value]) => `${key}: ${value}`).join('\n'), `profile ${arm.profile} mapping`);
  }
  return arm.models ? parseModels(arm.mapping, arm.models) : null;
}

// What a card names as the arm's setup: its profile, or its step models; null for an arm on the run's model.
export function setupOf(arm) {
  if (arm.profile) return { profile: arm.profile };
  if (!arm.models) return null;
  return { models: Object.fromEntries(armMapping(arm).entries.map((e) => [e.key, `${e.provider}/${e.model}${e.effort ? ` ${e.effort}` : ''}`])) };
}

// Each mapping key's model on every arm (its own entry, else its default; the run's model without a setup). A key whose
// models differ needs one known class on every arm (the project's modelClasses first); otherwise the run is refused,
// naming the arms, the step and the classes, unless crossClass. A profile's own modelClass label is not read.
function checkClasses(project, arms, runModel, crossClass) {
  const mappings = arms.map((arm) => armMapping(arm)?.entries ?? [{ key: 'default', provider: runModel.provider, model: runModel.model }]);
  const classes = readProjectModelClasses(project);
  for (const key of new Set(mappings.flatMap((entries) => entries.map((e) => e.key)))) {
    const picks = mappings.map((entries) => entries.find((e) => e.key === key) ?? entries.find((e) => e.key === 'default'));
    if (new Set(picks.map((p) => `${p.provider}/${p.model}`)).size === 1) continue;
    const named = picks.map((p) => ({ model: `${p.provider}/${p.model}`, cls: modelClassOf(p.model, classes) }));
    if ((new Set(named.map((n) => n.cls)).size === 1 && named[0].cls !== 'unknown') || crossClass) continue;
    fail(`bench-replay run: the arms' models for step ${key} are not of one known model class: ${arms.map((arm, i) => `${arm.name} ${named[i].model} (${named[i].cls})`).join(', ')}; compare models of one class, or pass --cross-class to compare across classes`);
  }
}

// The one text both arms get: the task's Description, Scope and Acceptance Criteria as the ledger holds them.
export function replayText(task) {
  const s = task.sections ?? {};
  const criteria = (s.acceptance ?? []).map((c, i) => `${i + 1}. ${String(c.text ?? '').trim()}`);
  return [String(s.description ?? '').trim(), `Scope:\n${String(s.scope ?? '').trim()}`, `Acceptance criteria:\n${criteria.join('\n')}`].join('\n\n');
}

// A fresh repository fetched at the baseline commit: it holds the baseline's history and nothing later, so the held-back
// tests are absent or at their baseline content and the accepted change cannot be read from it.
const checkoutAt = (project, baseline, dir) => () => {
  fs.mkdirSync(dir, { recursive: true });
  for (const args of [['init', '--quiet'], ['fetch', '--quiet', project, baseline], ['switch', '--quiet', '-C', 'main', 'FETCH_HEAD']]) run('git', args, { cwd: dir });
};

// A folder an interrupted call left behind is kept aside, and the arm starts again from the baseline.
const aside = (file) => { if (exists(file)) fs.renameSync(file, `${file}.interrupted-${randomUUID()}`); };
// performance.now(), because a computer clock that is set during an attempt moves Date.now() (DH-2861).
const seconds = (started) => Math.round((performance.now() - started) / 100) / 10;

function attemptHarness({ project, dir, arm, instance, text, env, choice, effort }) {
  const { name, overlay } = arm;
  const mapping = armMapping(arm);
  const setup = mapping && { ...(arm.profile ? { profile: { id: arm.profile, definition: arm.definition } } : { models: arm.mapping }), providers: [...new Set(mapping.entries.map((e) => e.provider))] };
  const armDir = path.join(dir, name);
  const headDir = path.join(dir, `${name}-head`);
  aside(armDir);
  aside(headDir);
  const started = performance.now();
  const { arm: result, runIds, head, outside } = deliverThrowaway({
    dir: armDir, checkout: checkoutAt(project, instance.baseline, armDir), label: instance.id, title: `${instance.id}: ${instance.title ?? ''}`.slice(0, 140),
    description: text, hb: 'hb', env, choice, harnessEffort: effort, keepChecks: true, overlay, armSetup: setup,
  });
  const wallSeconds = seconds(started);
  if (result.ok) run('git', ['worktree', 'add', '--quiet', '--detach', headDir, head], { cwd: armDir });
  const reviewRounds = runRecords(armDir, runIds).flatMap((r) => (r.tokens?.nodes ?? [])
    .filter((n) => typeof n?.node === 'string' && !n.includedIn && harnessStep(r.workflow, n.node) === 'review')).length;
  // shortcut: the integrated head is graded with the throwaway setup (manifest model, workflow mapping) in it, keeping the checks; grade baseline plus the task's diff once a check reads those files.
  return { ok: result.ok, reason: result.reason, graded: result.ok ? headDir : null, wallSeconds, costUsd: result.usd, reviewRounds, outside };
}

// A direct-kind arm takes its cap and release environment from the first harness-kind arm's throwaway, whose runUsd is
// the benchmark limit; with no harness-kind arm, that same limit and the run's model mapping.
function attemptDirect({ project, dir, arm: { name, overlay }, harnessArm, instance, text, env, choice, effort }) {
  const armDir = path.join(dir, name);
  const streamFile = path.join(dir, `${name}-stream.jsonl`);
  aside(armDir);
  aside(streamFile);
  const harnessDir = harnessArm ? path.join(dir, harnessArm.name) : null;
  const checkout = () => {
    checkoutAt(project, instance.baseline, armDir)();
    if (!overlay) return;
    applyOverlay(overlay, armDir);
    run('git', ['add', '-A'], { cwd: armDir });
    run('git', ['commit', '--quiet', '--allow-empty', '-m', `bench overlay: ${name}`], { cwd: armDir });
  };
  const started = performance.now();
  const arm = directSession({
    dir: armDir, checkout, base: instance.baseline, prompt: text, streamFile, harnessDir,
    env, choice, effort, harnessEffort: effort, cap: harnessDir ? manifestCap(harnessDir) : BENCH_LIMITS.runUsd,
  });
  const wallSeconds = seconds(started);
  const stop = exists(streamFile) ? sessionCause(fs.readFileSync(streamFile, 'utf8')) : null;
  return { ok: arm.ok, reason: arm.reason, graded: arm.ok ? armDir : null, wallSeconds, costUsd: arm.usd ?? stop?.usd ?? null, reviewRounds: 0, outside: stop?.cause ?? null };
}

function savedSettings(work, opts, given) {
  const saved = readJson(path.join(work, SETTINGS_FILE), null);
  if (!opts.resume) {
    if (saved) fail(`bench-replay run: ${work} already holds a replay run; pass --resume or choose another --work folder`);
    return null;
  }
  if (saved?.schema !== 1) fail(`bench-replay run --resume needs saved settings in ${path.join(work, SETTINGS_FILE)}`);
  const savedArms = saved.arms ?? DEFAULT_ARMS;
  if (given.arms !== undefined && JSON.stringify(given.arms) !== JSON.stringify(savedArms)) {
    fail(`bench-replay run --resume: --arms differs from the arms saved in ${path.join(work, SETTINGS_FILE)}: ${JSON.stringify(savedArms)}`);
  }
  for (const [key, value] of Object.entries(given)) {
    if (key !== 'arms' && value !== undefined && value !== saved[key]) fail(`bench-replay run --resume: --${key} was saved as ${JSON.stringify(saved[key])}, given ${JSON.stringify(value)}`);
  }
  return saved;
}

// The set's instances, checked as a run checks them: at least one, each id once and fit to name a work folder.
export function readInstances(setFile) {
  const instances = readReplaySet(setFile).tasks;
  const ids = instances.map((t) => t.id);
  if (!ids.length) fail(`bench-replay run: the replay set ${setFile} holds no task`);
  if (new Set(ids).size !== ids.length || ids.some((id) => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(id)) || RESERVED.has(String(id).toLowerCase()))) {
    fail(`bench-replay run: the replay set ${setFile} names a task id twice, or one that cannot name a work folder`);
  }
  return instances;
}

// Only a direct-kind arm needs Claude Code; harness-kind arms run on any provider (DH-1962).
const anyProviderOf = (arms) => !arms.some((a) => a.kind === 'direct');

// A new run's settings from its options: the model the project's release names unless --model, and its effort.
export function newSettings(project, { model, effort, crossClass } = {}, set, givenArms) {
  const release = projectRelease(project);
  const choice = chooseModel(model, release, { anyProvider: anyProviderOf(givenArms ?? DEFAULT_ARMS) });
  const settings = { schema: 1, set, model: `${choice.provider}/${choice.model}`, effort: effort ?? release?.archon?.effort ?? 'high' };
  if (givenArms) settings.arms = givenArms;
  if (crossClass) settings.crossClass = true;
  return settings;
}

// The arms of saved or new settings, checked before anything spends: one model class per step and a known effort.
export function checkedSettings(project, settings) {
  const arms = settings.arms ?? DEFAULT_ARMS;
  const choice = chooseModel(settings.model, undefined, { anyProvider: anyProviderOf(arms) });
  checkClasses(project, arms, choice, settings.crossClass === true);
  if (!EFFORTS.includes(settings.effort)) fail(`bench-replay run --effort must be one of ${EFFORTS.join(', ')}`);
  return { arms, choice };
}

export function replayRun(project, opts = {}) {
  if (!opts.work) fail('bench-replay run needs --work <dir>');
  if (opts.batch !== undefined && !/^[1-9]\d*$/.test(String(opts.batch))) fail(`bench-replay run --batch needs a positive whole number, not "${opts.batch}"`);
  if (opts.approved !== undefined && !String(opts.approved).trim()) fail('bench-replay run --approved needs the text of the approval');
  const work = path.resolve(opts.work);
  const tree = insideCheckout(work);
  if (tree) fail(`bench-replay run: the work folder ${work} is inside the git work tree ${tree}; --work must be outside every checkout`);
  const givenArms = opts.arms === undefined ? undefined : readArms(path.resolve(opts.arms), project);
  const saved = savedSettings(work, opts, {
    set: opts.set === undefined ? undefined : path.resolve(opts.set), model: opts.model, effort: opts.effort, arms: givenArms, crossClass: opts.crossClass || undefined,
  });
  const setFile = saved?.set ?? path.resolve(opts.set ?? fail('bench-replay run needs --set <replay-set.json>'));
  const instances = readInstances(setFile);
  const ids = instances.map((t) => t.id);

  const settings = saved ?? newSettings(project, opts, setFile, givenArms);
  const { arms, choice } = checkedSettings(project, settings);
  // Harness-kind arms run first within an instance, so a direct-kind arm finds the first one's throwaway (DH-1657).
  const order = [...arms.filter((a) => a.kind === 'harness'), ...arms.filter((a) => a.kind === 'direct')];
  const harnessArm = order.find((a) => a.kind === 'harness');
  // Read before any arm starts, so a malformed bench.grader stops the call before it spends; every card names it (DH-1656).
  const grader = graderOf(project) ?? 'tests';
  const approvalFile = path.join(work, APPROVAL_FILE);
  const approved = opts.approved ?? (saved && exists(approvalFile) ? fs.readFileSync(approvalFile, 'utf8').trim() : undefined);
  const maxInstances = maxUnapproved(arms);
  if (ids.length > maxInstances && !approved) {
    fail(`bench-replay run: the set holds ${ids.length} instances; a run of more than ${maxInstances} needs --approved "<the owner's recorded approval>", since paid heavy runs are the owner's decision (${ids.length} instances of ${arms.length} arms are ${ids.length * arms.length} attempts, over ${MAX_UNAPPROVED_ATTEMPTS} without approval)`);
  }

  return withBatchClaim(work, () => {
    if (!saved) writeJsonAtomic(path.join(work, SETTINGS_FILE), settings);
    if (opts.approved !== undefined) fs.writeFileSync(approvalFile, `${String(opts.approved).trim()}\n`);
    const cardFile = (id, arm) => path.join(work, 'cards', `${id}-${arm}.json`);
    const pending = instances.filter((t) => arms.some((arm) => !exists(cardFile(t.id, arm.name))))
      .slice(0, opts.batch === undefined ? instances.length : Number(opts.batch));
    // Every pending task's text is read before any arm starts, so a missing task stops the call before it spends.
    const texts = pending.length ? reads(project, pending.map((t) => ['show', t.id])).map(replayText) : [];
    const env = { ...(opts.env ?? process.env), ARCHON_HOME: path.join(work, 'archon-home') };
    fs.mkdirSync(env.ARCHON_HOME, { recursive: true });
    fs.mkdirSync(path.join(work, 'cards'), { recursive: true });
    pending.forEach((instance, i) => {
      const dir = path.join(work, instance.id);
      for (const { name: arm, ...spec } of order) {
        if (exists(cardFile(instance.id, arm))) continue;
        opts.print?.(`bench-replay: ${instance.id}: ${arm} arm`);
        const attempt = (spec.kind === 'harness' ? attemptHarness : attemptDirect)({
          project, dir, arm: { name: arm, ...spec }, harnessArm, instance, text: texts[i], env, choice, effort: settings.effort,
        });
        // No card: the attempt never ran, and the next one would most likely stop the same way (DH-2929).
        if (attempt.outside) {
          fail(`bench-replay run: ${instance.id}: the ${arm} arm could not run, because ${attempt.outside} (${attempt.costUsd === null ? 'cost unknown' : `cost so far $${attempt.costUsd}`}); it got no card and nothing more was started. ${attempt.reason ? `It said: ${attempt.reason}. ` : ''}Once that is put right, go on with: hb bench-replay run --work "${work}" --resume`);
        }
        let grade = { solved: false, regressed: null };
        if (!attempt.ok) opts.print?.(`bench-replay: ${instance.id}: ${arm} arm unresolved: ${attempt.reason}`);
        else {
          try { grade = gradeAttempt(project, { set: setFile, task: instance.id, worktree: attempt.graded }); } catch (e) {
            grade = { solved: null, regressed: null };
            opts.print?.(`bench-replay: ${instance.id}: ${arm} arm not graded: ${e.message}`);
          }
        }
        writeJsonAtomic(cardFile(instance.id, arm), {
          task: instance.id, arm, sizeClass: instance.size ?? null, kind: instance.kind ?? null, model: settings.model, effort: settings.effort, setup: setupOf(spec),
          solved: grade.solved, regressed: grade.regressed, wallSeconds: attempt.wallSeconds, costUsd: attempt.costUsd, reviewRounds: attempt.reviewRounds,
          grader, score: grade.score ?? null,
        });
      }
    });
    const cards = ids.flatMap((id) => arms.filter((arm) => exists(cardFile(id, arm.name))).map((arm) => readJson(cardFile(id, arm.name))));
    return { work, instances: ids.length, arms: arms.map((a) => a.name), cards };
  });
}

export const replayRunText = (r) => [
  ...r.cards.map((c) => `${c.task} ${c.arm} solved ${c.solved} regressed ${c.regressed} ${c.wallSeconds}s $${c.costUsd ?? 'n/a'} review rounds ${c.reviewRounds}`),
  `${new Set(r.cards.filter((c) => r.cards.filter((d) => d.task === c.task).length === r.arms.length).map((c) => c.task)).size} of ${r.instances} instances finished; cards in ${path.join(r.work, 'cards')}`,
].join('\n');
