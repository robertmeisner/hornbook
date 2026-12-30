import { shellArg } from './format.mjs';

// The id as this project writes it, when only the case of its letters differs from what was typed; else null (DH-3065).
// The project's own prefix decides, and it can be in small letters. `config` reads the ledger's config.yml; it is asked
// only for an id that holds a small letter, so an ordinary call starts no process for it.
export function rightId(id, config) {
  const typed = /^([A-Za-z][A-Za-z0-9]*)(-\d+(?:\.\d+)*)$/.exec(id ?? '');
  if (!typed || !/[a-z]/.test(typed[1])) return null;
  const prefix = /^task_prefix:\s*["']?([A-Za-z][A-Za-z0-9]*)/m.exec(config() ?? '')?.[1];
  return prefix && typed[1] !== prefix && typed[1].toLowerCase() === prefix.toLowerCase() ? prefix + typed[2] : null;
}

// How an answer names the ids it corrects.
export function writesIds(ids) {
  const all = [...new Set(ids)];
  return `this project writes the task id${all.length > 1 ? 's' : ''} ${all.join(' and ')}`;
}

// The typed words as a command to paste. `at` holds the new text for a place among them, or null to leave that word out; an
// option typed as --name=value keeps its name. Every other word stays, also one with the same text (DH-3085).
export const retype = (typed, at) => typed.flatMap((word, i) => (at[i] === undefined ? [shellArg(word)]
  : at[i] === null ? [] : [(/^--[^=]+=/.exec(word)?.[0] ?? '') + at[i]])).join(' ');

// The name meant by a mistyped word, shared by hb and the task script (DH-820, DH-3065): the one within two edits, where
// two swapped letters or the beginning of a name count as one, or null.
export function nearest(word, names) {
  const dist = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return b.startsWith(a) ? Math.min(1, d[a.length][b.length]) : d[a.length][b.length];
  };
  const [best] = names.map((n) => [n, dist(word, n)]).sort((x, y) => x[1] - y[1] || x[0].length - y[0].length);
  return best && best[1] <= 2 && best[1] < word.length ? best[0] : null;
}

// The command that adds a line to a task, to paste, for a word people type for it; null for any other word (DH-3094).
// `words` are the typed words after it: the task's id stands first, or last behind one quoted text.
export function noteCommand(word, words, { task, as, project }) {
  if (!['note', 'comment', 'log', 'remark'].includes(word)) return null;
  const isId = (w) => /^[a-z][a-z0-9]*-\d+(\.\d+)*$/i.test(w);
  const [id, ...rest] = task ? [task, ...words] : isId(words[0]) ? words
    : words.length === 2 && isId(words[1]) ? words.toReversed() : [null, ...words];
  const text = rest.join(' ').trim();
  const options = `--task ${id ? shellArg(id) : '<id>'} --as ${as ? shellArg(as) : '<host>:<name>'}${project ? ` --project ${shellArg(project)}` : ''}`;
  // A text that begins with dashes is read as an option unless it follows a separate --.
  return `hb task lesson ${text.startsWith('--') ? `${options} -- ${shellArg(text)}` : `${text ? shellArg(text) : '"<text>"'} ${options}`}`;
}
