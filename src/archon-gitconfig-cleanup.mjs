// What hb doctor tells a person about the stale Archon worktree entries in one of their own Git files: the projects the
// entries belong to, and one command for their shell that backs the file up and removes exactly those values. hb only
// prints the command; it never runs it and never writes the person's files.
const PROJECT = /\/workspaces\/([^/]+)\/([^/]+)\/worktrees\//i;

// `<owner>/<repo>: <count>` for each project, as written in the entries, sorted by project name. A repeated value counts each time.
export function staleProjects(values) {
  const counts = new Map();
  for (const v of values) {
    // Only stale Archon worktree entries reach here, so each one matches.
    const name = PROJECT.exec(v.replaceAll('\\', '/')).slice(1).join('/');
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, n]) => `${name}: ${n}`).join(', ');
}

// Single quotes in both shells keep spaces, `$`, backticks and backslashes literal; only the quote itself is escaped.
const sh = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
const ps = (s) => `'${s.replaceAll("'", "''")}'`;

// The backup is `<file>.hb-backup-<date and time>`, stamped by the shell so the printed text is the same on every doctor run.
// Each distinct value is removed once (`--unset-all` also takes its repeats), and one removal's failure does not skip the rest.
// shortcut: a value holding a line break is not an Archon worktree path and would split the line; build a script if one appears.
export function cleanupCommand(file, values, platform = process.platform) {
  const distinct = [...new Set(values)];
  if (platform === 'win32') {
    const f = ps(file);
    const removals = distinct.map((v) => `git config --file ${f} --fixed-value --unset-all safe.directory ${ps(v)}`);
    return `Copy-Item -LiteralPath ${f} -Destination (${f} + '.hb-backup-' + (Get-Date -Format yyyyMMddHHmmss)); if ($?) { ${removals.join('; ')} }`;
  }
  const f = sh(file);
  const removals = distinct.map((v) => `git config --file ${f} --fixed-value --unset-all safe.directory ${sh(v)}`);
  return `cp -p ${f} ${f}.hb-backup-"$(date +%Y%m%d%H%M%S)" && { ${removals.join('; ')}; }`;
}
