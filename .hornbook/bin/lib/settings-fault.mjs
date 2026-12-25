// DH-2928: what to add to "invalid JSON" about a project's settings text that JSON.parse refused with `error`. The parser's
// own message can quote the settings, so only the line it names at its end is taken from it.
export function settingsFault(text, error) {
  if (text.startsWith('\uFEFF')) return ': the file starts with an invisible byte-order mark, which Windows PowerShell adds; save it as UTF-8 without that mark';
  const line = /\(line (\d+) column \d+\)$/.exec(error.message)?.[1];
  return line ? ` (line ${line})` : '';
}
