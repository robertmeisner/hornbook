import { parseTask, renderTask } from '../../components/backlog/lib/format.mjs';

const sha = /^[0-9a-f]{40}$/;
export const instructionPath = '/work/instruction.md';

export function benchmarkCard(skeleton, instruction, paths) {
  const { meta, sections } = parseTask(skeleton);
  if (typeof instruction !== 'string' || !instruction.trim() || !Array.isArray(paths) || !paths.length) {
    throw new Error('Benchmark task needs an instruction and planned repository paths');
  }
  // Section markers in dataset text are data, and the card format treats raw markers as delimiters.
  const description = instruction.replaceAll('<!--', '&lt;!--');
  return renderTask({
    ...meta, paths,
    environment: 'Disposable Linux checkout with restricted network and an isolated Archon home',
    permissions: 'Ordinary local repository changes inside the attempt. No external actions or publication.',
  }, {
    ...sections,
    description,
    scope: `Implement the change in the supplied repository. The exact benchmark instruction is at ${instructionPath}.`,
    excluded: 'Changes to the evaluator, solution data, benchmark runner or harness configuration.',
    acceptance: [{ checked: false, text: 'The patch implements the behavior in the benchmark instruction and preserves existing behavior outside that scope.' }],
    dod: [{ checked: false, text: 'Commit the patch and report the closest available checks. Harbor runs the external evaluator after the attempt.' }],
  });
}

export function operatorAuthorization({ hb, id, operator, po, coordinator, implementer }) {
  const task = hb('task', 'show', id, '--json');
  const delegations = {};
  for (const [role, actor] of Object.entries({ po, coordinator })) {
    const binding = task.roles?.[role];
    const receipt = binding?.via?.[actor];
    if (typeof receipt !== 'string' || !/-delegation-[\w-]+\.json$/.test(receipt) ||
        !binding.actors?.includes(actor) || binding.holder !== operator || actor === operator) return null;
    delegations[role] = receipt;
  }
  if (task.roles?.implementer?.holder !== implementer || task.roles?.owner?.holder !== operator) return null;
  return delegations;
}

// hb and git invoke the real commands within the disposable attempt.
export function taskToPatch({ hb, git, id, operator, coordinator, po, implementer, channel, releaseId, expectedBaseline,
  onRun = () => {}, onReceipt = () => {} }) {
  const gate = (stage, operation) => {
    try { return operation(); }
    catch (cause) { throw Object.assign(new Error(`Benchmark task failed at ${stage}`, { cause }), { stage }); }
  };
  const run = (workflow, actor) => {
    const { run } = hb('run', workflow, '--task', id, '--as', actor);
    if (typeof run !== 'string' || !run) throw new Error('No workflow run ID');
    const result = hb('run', '--wait', run, '--as', actor, '--json');
    onRun(workflow, run, result);
    if (result.verdict !== 'passed' || result.recorded?.refused) throw new Error('Workflow did not pass');
    return { run, recorded: result.recorded };
  };
  gate('actor delegation', () => {
    if (!operatorAuthorization({ hb, id, operator, po, coordinator, implementer })) {
      throw new Error('No effective operator delegations and implementer assignment');
    }
  });
  gate('groom', () => run('hornbook-groom', coordinator));
  gate('READY', () => hb('task', 'ready', id, '--channel', channel, '--as', po, '--json'));
  const { branch, baseline } = gate('claim', () => {
    hb('task', 'claim', id, '--as', implementer, '--json');
    const claim = hb('task', 'status', id, '--json').claim;
    if (claim?.branch !== `hb/task/${id}` || !sha.test(claim.baseline ?? '') ||
        claim.baseline !== expectedBaseline || claim.actor?.id !== implementer) {
      throw new Error('No valid claim baseline or task branch');
    }
    return claim;
  });
  const { run: build, recorded } = gate('build', () => {
    const result = run('hornbook-task', implementer);
    const delivery = result.recorded?.delivery;
    if (result.recorded?.task !== id || !['pushed', 'unchanged'].includes(delivery?.outcome) || !sha.test(delivery.to)) {
      throw new Error('Build delivery was not confirmed');
    }
    return result;
  });
  return gate('patch extraction', () => {
    const { history, ledger } = hb('task', 'history', id, '--json');
    const status = hb('task', 'status', id, '--json');
    if (!sha.test(ledger ?? '') || status.ledger !== ledger || !Array.isArray(status.ignored) ||
        status.claim?.baseline !== baseline || status.claim?.branch !== branch) throw new Error('Claim or ledger changed');
    const candidates = history.filter(row => row.type === 'run' && !status.ignored.some(item => item.receipt === row.receipt))
      .map(({ receipt }) => ({ receipt, data: JSON.parse(git('show', `${ledger}:${receipt}`)) }))
      .filter(({ data }) => data.run === build && data.task === id && data.type === 'run' && data.node === 'run');
    const [counted] = candidates;
    const { data } = counted ?? {};
    const head = recorded.delivery.to;
    if (candidates.length !== 1 || data.verdict !== 'passed' || data.release !== releaseId || data.head !== head ||
        data.claimant !== implementer || data.checkout_baseline !== baseline ||
        data.delivery?.to !== head || !['pushed', 'unchanged'].includes(data.delivery.outcome)) {
      throw new Error('Counted build receipt does not bind the delivered head');
    }
    git('fetch', '--no-tags', 'origin', `refs/heads/${branch}`);
    if (git('rev-parse', '--verify', 'FETCH_HEAD^{commit}').trim() !== head) throw new Error('Delivered head moved');
    git('merge-base', '--is-ancestor', baseline, head);
    onReceipt({ build, ledger, receipt: counted.receipt, baseline, head });
    return git('diff', '--binary', '--no-ext-diff', '--no-textconv', baseline, head, '--');
  });
}
