import path from 'node:path';
import fs from 'node:fs';
import { noHarnessProject, NO_HARNESS_LINE } from '../components/backlog/lib/no-harness.mjs';
import { hbId, thisHb, touchProject } from '../src/changes.mjs';
import { activatedAt, orientation, readsOnly, releaseGate, wayOut } from '../src/session.mjs';
import { builderRoot, startEnv } from '../src/identity.mjs';
import { hbOrigin } from '../src/cli-origin.mjs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { printedArg, readActive, verifyScripts } from '../src/project.mjs';
import { hostPath, hostRelease, verifyHost } from '../src/host.mjs';
import { manifestName, statePath, stateRel } from '../src/names.mjs';
import { exists } from '../src/util.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { guardSplitRouting, guardWorkflowGitContext, guardWorkflowRemote, guardWorkflowWrite, openRemoteMemo, remoteAnswers, unroutedCommand, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { asksHelp, taskWritesWorkflowRefs } from '../components/backlog/lib/task-args.mjs';
import { typedRead, typedScript } from '../src/task-reads.mjs';
import { projectAbove } from '../src/wrong-turns.mjs';
import { guardActor, guardProject, withLocalGit } from './hb-gates.mjs';

// On a private workflow route every command runs except the ones that cannot tell the two remotes apart (unroutedCommand
// in components/backlog/lib/remotes.mjs, DH-1076). The commands that only replace or inspect the installed release
// still run when that release is older than the split-routing marker, so a project can be moved onto a current one.
const RELEASE_WAY_OUT = new Set(['apply', 'upgrade', 'install', 'activate', 'rollback', 'build', 'validate', 'diff', 'changes', 'guide', 'doctor', 'host', 'outdated', 'extract', 'init']);

// Gate 1 lets a project behind this hb keep working with a notice. An older hb or a checkout missing its integration
// branch's release made by this hb still refuses. Gate 2 advises on reads and refuses writes until an agent session
// runs hb start on this hb and release. The command also updates the user store's project list (hb projects).
export function orientationGate(projectDir, name, rest, flags, called = process.argv.slice(2), personOnly = false, probeIdentity) {
  return withLocalGit(() => localOrientationGate(projectDir, name, rest, flags, called, personOnly, undefined, probeIdentity), name === 'startup');
}

export function localOrientationGate(projectDir, name, rest, flags, called, personOnly, metricProject, probeIdentity) {
  const session = guardActor(projectDir, name, called);
  if (personOnly) return;
  let active;
  try { active = metricProject ? metricProject.active : readActive(projectDir); } catch { return; }
  if (!active?.release) return;
  // Version and help only read the identity cache (DH-2260); startup never writes it either.
  const finish = me => checkOrientation(projectDir, name, rest, flags, session, active, metricProject, me);
  if (probeIdentity) return probeIdentity().then(me => withLocalGit(() => finish(me)));
  return finish(metricProject ? metricProject.identity() : thisHb({ writeCache: !['startup', 'version', 'help'].includes(name) && !flags.help }));
}

function checkOrientation(projectDir, name, rest, flags, session, active, metricProject, me) {
  if (!metricProject && name !== 'startup') {
    const listError = touchProject(projectDir, { me });
    if (listError) console.error(`hb: ${listError}; the command goes on`);
  }
  let gateIdentity = me;
  if (['run', 'deliver', 'lane', 'guide'].includes(name)) {
    try {
      const bound = hostRelease(projectDir);
      const snapshot = hostPath(bound.builder);
      if (fs.realpathSync(builderRoot) === fs.realpathSync(snapshot)) {
        verifyHost(snapshot, bound.builder);
        gateIdentity = bound.builder;
      }
    } catch { /* An unverified host keeps the ordinary diagnostic. */ }
  }
  const gate = releaseGate({
    project: projectDir, active, cmd: name, args: rest, opts: flags, me: gateIdentity, as: flags.as,
    origin: () => hbOrigin(projectDir),
    agent: () => !!session && !session.unknown,
    writeFree: !!metricProject || name === 'startup',
  });
  for (const line of gate.lines) console.error(line);
  if (gate.refuse) process.exit(1);
  // The way out of gate 1 passes gate 2 too (there the hb run forms that wait for, check or cancel a run count as reads),
  // or an agent could neither update the project nor orient.
  if (name !== 'run' && wayOut(name, rest, flags)) return;
  const check = orientation({ project: projectDir, release: active.release, activated: activatedAt(active), hb: hbId(me), reads: readsOnly(name, rest, flags), as: flags.as, session });
  for (const line of check.lines) console.error(line);
  if (check.refuse) process.exit(1);
  return { state: gate.state, told: gate.lines.length > 0, identity: gateIdentity, active: JSON.stringify(active) };
}

export function guardStagedGitContext() {
  try { guardWorkflowGitContext(process.env); }
  catch (e) { console.error(`hb: ${e.message}`); process.exit(1); }
}

// On a private route the installed task script must carry the split-routing marker before hb runs it (DH-1076).
function guardInstalledScript(project, config) {
  if (config.alias === 'origin' || !exists(statePath(project, 'bin/task.mjs'))) return;
  guardSplitRouting(statePath(project, 'bin/lib/remotes.mjs'), `the active release's task script in ${stateRel(project, 'bin')}`);
}

export function guardStagedWorkflow(project, command, writesRefs = false) {
  try { checkWorkflow(project, command, writesRefs); }
  catch (e) { console.error(`hb: ${e.message}`); process.exit(1); }
}

export function checkWorkflow(project, command, writesRefs) {
  const config = workflowConfig(project, routeGit);
  if (writesRefs) guardWorkflowWrite(config);
  guardWorkflowRemote(config.alias, command, !unroutedCommand(command));
  // The task script works from the checkout root on a private route; a project below it would get another state folder.
  if (config.alias !== 'origin' && fs.realpathSync(project) !== fs.realpathSync(config.checkout)) {
    throw new Error(`workflowRemote routing refused: hb ${command} runs from the checkout root on a private workflow route; select it with --project ${printedArg(config.checkout)}`);
  }
  if (!RELEASE_WAY_OUT.has(command)) guardInstalledScript(project, config);
  return config;
}

// Why hb start and hb task find no task script: no release is active yet, or the active one has no backlog component.
export const noTaskScript = (project) => (readActive(project).release
  ? `this project has no backlog component; add it to ${manifestName(project)} and activate`
  : 'no active release in this project; run hb apply first');

// Whether the installed task script takes direct --preflight. An older one would ask for the range and checks of a record.
async function knowsPreflight(projectDir) {
  try {
    const { checkTaskArgs, parseTaskArgs } = await import(pathToFileURL(statePath(projectDir, 'bin/lib/task-args.mjs')).href);
    checkTaskArgs(parseTaskArgs(['direct', '--preflight', 'X-1']));
    return true;
  } catch { return false; }
}

// hb task forwards to the project's pinned script, after checking it against the installed release.
export async function forwardTask(taskAt, taskIntro) {
  // Every way out of here ends the process, so the answers last for this one command.
  openRemoteMemo();
  // --project may come before or after `task`; it is hb's option, so it is not passed on.
  const called = process.argv.slice(2);
  const flag = process.argv.indexOf('--project');
  let projectDir = path.resolve(flag > 1 ? process.argv[flag + 1] : '.');
  // Help names no file, so in a subfolder the project's own script answers it (DH-3085).
  if (flag < 0 && noHarnessProject(projectDir) && asksHelp(process.argv.slice(taskAt + 1))) projectDir = projectAbove(projectDir) ?? projectDir;
  if (flag > taskAt) process.argv.splice(flag, 2);
  guardProject(projectDir);
  const staged = !['help', '--help'].includes(process.argv[taskAt + 1]);
  if (staged) guardStagedGitContext();
  const script = statePath(projectDir, 'bin/task.mjs');
  orientationGate(projectDir, 'task', [], {}, called, true);
  const hasScript = exists(script);
  if (hasScript) {
    // The release gate uses local evidence and can refuse without discovering a route.
    const asAt = process.argv.findIndex((a) => a === '--as' || a.startsWith('--as='));
    const asArg = asAt > 0 ? process.argv[asAt] : '';
    orientationGate(projectDir, 'task', process.argv.slice(taskAt + 1), { help: process.argv.includes('--help'), as: asAt > 0 ? (asArg === '--as' ? process.argv[asAt + 1] : asArg.slice(5)) : undefined }, called);
  }
  if (staged) guardStagedWorkflow(projectDir, 'task', taskWritesWorkflowRefs(process.argv.slice(taskAt + 1)));
  if (!hasScript) {
    const words = process.argv.slice(taskAt + 1);
    if (asksHelp(words) && !exists(statePath(projectDir, 'active.json'))) {
      console.log(taskIntro(words[0] === 'help' ? words[1] : words[0]));
      process.exit(0);
    }
    if (noHarnessProject(projectDir)) { console.error(NO_HARNESS_LINE); process.exit(1); }
    console.error(`hb: ${noTaskScript(projectDir)}`); process.exit(1);
  }
  const drift = verifyScripts(projectDir);
  if (drift.length) { console.error(`hb: the task script differs from the active release:\n  ${drift.join('\n  ')}`); process.exit(1); }
  if (process.argv[taskAt + 1] === 'direct' && process.argv.includes('--preflight') && !process.argv.includes('--help') && !(await knowsPreflight(projectDir))) {
    console.error('hb: the installed task script of this project does not know hb task direct --preflight yet; nothing was asked or written. Bring the project to the current release with hb upgrade, then ask again');
    process.exit(1);
  }
  // HB_PROJECT pins the script to the project whose release was just verified.
  // HB_TYPED_PROJECT is the --project the person typed, or empty: a corrected command repeats it.
  const env = { ...process.env, HB_PROJECT: projectDir, HB_TYPED_PROJECT: flag > 1 ? called[flag - 1] : '' };
  const args = process.argv.slice(taskAt + 1);
  // Runs the verified script in this process, with options no environment variable can set, and ends with its status.
  const answer = async (script, options) => {
    const res = await script.run(args, { project: projectDir, env, stdout: (s) => process.stdout.write(s), stderr: (s) => process.stderr.write(s), ...options });
    await new Promise((resolve) => process.stdout.write('', () => process.stderr.write('', resolve)));
    process.exit(res.status);
  };
  // hb task direct refuses a task in a run that has not ended, which only Archon knows. The list goes to the verified
  // script in this process, as an option no environment variable can set.
  // Its --preflight judges no run, so it needs no Archon.
  if (process.argv[taskAt + 1] === 'direct' && !process.argv.includes('--help') && !process.argv.includes('--preflight')) {
    const { listRuns } = await import('../src/pump.mjs');
    let live;
    try { live = [...new Set(listRuns(projectDir).filter((r) => !['completed', 'failed', 'cancelled'].includes(r.status)).map((r) => r.task).filter(Boolean))]; }
    catch (e) { console.error(`hb: cannot read this project's runs from Archon (${e.message}); nothing recorded`); process.exit(1); }
    await answer(await import(pathToFileURL(script).href), { cwd: process.cwd(), live });
  }
  const loaded = typedRead(args) ? await typedScript(script) : null;
  if (loaded) {
    // The script would ask Git the same about the checkout and its remotes. The notice is of use only before the answer, as in
    // the program's own start.
    const notice = (s) => { try { fs.writeSync(2, s); } catch { process.stderr.write(s); } };
    await answer(loaded, { cwd: projectDir, answers: remoteAnswers(), notice });
  }
  const res = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', cwd: projectDir, env, ...startEnv(env), windowsHide: true });
  process.exit(res.status ?? 1);
}

export { noHarnessProject };
