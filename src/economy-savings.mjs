// DH-2925: what Economy mode saves with every provider, beside the agent pool's places (DH-2144): the builds that start
// one thinking level lower, the pump's start lines that say which saving is in force and why another is not, and the
// small open repairs of one file that a person may join. Nothing here writes. src/run-effort.mjs imports this file, so this
// file never imports that one: the pump hands it what it reads there.
import fs from 'node:fs';
import path from 'node:path';
import { fastLaneHarnessProblem, fastLaneSensitiveProblem } from '../components/backlog/lib/fast-lane.mjs';
import { EFFORTS, shellArg } from '../components/backlog/lib/format.mjs';
import { agentPoolProblem } from './agent-pool.mjs';
import { manifestName, manifestPath, sharedWorkflowFile } from './names.mjs';

const KEPT_LABELS = ['gate', 'security', 'design'];
const GROUPS = 3;

// The project's settings the savings read, afresh each time, or why they cannot be read.
export function economySetting(project) {
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestPath(project), 'utf8')); } catch (e) { return { problem: `${manifestName(project)} cannot be read (${e.code ?? 'not valid JSON'})` }; }
  const pool = manifest?.agentPool;
  const problem = agentPoolProblem(pool);
  return problem ? { problem } : { lessThinking: pool?.lessThinking ?? 'S', carried: pool?.continue?.codex, lean: manifest?.leanPrompts ?? [] };
}

// Whether the installed release's gate accepts economy as the source of a level, read from its text: an older gate refuses
// the run (runMessageRoute in src/run-preflight.mjs reads the workflow the same way).
export function recordsEconomy(project) {
  try { return fs.readFileSync(sharedWorkflowFile(project, 'gate.mjs', 'installed'), 'utf8').includes('manifest|economy)'); } catch { return false; }
}

// One level below the one a build would start at, or why there is none. `start`: the run's level and the build step's own.
export function lowerStart(project, { level, build }) {
  const at = EFFORTS.indexOf(level);
  if (at < 0) return { reason: 'the release names no level for the build' };
  if (build !== level) return { reason: `the model mapping gives the build step its own level, ${build}` };
  if (at === 0) return { reason: `the build is already at ${level}, the lowest level` };
  if (!recordsEconomy(project)) return { reason: 'the installed release cannot record economy as the source of a level; build and apply a release of this hb first' };
  return { level: EFFORTS[at - 1] };
}

// The lower level of one task's build, or the reason it keeps its own. A person's choice on the card and work where a
// mistake costs more always keep it.
export function lessThinking(project, { meta, size }, start) {
  const { lessThinking: upTo, problem } = economySetting(project);
  if (problem) return { reason: problem };
  if (upTo === 'off') return { reason: 'agentPool.lessThinking is off' };
  if (String(meta.effort ?? '').trim()) return { reason: "the task's card names an effort" };
  if (meta.taskSize === 'large') return { reason: "the task's card says it is large" };
  if (!size?.class) return { reason: "the task's size cannot be read" };
  const covered = upTo === 'M' ? ['S', 'M'] : ['S'];
  if (!covered.includes(size.class)) return { reason: `the task is of size ${size.class}, and agentPool.lessThinking covers size ${covered.join(' and ')}` };
  const label = [meta.labels ?? []].flat().find((l) => KEPT_LABELS.includes(String(l).toLowerCase()));
  if (label) return { reason: `the task has the label ${label}` };
  const gate = (Array.isArray(meta.paths) ? meta.paths : []).find((file) => /gate/i.test(path.posix.basename(file.replaceAll('\\', '/'))));
  const risky = fastLaneHarnessProblem({ meta }, project) ?? fastLaneSensitiveProblem({ meta }) ?? (gate && `planned path has gate in its file name: ${gate}`);
  return risky ? { reason: risky } : lowerStart(project, start);
}

// The pump's start lines, one per saving, for the provider its builds run on. `start` is economyStart of src/run-effort.mjs.
export function savingLines(project, { provider, short, ...start }, platform = process.platform) {
  const { problem, lessThinking: upTo, carried, lean } = economySetting(project);
  const line = (saving, on, text) => `economy saving, ${saving}: ${on ? 'in force' : 'not in force'}: ${text}`;
  const lower = problem ? { reason: problem } : upTo === 'off' ? { reason: 'agentPool.lessThinking is off' } : lowerStart(project, start);
  const carry = provider === 'claude' ? { reason: 'builds run on Claude, whose conversation would load its instructions and whole history again and cost more than a fresh start' }
    : provider !== 'codex' ? { reason: `hb carries Codex conversations only, and builds run on ${provider ?? 'an unknown provider'}` }
      : problem ? { reason: problem }
        : platform === 'win32' ? { reason: 'the agent pool, which carries them, is not offered on Windows' }
          : !carried ? { reason: `${manifestName(project)} sets no agentPool.continue.codex` } : null;
  const steps = Object.entries(short ?? {}).flatMap(([workflow, ids]) => ids.map((id) => `${workflow}.${id}`));
  return [
    line('less thinking', lower.level, lower.level ? `a build of a task of size ${upTo === 'M' ? 'S or M' : 'S'} starts at ${lower.level} instead of ${start.level}, unless its card or its files ask for more; reviews keep their level` : lower.reason),
    line('carried conversations', !carry, carry ? carry.reason : `a build continues an idle Codex conversation of the same step, model and level, up to ${carried.idleSeconds} seconds idle and ${carried.contextTokens} tokens long`),
    line('short prompts', steps.length, steps.length ? `the short text goes to ${steps.join(', ')}`
      : problem ?? (lean.length ? 'the active release has no short text for the steps leanPrompts names; it works for steps on a frontier model, from the next release on' : `${manifestName(project)} names no step in leanPrompts`)),
  ];
}

// At most three groups of small tasks that plan a change to the same file: the oldest task stays, a task is in one group
// only, and the group with the most tasks, then the one with the oldest task, comes first. tasks: [{ id, ordinal, files }]
export function repairGroups(tasks) {
  const groups = [];
  let left = [...tasks].sort((a, b) => a.ordinal - b.ordinal);
  while (groups.length < GROUPS) {
    const files = Map.groupBy(left.flatMap((task) => [...new Set(task.files)].map((file) => ({ task, file }))), (x) => x.file);
    const [best] = [...files].map(([file, rows]) => ({ file, tasks: rows.map((r) => r.task) })).filter((g) => g.tasks.length > 1)
      .sort((a, b) => b.tasks.length - a.tasks.length || a.tasks[0].ordinal - b.tasks[0].ordinal);
    if (!best) break;
    groups.push({ file: best.file, ids: best.tasks.map((t) => t.id) });
    left = left.filter((t) => !best.tasks.includes(t));
  }
  return groups;
}

// The open small tasks a person may still join: not approved, claimed, paused or held, and no parent of others. read(args)
// answers a task-script read of the local ledger.
function joinable(project, read) {
  // shortcut: one read per open task at each pump start, a batch read when a backlog holds hundreds of them.
  return read(['list', '--status', 'IDEA,REFINING', '--no-fetch', '--json']).tasks
    .filter((t) => !t.claimant && !t.condition && !t.groomHold && !t.children?.length)
    .flatMap(({ id, ordinal }) => {
      const { meta, size } = read(['show', id, '--no-fetch', '--json']);
      const files = (Array.isArray(meta.paths) ? meta.paths : []).map((f) => path.posix.normalize(f.replaceAll('\\', '/')))
        // A folder two tasks name is no shared file.
        .filter((f) => !f.endsWith('/') && !fs.statSync(path.join(project, f), { throwIfNoEntry: false })?.isDirectory());
      return size?.class === 'S' ? [{ id, ordinal, files }] : [];
    });
}

const joinLine = ({ file, ids: [stays, ...others] }, actor, profile) => {
  const note = `Take the work of ${others.join(', ')} into this task: they are small repairs of the same file, ${file}. Give each its own acceptance criterion.`;
  return `small repairs of ${file} could be one task, with one start, check and landing: ${[stays, ...others].join(', ')}. Nothing is joined for you; to join them into ${stays}, run hb run hornbook-groom ${shellArg(note)} --task ${stays} --as ${shellArg(actor)}${profile === undefined ? '' : ` --profile ${shellArg(profile)}`}, and close the others once their work is in its criteria`;
};

// What an economy pump says after its start line. A read that fails costs its own lines, never the pump.
export function economyLines(project, actor, profile, { start, read }) {
  const said = (what, lines) => { try { return lines(); } catch (e) { return [`economy: ${what} cannot be read: ${String(e.message).split('\n')[0]}`]; } };
  return [...said('the savings in force', () => savingLines(project, start())),
    ...said('the small repairs worth joining', () => repairGroups(joinable(project, read)).map((g) => joinLine(g, actor, profile)))];
}
