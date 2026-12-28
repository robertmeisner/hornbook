import { canonical, sha256 } from './format.mjs';
import { selectionRecord } from './handover.mjs';
import { effectiveRoles, ended } from './state.mjs';

// The planner's openTasks omits pauses. Here only the derived end stages exclude a task.
export function reviewOpen(model, request) {
  const reviewed = [];
  for (const id of [...model.tasks.keys()].sort()) {
    const state = model.derived(id);
    if (ended(state.stage)) continue;
    const { stage, condition, version, claim } = state;
    reviewed.push({ id, stage, condition, version, claim, roles: state.roles ?? effectiveRoles(model, model.tasks.get(id)) });
  }
  const tasks = reviewed.map((t) => t.id);
  const record = tasks.length ? selectionRecord(tasks) : null;
  const selection = { requested: ['open'], ledger: model.commit, tasks, list: record?.hash };
  const token = record && sha256(canonical({ request, selection, reviewed }));
  return { reviewed, selection, record, token };
}

// Only report the effect of the checked transaction. Its new receipt paths include a fresh timestamp on each attempt.
export function openPreview(model, after, review, authorization) {
  const { reviewed, token } = review;
  const stages = {}, changes = Object.fromEntries(authorization.roles.map((role) => [role, 0]));
  const tasks = reviewed.map(({ id, stage, condition, claim, roles }) => {
    stages[stage] = (stages[stage] ?? 0) + 1;
    const meta = model.tasks.get(id).meta;
    const proposed = after.derived(id).roles ?? effectiveRoles(after, after.tasks.get(id));
    const effects = {};
    for (const role of authorization.roles) {
      const { holder, via, actors } = roles[role], next = proposed[role];
      // via may also cite a delegation or appointment of someone already named in the field.
      const handed = via[holder] && model.receipts.get(id)?.some((r) => r.file === via[holder] && r.type === 'handover');
      const source = handed ? via[holder] : role === 'owner' && !meta.owner && holder ? 'default' : 'field';
      if (holder !== next.holder) changes[role]++;
      effects[role] = { holder, source, proposed: next.holder, lost: actors.filter((actor) => !next.actors.includes(actor)) };
    }
    return { id, stage, paused: condition === 'PAUSED', claimant: claim?.actor.id ?? null, roles: effects };
  });
  return { dryRun: true, ledger: model.commit, count: tasks.length, stages, changes, tasks,
    ...(token && { token, confirm: 'Run the same command with --confirm ' + token + ' in place of --dry-run.' }) };
}

const totals = (counts) => Object.entries(counts).map(([name, n]) => `${name} ${n}`).join(', ');
export function openPreviewText({ count, stages, changes, tasks, confirm }) {
  if (!count) return '0 open tasks. Nothing to hand over.';
  const lines = [`${count} open task${count === 1 ? '' : 's'} (${totals(stages)}). Holder changes (${totals(changes)}).`];
  for (const { id, stage, paused, claimant, roles } of tasks) {
    lines.push(`${id} ${stage}${paused ? ' paused' : ''}${claimant ? ' — claim stays with ' + claimant : ''}`);
    for (const [role, { holder, source, proposed, lost }] of Object.entries(roles)) {
      const losses = lost.length ? ` — ${lost.join(', ')} ${lost.length === 1 ? 'loses' : 'lose'} ${role}` : '';
      lines.push(`  ${role} ${holder || 'unset'} (${source}) -> ${proposed}${losses}`);
    }
  }
  return [...lines, confirm].join('\n');
}
