// hb init's own next steps, built from what it did: a step about the checks it wrote or the model set it picked only
// when it created the manifest (DH-2228). Each has the shape of doctor's next-step items; `step` is the printed text.
import { CODEX_QUESTION } from './doctor.mjs';

const item = (id, what, why, step, check) => ({ id, what, why, actor: 'agent', step, check });

export function initNextSteps({ manifest, route, manifestFile }) {
  const steps = [];
  if (route) steps.push(item('init-route', `the private workflow route ${route.alias}`, 'origin must never receive the setup or activation',
    `before hb apply, push the known code tip to the private integration branch (git push ${route.alias} <branch>); after hb apply and each hb upgrade, commit the setup or activation and push it to ${route.alias} only, never to origin. Every clone that works on the project needs the ${route.alias} remote and a current hb.`,
    `the integration branch is on ${route.alias}`));
  if (manifest === 'created') {
    steps.push(item('init-checks', `the checks hb init derived into ${manifestFile}`, 'every build runs them',
      `check the checks hb init wrote into ${manifestFile}: the commands that test this project`, `the checks in ${manifestFile} test this project`));
    steps.push(item('init-models', 'the model set hb init picked', 'it decides which tools run the AI steps',
      CODEX_QUESTION.before, `"modelSet" in ${manifestFile} is the person's choice`));
  }
  // The ledger's first commit carries this name: an agent its own, a person at a terminal theirs.
  steps.push(item('init-apply', 'install the harness', 'nothing runs before a release is active',
    'hb apply --as <host>:<name> (your own name; a person at a terminal gives human:<their name>)', 'hb doctor shows the active release'));
  return steps;
}
