// The one next step of a task for the actor who asks, from the task's stage and that actor's roles. Every command that
// changes a task and the start screen print it, so the wording is the same everywhere. Pure: it reads only the view it
// is given (stepView in task.mjs builds it from the ledger).
//
// view: { id, stage, paused, children: [id], actor: 'host:name' | null,
//   roles: Set of 'po' | 'owner' | 'coordinator' (each held by the task's own field or a delegation that counts) and
//   'claimant' | 'implementer', lead: whether the actor is the task's own coordinator or PO field, which hb deliver,
//   hb lane land and harness-integrate require (a delegation does not do), canResume: whether a resume by the actor
//   counts, po, owner, coordinator, implementer, claimant, waits, openTask, openCode, onlyPo, goalFit, reviewNeed,
//   integration, version, verify, integrated, peers: [id] (other VERIFY tasks the actor lands with this one),
//   nextReady: the task a pool agent would claim next, once this one is DONE, file: the task's path in the checkout }
// Returns { mine, lines }: mine is true when the actor is the one who acts. A line is either a command to paste, alone,
// or a sentence; a sentence that leads into commands ends with a colon.

export const ADMISSION = '--admission "<the instruction you follow and your capacity decision>"';

// The roles and who records them: one text, printed by hb start and hb task new, and copied word for word into the
// hb-delivery skill, docs/agent-guide.md and README (test/next-step.test.mjs keeps the copies equal).
export const ROLES = [
  ['product owner (po)', 'decides what is built: approves READY, declines a version, changes scope, closes what will not be done', 'a person, or an agent the person delegated'],
  ['owner', 'accepts or rejects the integrated result', 'a person, or an actor the owner delegated'],
  ['coordinator', 'refines tasks, weighs findings, integrates', 'an agent or a person the project names'],
  ['implementer', 'claims and builds', 'the actors the task names, or pool:agents for any agent'],
];
export const COMBINE = 'One actor may hold several roles: often one person is product owner and owner, and one agent coordinates and builds.';
export const APART = 'Whatever the roles, these stay apart: a review or recheck by whoever built the change does not count, a task text is grilled by someone other than its drafter, and a fast-lane diff is attested only by the coordinator or PO after a review by someone who did not build it.';
export const NAMES = 'Names: a person is human:<name>; an agent is <host>:<name>, its host its own program (claude, codex) and its name given by the person or the project (a pool builder\'s name by whoever starts it); never pick your own name or role.';
export const RECORDING = 'Roles are the person\'s to give: the person records them, as themselves and in their own words, with hb task role-default <role> <value> --channel "<their words and where>" --as human:<name>; an agent asks, shows the person these lines, and never writes a person\'s name into a role or runs a command under a person\'s name. A recorded delegate acts for the person under its own name, with its delegation, never under the person\'s.';
export const roleTableMarkdown = () => ['| Role | Decides | Who may hold it |', '| --- | --- | --- |', ...ROLES.map((r) => `| ${r.join(' | ')} |`)].join('\n');

// The commands a delegate may not run, said plainly with the names that may.
const leadOnly = (v, what) => `as a delegate you may not ${what}: it needs ${v.id}'s own coordinator (${v.coordinator || 'none'}) or PO (${v.po || 'none'})`;

// Building a claimed task: its own coordinator or PO drives it in the foreground; any other claimant runs the workflow.
// After a failed run, the same command starts over in a fresh worktree; hb run --resume <run id> continues the failed
// run in its own (docs/guide.md, "Continuing a stopped task run").
const build = (v, as) => (v.lead
  ? [`hb deliver ${v.id} --as ${as} ${ADMISSION}`]
  : [`hb run harness-task --task ${v.id} --as ${as}`, `hb run --wait <the run id it printed> --as ${as}`,
    ...(v.roles.has('coordinator') || v.roles.has('po') ? [leadOnly(v, 'drive it with hb deliver')] : [])]);

// Weighing open findings, the coordinator's (or its delegate's) step.
const adjudicate = (id, subject, as) => [`hb run harness-adjudicate --task ${id} --subject ${subject} --as ${as}`,
  `hb run --check <the run id it printed> --as ${as}`, 'to confirm the proposal it prints, run that check again with --digest <the sha256 it prints>'];

// The product owner's other answer before implementation: the project will not do the task. Close ends it (CLOSED, with
// a kind); a decline (hb task ready --decline) only refuses this version of the text.
const closeLines = (id, as) => ['or, if the project will not do it, close it (kind declined, duplicate with --of <id>, obsolete or not-a-fit; hb task reopen brings it back):',
  `hb task close ${id} --kind declined --reason "<one sentence>" --as ${as}`];

// When nobody holds a role yet, the agent asks the person, and the person records the roles (RECORDING).
const noRoles = (v) => [
  `no role is set on ${v.id} yet: ask the person you work for who the product owner and the owner are and whether you coordinate, build or both`,
  RECORDING,
  NAMES,
  `the person records the roles every new task gets, one line per role (po, owner, coordinator, implementer):`,
  'hb task role-default <role> <value> --channel "<their words and where>" --as human:<name>',
  `and fills ${v.id}'s own role fields in ${v.file ?? `its file under backlog/tasks/`}, then saves it as themselves:`,
  `hb task save ${v.id} --as human:<name>`];

export function nextStep(v) {
  const step = stepFor(v);
  // A product owner at IDEA, REFINING or READY (no claim yet) may also close the task.
  if (v.roles.has('po') && ['IDEA', 'REFINING', 'READY'].includes(v.stage) && !v.claimant && !v.paused && !v.children?.length && v.coordinator) {
    step.lines.push(...closeLines(v.id, v.actor ?? '<host>:<name>'));
  }
  return step;
}

function stepFor(v) {
  const { id } = v;
  const as = v.actor ?? '<host>:<name>';
  const has = (...roles) => roles.some((r) => v.roles.has(r));
  const mine = (...lines) => ({ mine: true, lines });
  const wait = (...lines) => ({ mine: false, lines });
  if (v.children?.length) return wait(`${id} is a parent: its stage follows its children ${v.children.join(', ')}; work on them`);
  if (v.stage === 'CLOSED') return wait(`${id} is closed; only its PO brings it back: hb task reopen ${id} --channel "<the PO's words and where>" --as ${v.po || '<po>'}`);
  if (v.stage === 'DONE') {
    return wait(v.nextReady ? `${id} is done; the next task to build is ${v.nextReady}: hb task claim ${v.nextReady} --as <an implementer>`
      : `${id} is done; no task is ready to build now (hb task next --parallel 1 says why)`);
  }
  // Only a person lifts a pause: the PO, the owner or a human delegate of the PO (state.mjs ignores any other resume).
  if (v.paused) {
    return v.canResume ? mine(`hb task resume ${id} --channel "<your words and where you said them>" --as ${as}`)
      : wait(`${id} is paused; only a person resumes it: its PO (${v.po || 'none'}), its owner (${v.owner || 'none'}) or a human delegate of the PO`);
  }
  switch (v.stage) {
    case 'IDEA':
    case 'REFINING':
      // No role holds the task yet: whoever created it names them; the start screen offers it to nobody.
      if (!v.coordinator) return wait(...noRoles(v, as));
      if (v.openTask) {
        return has('coordinator') ? mine(...adjudicate(id, 'task', as))
          : wait(`${id} has open grill findings; its coordinator (${v.coordinator}) weighs them`);
      }
      if (v.onlyPo) {
        return has('po') ? mine(`hb task ready ${id} --channel "<your words and where you said them>" --as ${as}`)
          : wait(`${id} waits for its PO (${v.po || 'none'}): hb task ready ${id} --channel "<the PO's words>" --as ${v.po || '<po>'}`);
      }
      // Grooming is the coordinator's: a PO who does not coordinate waits for the draft and approves it.
      if (has('coordinator')) {
        return mine(...(v.goalFit ? [] : [`hb task goal-fit ${id} yes|partly|no "<the goals it serves and why>" --as ${as}`]),
          `hb run harness-groom --task ${id} --as ${as}`, `hb run --wait <the run id it printed> --as ${as}`, `hb task status ${id}`);
      }
      return wait(`${id} is being refined by its coordinator (${v.coordinator}); hb task status ${id} names what READY lacks`);
    case 'READY':
      if (v.waits) return wait(`${id} waits: ${v.waits}`);
      if (has('implementer')) return mine(`hb task claim ${id} --as ${as}`, ...build(v, as));
      return wait(`${id} is READY for its implementer (${v.implementer || 'none'}): hb task claim ${id} --as <an implementer>`);
    case 'IMPLEMENTING':
      if (has('claimant')) return mine(...build(v, as));
      if (!v.claimant) {
        return has('implementer') ? mine(`${id} has no claim; claim it again, and its finished work is kept:`, `hb task claim ${id} --as ${as}`, ...build(v, as))
          : wait(`${id} has no claim; its implementer (${v.implementer || 'none'}) claims it again: hb task claim ${id} --as <an implementer>`);
      }
      return wait(`${id} is being built by ${v.claimant}`);
    case 'REVIEW':
      if (v.openCode) {
        return has('coordinator') ? mine(...adjudicate(id, 'code', as))
          : wait(`${id} has open review findings; its coordinator (${v.coordinator || 'none'}) weighs them`);
      }
      if (has('claimant') && v.lead) return mine(`hb deliver ${id} --as ${as}`);
      if (has('claimant')) return wait(`${id} needs an independent review (${v.reviewNeed ?? 'no review yet'}); a reviewer who did not build it records it, not you`);
      return wait(`${id} needs an independent review (${v.reviewNeed ?? 'no review yet'}); a reviewer who did not build it reads git diff origin/${v.integration}...origin/hb/task/${id} and records: hb task record ${id} review --file <review.json> --as <reviewer>`);
    case 'VERIFY':
      if (!has('coordinator', 'po')) return wait(`${id} waits for its coordinator (${v.coordinator || 'none'}) to integrate it`);
      if (!v.lead) return wait(leadOnly(v, 'integrate it'));
      // hb deliver needs the claim; without it, the lane lands one task or several (harness-integrate is the other route).
      if (has('claimant') && !v.peers?.length) return mine(`hb deliver ${id} --as ${as} ${ADMISSION}`);
      return mine(`hb lane prep ${[id, ...(v.peers ?? [])].join(' ')}`, 'hb lane check', `hb lane land --as ${as}`);
    case 'ACCEPTANCE': {
      const accept = `hb task accept ${id} --expect-version ${v.version} --expect-verify ${v.verify ?? '<verify receipt>'}${v.integrated ? ` --expect-integrated ${v.integrated}` : ''} --channel "<the decision and where it was said>" --as ${has('owner') ? as : v.owner || '<owner>'}`;
      return has('owner') ? mine(`check the integrated result on ${v.integration} against the acceptance criteria (hb task show ${id}), then:`, accept,
        'or, to send it back instead:', `hb task reject ${id} --to <STAGE> --reason "<why>" --channel "<your words>" --as ${as}`)
        : wait(`${id} waits for its owner (${v.owner || 'none'}): ${accept}`);
    }
    default:
      return wait(`hb task status ${id} names what ${id} needs`);
  }
}
