import { parseTask, renderTask } from '../../components/backlog/lib/format.mjs';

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
    scope: 'Implement the change described in the benchmark instruction in the supplied repository.',
    excluded: 'Changes to the evaluator, solution data, benchmark runner or harness configuration.',
    acceptance: [{ checked: false, text: 'The patch implements the behavior in the benchmark instruction and preserves existing behavior outside that scope.' }],
    dod: [{ checked: false, text: 'Commit the patch and report the closest available checks. Harbor runs the external evaluator after the attempt.' }],
  });
}

// hb and git invoke the real commands within the disposable attempt. The operator supplies an effective PO delegation.
export function taskToPatch({ hb, git, id, coordinator, po, implementer, channel }) {
  const gate = (stage, operation) => {
    try { return operation(); }
    catch { throw new Error(`Benchmark task failed at ${stage}`); }
  };
  const run = (workflow, actor) => {
    const { run } = hb('run', workflow, '--task', id, '--as', actor);
    if (typeof run !== 'string' || !run) throw new Error('No workflow run ID');
    const result = hb('run', '--wait', run, '--as', actor);
    if (result.verdict !== 'passed') throw new Error('Workflow did not pass');
  };
  gate('actor delegation', () => {
    const task = hb('task', 'show', id, '--json');
    for (const [role, actor] of Object.entries({ po, coordinator })) {
      const binding = task.roles?.[role];
      if (!binding?.via?.[actor] || !binding.actors?.includes(actor) || binding.holder === actor) {
        throw new Error('No effective delegation for the benchmark actor');
      }
    }
    if (task.roles?.implementer?.holder !== implementer) throw new Error('No assigned benchmark implementer');
  });
  gate('groom', () => run('hornbook-groom', coordinator));
  gate('READY', () => hb('task', 'ready', id, '--channel', channel, '--as', po));
  const { branch, baseline } = gate('claim', () => {
    hb('task', 'claim', id, '--as', implementer);
    const claim = hb('task', 'status', id, '--json').claim;
    if (claim?.branch !== `hb/task/${id}` || !/^[0-9a-f]{40}$/.test(claim.baseline ?? '')) {
      throw new Error('No valid claim baseline or task branch');
    }
    return claim;
  });
  gate('build', () => run('hornbook-task', implementer));
  return gate('patch extraction', () => {
    git('fetch', '--no-tags', 'origin', `refs/heads/${branch}`);
    git('merge-base', '--is-ancestor', baseline, 'FETCH_HEAD');
    return git('diff', '--binary', '--no-ext-diff', '--no-textconv', baseline, 'FETCH_HEAD', '--');
  });
}
