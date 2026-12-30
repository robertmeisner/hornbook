// A folder as hb must print it in a command a person copies, written apart from printedArg in src/project.mjs so that a test
// does not compare that function with itself: double quotes on Windows, quotes a POSIX shell reads elsewhere.
export const projectArg = (dir) => (process.platform === 'win32'
  ? /^[\w./-]+$/.test(dir) ? dir : `"${dir}"`
  : /^[\w@%+=:,./-]+$/.test(dir) ? dir : "'" + dir.replaceAll("'", "'\\''") + "'");
