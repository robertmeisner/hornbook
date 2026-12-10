// DH-1551: Windows refuses file paths past 260 characters unless Git allows long paths, and a run's worktrees sit deep on
// disk. Every Git process a run or host check starts gets core.longpaths=true as a process-scoped setting (GIT_CONFIG_COUNT,
// GIT_CONFIG_KEY_n, GIT_CONFIG_VALUE_n), which child processes and the repositories they create inherit; no Git config file
// is written. A process-scoped core.longpaths the environment already carries is kept, whatever its value.

const windows = (platform) => /^win32(-|$)/.test(platform); // `win32`, or the tools' `<os>-<arch>` key such as `win32-x64`

// The inherited process-scoped value of `key` (keys compared without regard to case), or undefined.
export function inherited(env, key = 'core.longpaths') {
  const lower = key.toLowerCase();
  // Every GIT_CONFIG_KEY_n is read, not only those below GIT_CONFIG_COUNT, so a stray one is never overwritten either.
  for (const [name, k] of Object.entries(env)) {
    if (/^GIT_CONFIG_KEY_\d+$/.test(name) && String(k).toLowerCase() === lower) return env[`GIT_CONFIG_VALUE_${name.slice(15)}`] ?? '';
  }
  // GIT_CONFIG_PARAMETERS (git -c) holds 'key'='value' or the older 'key=value'; a bare 'key' means true.
  const k = key.replaceAll('.', '\\.');
  const m = new RegExp(`(?:^|\\s)'${k}(?:'='|=)([^']*)'|(?:^|\\s)'${k}'(?=\\s|$)`, 'i').exec(env.GIT_CONFIG_PARAMETERS ?? '');
  return m ? m[1] ?? 'true' : undefined;
}

// The environment with the process-scoped entry key=value appended at the next free index; earlier entries are kept.
export function withConfigEntry(env, key, value) {
  const count = Number(env.GIT_CONFIG_COUNT) || 0;
  return { ...env, GIT_CONFIG_COUNT: String(count + 1), [`GIT_CONFIG_KEY_${count}`]: key, [`GIT_CONFIG_VALUE_${count}`]: value };
}

// The environment with core.longpaths=true appended at the next free index on Windows; unchanged elsewhere or when inherited.
export function withLongPaths(env, platform = process.platform) {
  return !windows(platform) || inherited(env) !== undefined ? env : withConfigEntry(env, 'core.longpaths', 'true');
}

// What hb doctor reports: null off Windows, else where the runs' core.longpaths comes from and its value.
export function longPathsState(env = process.env, platform = process.platform) {
  if (!windows(platform)) return null;
  const value = inherited(env);
  return value === undefined ? { source: 'hb', value: 'true' } : { source: 'environment', value };
}
