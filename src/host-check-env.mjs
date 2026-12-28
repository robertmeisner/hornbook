// Names are public evidence. Report invalid input by position so even a pasted value stays out of errors.
const protectedName = /^(?:HB_|GIT_CONFIG_|(?:GIT_LFS_SKIP_SMUDGE|PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|SYSTEMDRIVE|HOMEDRIVE|HOMEPATH|USERPROFILE|HOME|TEMP|TMP|TMPDIR|BUN_BE_BUN|NODE_OPTIONS|NODE_V8_COVERAGE)$)/i;

export function validateHostCheckOmitEnv({ hostCheckOmitEnv: map, checks, checkTiers: tiers }, fail) {
  if (map === undefined) return;
  if (!map || typeof map !== 'object' || Array.isArray(map)) fail('hostCheckOmitEnv must be a map of check names to variable names');
  const commands = tiers ? [tiers.quick, tiers.afterFix, tiers.full, tiers.reportOnly?.checks] : [checks === 'none' ? null : checks];
  for (const [i, [name, keys]] of Object.entries(map).entries()) {
    const at = `hostCheckOmitEnv[${i}]`;
    if (!commands.some(c => c && Object.hasOwn(c, name))) fail(`${at} names an unknown check`);
    if (!Array.isArray(keys) || !keys.length) fail(`${at} must be a nonempty array of variable names`);
    for (const [j, key] of keys.entries()) {
      if (typeof key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) fail(`${at}[${j}] must be a portable variable name`);
      if (protectedName.test(key)) fail(`${at}[${j}] names a protected variable`);
    }
  }
}

export function hostCheckOmissions(map, name, platform = process.platform) {
  if (!map || !Object.hasOwn(map, name)) return;
  return new Set(platform === 'win32' ? map[name].map(key => key.toUpperCase()) : map[name]);
}

export function hostCheckEnv(env, map, name, platform = process.platform) {
  const omit = hostCheckOmissions(map, name, platform);
  if (!omit) return env;
  const child = { ...env };
  if (platform === 'win32') {
    for (const key of Object.keys(child)) if (omit.has(key.toUpperCase())) delete child[key];
  } else {
    for (const key of omit) delete child[key];
  }
  return child;
}
