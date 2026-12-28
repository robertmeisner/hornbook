// hb init's own next steps, built from what it did: a step about the checks it wrote or the model set it picked only
// when it created the manifest (DH-2228). Each has the shape of doctor's next-step items; `step` is the printed text.
import { CODEX_QUESTION } from './doctor.mjs';
import { CANNOT_LAND, ONE_CHECK } from '../components/backlog/lib/no-checks.mjs';

const item = (id, what, why, step, check) => ({ id, what, why, actor: 'agent', step, check });

export function initNextSteps({ manifest, checks, route, manifestFile }) {
  const steps = [];
  if (route) steps.push(item('init-route', `the private workflow route ${route.alias}`, 'origin must never receive the setup or activation',
    `before hb apply, push the known code tip to the private integration branch (git push ${route.alias} <branch>); after hb apply or hb upgrade, deliver only the reviewed setup to the recorded integration branch on ${route.alias} with authorization. Confirm the release with hb doctor. Only the owner publishes to origin by hand. Every clone that works on the project needs the ${route.alias} remote and a current hb.`,
    `the integration branch is on ${route.alias}`));
  if (manifest === 'created') {
    // DH-2723: without a found check there is nothing to check yet, and hb apply refuses; the step says what it needs.
    steps.push(Object.keys(checks ?? {}).length ? item('init-checks', `the checks hb init derived into ${manifestFile}`, 'every build runs them',
      `check the checks hb init wrote into ${manifestFile}: the commands that test this project`, `the checks in ${manifestFile} test this project`)
      : item('init-checks', `the checks of this project in ${manifestFile}`, 'hb apply refuses a project that names none',
        `hb init found no checks, and ${CANNOT_LAND}: before hb apply, add a check to "checks" in ${manifestFile} (${ONE_CHECK}), for example "checks": { "test": "<command>" }. Only a project that is judged elsewhere writes "checks": "none"`,
        `"checks" in ${manifestFile} names a command or is "none"`));
    steps.push(item('init-models', 'the model set hb init picked', 'it decides which tools run the AI steps',
      CODEX_QUESTION.before, `"modelSet" in ${manifestFile} is the person's choice`));
  }
  // The ledger's first commit carries this name: an agent its own, a person at a terminal theirs.
  steps.push(item('init-apply', 'install the harness', 'nothing runs before a release is active',
    'hb apply --as <host>:<name> (your own name; a person at a terminal gives human:<their name>)', 'hb doctor shows the active release'));
  return steps;
}
