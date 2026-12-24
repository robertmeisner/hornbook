// hb start in a clone that has only a project's public remote (DH-2862): the backlog is kept on a private remote the
// clone never had, so whoever works here is a guest without a role, and this screen takes the place of the start screen.
import { git } from './util.mjs';

const REFUSAL = /^task: workflowRemote routing refused: configure the (\S+) remote with readable fetch and push destinations$/m;

// The private remote's alias when the task script failed for it in a guest's clone, else null. A clone that has read the
// private backlog fails with the same words once its remote is removed or renamed, but it still holds refs/hb/workflow/.
export function guestOf(project, stderr) {
  const alias = REFUSAL.exec(stderr)?.[1];
  if (!alias || alias === 'origin') return null;
  // Git answers 1 for no match; a remote that is there but has no usable URL is a wrong remote, not a missing one.
  const remote = git(project, 'config', '--get-regexp', `^remote\\.${alias.replaceAll('.', '\\.')}\\.`);
  const known = git(project, 'for-each-ref', '--count=1', 'refs/hb/workflow/');
  return remote.status === 1 && known.ok && !known.stdout ? alias : null;
}

export const guestScreen = (alias, as = '<host>:<name>') => [
  `the backlog cannot be reached: it is kept on the private remote ${alias}, which this clone lacks. Ask for the text of your task: somebody with access prints it with hb task show <id>`,
  `if you have access to ${alias} yourself: run git remote add ${alias} <URL>, then hb sync, then hb start --as ${as} again`,
  'you are a guest here: you have no role, and you claim, approve and record nothing',
  'what works: hb guide, hb changes, hb doctor, and the project\'s own files, tools and tests',
  'what does not: hb task and every other command that needs the backlog; workflows do not run in this clone (hb run, hb deliver, hb pump, hb lane), not even after hb tools, which is a large download',
  'your work: make a branch of your own, commit there, and run the project\'s own checks',
  'handing it back: give the person your commits as patch files (git format-patch) or as a branch, with the checks you ran and their results',
  'never change workflowRemote or create a backlog to get past a refusal: that could put the private backlog on the public remote',
  'push or publish only what the person asked you to',
];
