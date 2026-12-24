// DH-1690: a task's title and its Description opening are read by people first, so code, file paths and function
// calls there are reported (never refused) when the task is saved. The opening is the text before the first blank line,
// the paragraph the groom's human-summary rule reads.
// The patterns read a long unbroken word once (DH-2781): the path ones start at the last character they need, and in the call
// one the part in parentheses is optional, so a name without it is consumed whole.
const KINDS = [
  ['backticked code', (s) => /`[^`]*`/.test(s)],
  // A path whose last part has an extension (src/export.mjs), or a bare file name with a common code or data extension.
  ['a file path', (s) => /[\w.-]\/[\w.-]*\.[A-Za-z]\w*(?![\w/])/.test(s) || /\w-*\.(?:mjs|js|ts|json|md|yaml|yml|py)\b/.test(s)],
  // An identifier directly followed by () (save()), or one holding a dot, an underscore or an inner capital (parseCommand(text)).
  ['a function call', (s) => [...s.matchAll(/([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(?:\(([^)]*)\))?/g)]
    .some(([, name, args]) => args !== undefined && (!args || /[._]|[a-z][A-Z]/.test(name)))],
];

// One finding per place, naming every kind it holds: [{ where: 'title' | 'Description opening', holds: [kind...] }].
export function plainTextFindings(title, description) {
  const opening = String(description ?? '').split(/\n\s*\n/)[0];
  return [['title', String(title ?? '')], ['Description opening', opening]].flatMap(([where, text]) => {
    const holds = KINDS.filter(([, found]) => found(text)).map(([kind]) => kind);
    return holds.length ? [{ where, holds }] : [];
  });
}
