// The one step still missing between hb apply and the first push (DH-3065). A run is cut from the workflow remote, so a
// setup that only this checkout has stops every launch; hb start, hb doctor, hb run and hb deliver all name it with these words.
import { bashQuote } from '../components/backlog/lib/git-objects.mjs';
import { committedState } from './committed-state.mjs';
import { stateRel } from './names.mjs';
import { missingFromTree, printedArg, readActive, readRelease } from './project.mjs';
import { fetchCommand, localGit, releaseTarget, routeOf } from './release-target.mjs';
import { changedPaths, setupFiles } from './setup-files.mjs';

const COMMIT = 'git commit -m "Set up Hornbook"';

// null when the setup is saved, or when something else is wrong and has its own message: no readable release, or a commit
// that lacks some of its files. Else { state: 'uncommitted' | 'unfetched' | 'unpushed', step, line }: `line` ends with `step`.
// Only local refs are read. `missing` says a fetch just found no such branch on the remote, so the push is what is left.
export function setupStep(project, route = routeOf(project).route, { missing = false } = {}) {
  const git = localGit(project);
  const { release } = readActive(project);
  if (!route || !release || !git('rev-parse', '--is-inside-work-tree').ok) return null;
  const target = releaseTarget(project, route);
  // Any activation the target branch holds means the first push happened; an upgrade has its own advice.
  // On a private route a person's own push moves the remote's ordinary tracking ref, and hb's next fetch the route's own.
  // While the integration branch is unknown here, the branch the line below names and the one the release check found count.
  const here = git('branch', '--show-current').stdout.trim();
  const branch = target.branch ?? here;
  const refs = [target.ref, target.fallback?.tip, ...(branch ? [route.ref(branch), `refs/remotes/${route.alias}/${branch}`] : [])].filter(Boolean);
  if (refs.some((ref) => committedState(project, ref, 'active.json').ok)) return null;
  const committed = committedState(project, 'HEAD', 'active.json').ok;
  if (committed && missingFromTree(project, 'HEAD').length) return null;
  try { if (!readRelease(project, release).release) return null; } catch { return null; }
  if (!branch) return null;
  const remote = git('remote', 'get-url', route.alias).ok, name = `${route.alias}/${branch}`;
  const elsewhere = here !== branch;
  if (!committed) {
    // hb upgrade stages the setup itself; hb apply prints the git add commands, and prints them again when run again.
    // A plain `git add .` leaves out the release folder, which the state folder's own .gitignore hides.
    const staged = ['active.json', `releases/${release}/release.json`].every((file) => git('ls-files', '--error-unmatch', '--', stateRel(project, file)).ok);
    const step = `${elsewhere ? `on ${branch}, ` : ''}run ${staged ? COMMIT : `hb apply and the git add commands it lists, then ${COMMIT}`}`;
    return { state: 'uncommitted', step, line: `the Hornbook setup is not committed yet${remote ? `, and ${name} needs it` : ''}: ${step}` };
  }
  if (!remote) return null;
  // A clone of another branch has the setup from the remote, and nothing here says whether the integration branch has it too.
  const known = (ref) => git('rev-parse', '--verify', '--quiet', ref).ok;
  if (!missing && ![route.ref(branch), `refs/remotes/${name}`].some(known) && cameFromRemote(git, stateRel(project, 'active.json'))) {
    const step = `run ${fetchCommand(route.alias, branch, route.ref(branch))}`;
    return { state: 'unfetched', step, line: `this clone has not fetched ${name} yet, so hb cannot tell whether the Hornbook setup is on it: ${step}` };
  }
  const step = `${elsewhere ? `bring the setup commit to ${branch}, then ` : ''}run git push ${route.alias} ${bashQuote(branch)}`;
  return { state: 'unpushed', step, line: `the Hornbook setup is committed but not pushed to ${name} yet: ${step}` };
}

// Whether any branch fetched from a remote holds an activation. The backlog branch never does, so a first setup is not taken for one.
const cameFromRemote = (git, file) => Boolean(git('log', '-1', '--format=%H', '--remotes', '--glob=refs/hb/workflow/*', '--', file).stdout.trim());

// The commands that bring a commit made here to `branch` on the workflow remote, whose last fetched commit is `tip`.
// A push alone is refused once somebody else pushed, so what they pushed comes first. None without a remote.
export function pushCommands(project, route, branch, tip) {
  const git = localGit(project);
  if (!git('remote', 'get-url', route.alias).ok) return [];
  const to = `${route.alias} ${bashQuote(branch)}`;
  const behind = tip && git('merge-base', '--is-ancestor', tip, 'HEAD').status === 1;
  return [...(behind ? [`git pull --no-rebase --no-edit ${to}`] : []), `git push ${to}`];
}

// Whether HEAD is on `branch`, where its commits go to the remote with one push.
export const onBranch = (project, branch) => localGit(project)('branch', '--show-current').stdout.trim() === branch;

// A path as an argument of a printed git command. Only a name Git could read as a pattern gets the literal form.
const gitPath = (rel) => printedArg(/[*?[\]\\]|^:/.test(rel) ? `:(literal)${rel}` : rel);

const NAMED = 10; // more files than this are left to the command that lists them

// The same step for an activation after the first push, as hb apply --force and hb activate leave one (DH-3080); setupStep
// answers until then. `target` is where runs start from, as releaseComparison read it. null when nothing is left to save, and
// when `target` got another activation meanwhile: then the coordinator compares the two.
export function activationStep(project, target, route) {
  const git = localGit(project), { release } = readActive(project);
  const name = target.tip ? target.name : target.fallback?.name, tip = target.tip ?? target.fallback?.tip;
  if (!route || !release || !tip || !committedState(project, 'HEAD', 'active.json').ok) return null;
  const files = ['active.json', 'ledger.json', `releases/${release}`].map((file) => stateRel(project, file));
  const differs = (...range) => git('diff', '--quiet', ...range, '--', ...files).status === 1;
  if (git('diff', '--quiet', `HEAD...${tip}`, '--', files[0]).status !== 0) return null;
  const branch = name.slice(route.alias.length + 1), here = onBranch(project, branch), push = pushCommands(project, route, branch, tip);
  const away = push.length ? `; then bring that commit to ${branch} and push it` : '';
  if (differs('HEAD')) {
    const left = setupFiles(project, new Map([...changedPaths(project)].filter(([, xy]) => xy[1] !== ' ')));
    const add = [...left.addable, ...left.ignored, ...(left.release ? [left.release] : [])], older = left.olderReleases;
    const stage = add.length + older.length > NAMED ? [`hb activate ${release} and the git add commands it lists`]
      : [add.length && `git add -f -- ${add.map(gitPath).join(' ')}`, older.length && `git rm -r -q --cached -- ${older.map(gitPath).join(' ')}`].filter(Boolean);
    const step = `run ${[...stage, 'git commit -m "Save the Hornbook release"', ...(here ? push : [])].join(', then ')}${here ? '' : away}`;
    return { state: 'uncommitted', step, line: `the Hornbook setup has changes that are not committed yet${push.length ? `, and ${name} needs them` : ''}: ${step}` };
  }
  if (!push.length || !differs(`${tip}...HEAD`) || !differs(tip, 'HEAD')) return null;
  const step = here ? `run ${push.join(', then ')}` : `bring the setup commit to ${branch}, then run ${push.at(-1)}`;
  return { state: 'unpushed', step, line: `the Hornbook setup is committed but not pushed to ${name} yet: ${step}` };
}
