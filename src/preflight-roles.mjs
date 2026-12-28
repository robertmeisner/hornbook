import { validRoleSource } from '../components/backlog/lib/role-sources.mjs';

const labels = { coordinator: 'coordinator', po: 'product owner (PO)', owner: 'acceptance owner', implementer: 'implementer' };
const singleLine = (s) => typeof s === 'string' && !/[\x00-\x1f\x7f]/.test(s);

function origin(role, entry) {
  if (!entry || !validRoleSource(entry)) return 'origin unknown';
  if (entry.source === 'unset') return 'unset at creation';
  const from = entry.source === 'flag' ? `--${role}` : 'project default';
  return `created with ${from} ${entry.value}`;
}

// Only task show decides who can act. In a pool, other actors can be eligible without a delegation.
export function preflightRoles(shown) {
  const lines = Object.entries(labels).map(([role, label]) => {
    const { holder, actors, via } = shown?.roles?.[role] ?? {};
    if (!singleLine(holder)) return `${label}: unavailable`;
    const details = [];
    const proof = via?.[holder];
    if (typeof proof === 'string' && proof.split('/').at(-1).includes('-handover-')) details.push('by handover');
    if (Array.isArray(actors) && actors.every(singleLine)) {
      const named = holder.split(',').map((id) => id.trim());
      const others = actors.filter((id) => !named.includes(id));
      if (others.length) details.push(`${others.every((id) => via?.[id]) ? 'delegates' : 'also authorized'}: ${others.join(', ')}`);
    } else details.push('authorized actors unavailable');
    details.push(origin(role, shown.roleSources?.[role]));
    return `${label}: ${holder || 'unassigned'} (${details.join(', ')})`;
  });
  lines.push('Role hosts and step providers are independent. With authorization, use hb task new --owner <actor> for one new task or hb task role-default owner=<actor> for future tasks.');
  return lines;
}
