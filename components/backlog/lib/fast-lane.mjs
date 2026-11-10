export function fastLaneSettings(hb = {}) {
  const value = hb.fastLane;
  if (value === undefined) return { enabled: false, reason: 'fast lane is not configured' };
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((key) => !['enabled', 'maxFiles', 'maxLines'].includes(key))
    || typeof value.enabled !== 'boolean') return { enabled: false, reason: 'invalid fast lane settings' };
  const { enabled, maxFiles = 2, maxLines = 200 } = value;
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 2
    || !Number.isInteger(maxLines) || maxLines < 1 || maxLines > 200) return { enabled: false, reason: 'invalid fast lane limits' };
  if (!enabled) return { enabled: false, reason: 'fast lane is disabled' };
  return { enabled, maxFiles, maxLines };
}
