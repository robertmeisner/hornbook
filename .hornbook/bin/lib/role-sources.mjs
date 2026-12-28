import { ROLE_FIELDS } from './state.mjs';

// Keep creation history outside the card, version snapshots and authority receipts.
const file = (id) => `role-sources/${id}.json`;

export function roleSourceFile(meta, opts) {
  const roles = Object.fromEntries(ROLE_FIELDS.map((role) => {
    const value = meta[role];
    const source = opts[role] !== undefined ? 'flag' : value ? 'default' : 'unset';
    return [role, { source, value }];
  }));
  return [file(meta.id), JSON.stringify({ id: meta.id, roles }) + '\n'];
}

export function validRoleSource({ source, value } = {}) {
  if (source === 'unset') return value === '';
  return (source === 'flag' || source === 'default') && typeof value === 'string' && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}

export function roleSources(files, id) {
  const text = files.get(file(id));
  if (!text) return;
  let saved;
  try { saved = JSON.parse(text); } catch { return; }
  if (saved?.id !== id) return;
  const roles = {};
  for (const role of ROLE_FIELDS) {
    const { source, value } = saved.roles?.[role] ?? {};
    if (!validRoleSource({ source, value })) return;
    roles[role] = { source, value };
  }
  return roles;
}
