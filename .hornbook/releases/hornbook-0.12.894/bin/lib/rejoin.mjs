import { decisionOf } from './acceptance.mjs';
import { stamp } from './format.mjs';
import { git } from './ledger.mjs';
import { countedReceipts, decider, deriveTask, snapshotFile } from './state.mjs';

const delivery = new Set(['claim', 'heartbeat', 'run', 'review', 'recheck', 'adjudication', 'verify', 'owner-decision', 'release', 'fast-lane-diff']);
const requireThat = (ok, reason) => { if (!ok) throw new Error(reason); };

function passingChecks(checks) {
  return Array.isArray(checks) && checks.length && checks.every(c =>
    typeof c?.name === 'string' && c.name.trim() && !c.timedOut
    && (c.result === undefined || c.result === 'pass')
    && (c.exitCode === 0 || (c.exitCode === undefined && c.result === 'pass')));
}

// Compare exact before/after blob IDs, modes and paths, including binary and whitespace changes.
function accepted(model, id, branch) {
  const decision = decisionOf(model, id);
  const verify = decision && countedReceipts(model, id).valid.find(r => r.file === decision.verify);
  requireThat(verify?.type === 'verify' && verify.integration === branch
    && passingChecks(verify.checks),
    'invalid or incomplete counted verification and acceptance');
  const { base, head } = verify.range;
  requireThat([base, head, verify.integrated, verify.reviewedHead].every(sha => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)),
    'incomplete verification range');
  const delta = git(model.root, ['diff', '--raw', '--no-abbrev', '--no-renames', '-z', base, head, '--'], { bytes: true }).out;
  requireThat(delta.length, 'unprovable empty accepted change');
  return { decision, verify, delta };
}

export function compare(base, source, shared, files, report, authorized) {
  const changes = new Map(), expected = new Map();
  const { branch, blocked, omitted, retained, transfer } = report;
  const incoming = new Map();
  // Read from the evidence: an older release may have set the card of a finished task back in the common history (DH-3153).
  const finishedIn = (model, memo = new Map()) => id => model.tasks.has(id) && deriveTask(model, id, { repo: model.root, memo, historical: true }).stage === 'DONE';
  const finished = finishedIn(base), finishedInCopy = finishedIn(source);
  // A parent has no acceptance of its own. Its children prove it, and each of them is judged below (DH-3164).
  const finishedParent = id => source.children.has(id) && shared.children.has(id) && finishedInCopy(id);
  for (const [file, text] of source.files) {
    if (base.files.get(file) === text) continue;
    if (file.startsWith('receipts/') && !file.startsWith('receipts/_global/')) {
      const id = file.split('/')[1];
      if (!incoming.has(id)) incoming.set(id, []);
      incoming.get(id).push(file);
    } else if (!file.startsWith('tasks/') && !file.startsWith('versions/')) omitted.push(`${file}: shared copy kept`);
  }
  for (const [id, task] of source.tasks) {
    const old = base.tasks.get(id);
    if (!incoming.has(id) && old?.raw !== task.raw && task.meta.status === 'DONE' && !finished(id)) {
      if (finishedParent(id)) omitted.push(`${id}: finished parent, its stage follows its children`);
      else blocked.push(`${id}: completed card without acceptance evidence`);
    }
    if (task.sections.notes && task.sections.notes !== old?.sections.notes) omitted.push(`${id}: isolated notes`);
    if (!incoming.has(id) && old?.version !== task.version) omitted.push(`${id}: isolated task text`);
  }
  for (const [id, paths] of incoming) {
    const t = shared.tasks.get(id), s = source.tasks.get(id);
    try {
      requireThat(s, 'missing source task');
      for (const file of paths) requireThat(!files.has(file) || files.get(file) === source.files.get(file), 'conflicting receipt contents');
      const receipts = source.receipts.get(id) ?? [];
      const added = receipts.filter(r => paths.includes(r.file));
      requireThat(added.length === paths.length, 'invalid receipt or task identity');
      const old = base.tasks.get(id);
      if (old?.version === s.version && s.meta.status === 'DONE' && (finished(id) || finishedParent(id))
        && added.every(r => ['handover', 'delegation', 'appointment'].includes(r.type))) {
        omitted.push(`${id}: isolated role grants`);
        continue;
      }
      const prior = t && decisionOf(shared, id);
      const rejection = countedReceipts(source, id).rejection;
      requireThat(!(prior && rejection && paths.includes(rejection.receipt)), 'isolated rejection conflicts with shared acceptance');
      if (!added.some(r => r.type === 'owner-decision' && r.outcome === 'accept') && s.meta.status !== 'DONE') {
        omitted.push(`${id}: ${source.derived(id).claim ? 'live claim' : 'unfinished work'}`);
        continue;
      }
      requireThat(t && base.tasks.has(id), 'no common task');
      requireThat(authorized(t, 'coordinator', report.actor), 'shared coordinator required');
      requireThat(t.version === s.version && t.version === base.tasks.get(id).version, 'conflicting task versions');
      requireThat(!shared.children.has(id) && !source.children.has(id), 'parent acceptance is outside rejoin');
      const [version, snapshot] = snapshotFile(s);
      requireThat(source.files.get(version) === snapshot && (!files.has(version) || files.get(version) === snapshot), 'missing or conflicting version snapshot');
      const result = accepted(source, id, branch);
      if (prior) {
        requireThat(accepted(shared, id, branch).delta.equals(result.delta), 'conflicting accepted changes');
        retained.push(id);
        continue;
      }
      requireThat(shared.derived(id).stage === 'READY', 'shared task is no longer READY');
      requireThat(shared.ask.isAncestor(result.verify.integrated, report.integration), 'missing integrated code on shared branch');
      const taskHead = shared.refs.get(shared.route.ref(`hb/task/${id}`));
      requireThat([taskHead, report.integration].some(head => head && shared.ask.isAncestor(result.verify.reviewedHead, head)),
        'reviewed code is missing from shared history');
      requireThat(!(shared.receipts.get(id) ?? []).some(r => !base.files.has(r.file) && !source.files.has(r.file)),
        'conflicting shared receipts');
      const valid = new Set(countedReceipts(source, id).valid.map(r => r.file));
      const pending = new Map();
      for (const r of added) {
        if (r.type === 'verify') requireThat(passingChecks(r.checks), 'invalid verification checks');
        if (r.type === 'owner-decision') {
          // A receipt can pin the isolated default owner. Only shared grants authorize a return.
          requireThat(authorized(t, 'owner', decider(r).id), 'decision requires shared owner authority');
        }
        requireThat(delivery.has(r.type) && valid.has(r.file), `unsupported or invalid ${r.type} evidence`);
        requireThat(r.file === `receipts/${id}/${stamp(r.at)}-${r.storedType ?? r.type}-${r.hash.slice(0, 8)}.json`, 'invalid receipt name or content');
        if (!files.has(r.file)) pending.set(r.file, source.files.get(r.file));
      }
      if (!files.has(version)) pending.set(version, snapshot);
      for (const [file, text] of pending) changes.set(file, text);
      expected.set(id, result.decision.file);
      transfer.push(id);
    } catch (e) { blocked.push(`${id}: ${e.message}`); }
  }
  const check = after => {
    requireThat(!after.errors.length, 'invalid combined ledger');
    for (const [id, file] of expected) {
      const valid = new Set(countedReceipts(after, id).valid.map(r => r.file));
      requireThat(decisionOf(after, id)?.file === file && incoming.get(id).every(p => valid.has(p)),
        `${id}: evidence does not count under shared authority or shared branch history`);
    }
  };
  return { changes, check };
}
