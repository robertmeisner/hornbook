// The rules of integration.mergeMessageSuffix for a value from any source: absent, null or empty means none.
export function checkMergeSuffix(value) {
  if (value === undefined || value === null || value === '') return { ok: true, suffix: '' };
  const bad = (reason) => ({ ok: false, reason });
  if (typeof value !== 'string') return bad('integration.mergeMessageSuffix is not a string');
  if (/[\u0000-\u001f\u007f]/.test(value)) return bad('integration.mergeMessageSuffix contains a control character');
  if (value.length > 200) return bad('integration.mergeMessageSuffix is longer than 200 characters');
  try { encodeURIComponent(value); } catch { return bad('integration.mergeMessageSuffix cannot be percent-encoded'); }
  return { ok: true, suffix: value };
}
