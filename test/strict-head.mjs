// Reads the head of a task file as a strict YAML reader does: it throws where such a reader refuses the file, so a test
// sees what Backlog.md 2 sees without starting it. It knows only the forms hb writes; every other form is an error.
const QUOTED = /^(?:'(?:[^']|'')*'|"(?:[^"\\]|\\.)*")$/;

function value(text, line) {
  if (QUOTED.test(text)) return text[0] === '"' ? JSON.parse(text) : text.slice(1, -1).replaceAll("''", "'");
  if (!text || /^[-?:,[\]{}#&*!|>'"%@`]/.test(text) || /:(?:\s|$)|\s#/.test(text)) throw new Error(`a strict reader refuses: ${line}`);
  return text;
}

export function strictHead(raw) {
  const head = raw.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  if (head === undefined) throw new Error('no head');
  const data = {};
  let list = null;
  for (const line of head.split('\n')) {
    if (line.startsWith('#')) continue;
    const item = line.match(/^  - (.*)$/);
    if (item && list) { data[list].push(value(item[1], line)); continue; }
    const [, key, text] = line.match(/^([A-Za-z_][\w-]*):(?: (.*))?$/) ?? [];
    if (!key) throw new Error(`a strict reader refuses: ${line}`);
    if (Object.hasOwn(data, key)) throw new Error(`a strict reader refuses the second ${key}: ${line}`);
    list = text === undefined ? key : null;
    data[key] = list || text === '[]' ? [] : value(text, line);
  }
  return data;
}
