// The one step still missing between hb apply and the first push (DH-3065). A run is cut from the workflow remote, so a
// setup that only this checkout has stops every launch; hb start, hb doctor, hb run and hb deliver all name it with these words.
import { bashQuote } from '../components/backlog/lib/git-objects.mjs';
import { committedState } from './committed-state.mjs';
import { stateRel } from './names.mjs';
import { missingFromTree, readActive, readRelease } from './project.mjs';
import { localGit, releaseTarget, routeOf } from './release-target.mjs';

const COMMIT = 'git commit -m "Set up Hornbook"';

// null when the setup is saved, or when something else is wrong and has its own message: no readable release, or a commit
// that lacks some of its files. Else { state: 'uncommitted' | 'unpushed', step, line }: `line` ends with `step`. Only local refs are read.
export function setupStep(project, route = routeOf(project).route) {
  const git = localGit(project);
  const { release } = readActive(project);
  if (!route || !release || !git('rev-parse', '--is-inside-work-tree').ok) return null;
  const target = releaseTarget(project, route);
  // Any activation the target branch holds means the first push happened; an upgrade has its own advice.
  // On a private route a person's own push moves the remote's ordinary tracking ref, and hb's next fetch the route's own.
  // While the integration branch is unknown here, the branch the line below names and the one the release check found count.
  const here = git('branch', '--show-current').stdout.trim();
  const branch = target.branch ?? here;
  const refs = [target.ref, target.fallback?.tip, branch && `refs/remotes/${route.alias}/${branch}`].filter(Boolean);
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
  const step = `${elsewhere ? `bring the setup commit to ${branch}, then ` : ''}run git push ${route.alias} ${bashQuote(branch)}`;
  return { state: 'unpushed', step, line: `the Hornbook setup is committed but not pushed to ${name} yet: ${step}` };
}
