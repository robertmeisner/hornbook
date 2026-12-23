// DH-2746: which top-level names of a module a change touches, and which test files use one of them, for the changed tier's
// rule about modules that very many tests import (test/run-suite.mjs). V8 checks every statement read here, so a form this
// reader does not know gives null, "unknown", and never a wrong answer.
import path from 'node:path';
import vm from 'node:vm';

const RESERVED = new Set(('arguments await break case catch class const continue debugger default delete do else enum eval export extends false '
  + 'finally for function if implements import in instanceof interface let new null package private protected public return static super '
  + 'switch this throw true try typeof var void while with yield').split(' '));
const COMMENTS = /\/\*[\s\S]*?\*\/|\/\/.*/g;
const IMPORT = /^import\s+([^'"]+?)\s*\bfrom\s*(['"])([^'"\n]+)\2\s*;?\s*(?:\/\/.*)?$/;
const EXPORT_LIST = /^export\s*(?:\{[^}]*\}|\*[^;'"]*)\s*(?:from\s*(['"])[^'"\n]+\1)?\s*;?\s*(?:\/\/.*)?$/;
const wordsOf = (text) => new Set(text.match(/[\p{ID_Continue}$]+/gu));

// The names a complete top-level statement declares, or null when V8 cannot read it as one. A `let` of every word in front
// of it makes V8 name each declaration as a duplicate, so destructuring and lists of variables need no reading here.
function declared(code, words) {
  const body = code.replace(/^export\s+(?!default\b)/, '').replace(/\bimport\.meta\b/g, 'importMeta');
  const free = new Set([...words].filter((w) => /^[\p{ID_Start}$_]/u.test(w) && !RESERVED.has(w)));
  const names = [];
  for (;;) {
    try {
      new vm.Script(`(async function () { 'use strict'; ${free.size ? `let ${[...free].join(', ')};` : ''}\n${body}\n})`);
      return names;
    } catch (e) {
      const name = /^Identifier '(.+)' has already been declared$/.exec(e.message)?.[1];
      if (!free.delete(name)) return null;
      names.push(name);
    }
  }
}

// One statement as units of { names, text, words }: one per imported name, none for a comment, or null when it is not complete.
function unitsOf(source) {
  const code = source.replace(/^(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)+/, '').trimEnd();
  if (!code) return [];
  const [, clause, , from] = IMPORT.exec(code) ?? [];
  if (clause) {
    const [, whole, list = ''] = /^([^{]*)(?:\{([^}]*)\})?$/.exec(clause.replace(COMMENTS, '')) ?? [];
    if (whole === undefined) return null;
    return [...whole.split(','), ...list.split(',').map((x) => x.trim() && `{ ${x.trim()} }`)].filter((x) => x.trim())
      .map((x) => ({ names: [x.match(/[\p{ID_Continue}$]+/gu).at(-1)], text: `import ${x.trim()} from ${from}`, words: new Set() }));
  }
  const words = wordsOf(code);
  const names = EXPORT_LIST.test(code) ? [] : declared(code, words);
  return names && [{ names, text: code, words }];
}

// A module's top-level statements. A line that starts at the margin may begin one; V8 says whether the text before it was
// complete, so such a line inside a template literal or a comment does not split a statement.
function statements(text) {
  const units = [];
  let open = '';
  for (const part of text.replaceAll('\r\n', '\n').split(/\n(?=[^\s})\]])/)) {
    open += (open && '\n') + part;
    const found = unitsOf(open);
    if (!found) continue;
    units.push(...found);
    open = '';
  }
  return open ? null : units;
}

// The names of the module that a change from the text `before` to the text `after` touches: changed, new and removed ones and
// every name whose statement uses one of them, directly or through others. null when names cannot settle it: a form that is
// not read, a changed statement without a name or one that uses a touched name, or statements that now run in another order.
export function changedNames(before, after) {
  const old = statements(before);
  const now = statements(after);
  if (!old || !now) return null;
  const texts = (units) => {
    const map = new Map();
    for (const { names, text } of units) for (const name of names) map.set(name, `${map.get(name) ?? ''}\n${text}`);
    return map;
  };
  const [was, is] = [texts(old), texts(now)];
  const nameless = (units) => units.filter((u) => !u.names.length).map((u) => u.text).join('\n');
  // Imports and functions do nothing where they stand; every other statement runs in its place.
  const order = (units, other) => {
    const both = new Set(other.map((u) => u.text));
    return units.filter((u) => both.has(u.text) && !/^(?:import|(?:export\s+)?(?:async\s+)?function)\b/.test(u.text)).map((u) => u.text).join('\n');
  };
  if (nameless(old) !== nameless(now) || order(old, now) !== order(now, old)) return null;
  const touched = new Set([...was.keys(), ...is.keys()].filter((name) => was.get(name) !== is.get(name)));
  for (let size = -1; size !== touched.size;) {
    size = touched.size;
    for (const { names, words } of now) {
      if (![...words].some((w) => touched.has(w))) continue;
      if (!names.length) return null;
      for (const name of names) touched.add(name);
    }
  }
  return touched;
}

// Whether a test file that imports `module` has to run for these touched names: it imports one of them, or it still names the
// module's file once its plain `import { ... }` lines are gone (it imports the module as a whole, or reads, copies or loads it).
export function usesNames(text, file, module, touched) {
  let hit = false;
  const rest = text.replace(/^import\s*\{([^{}]*)\}\s*from\s*(['"])([^'"\n]+)\2/gm, (line, list, quote, from) => {
    if (path.posix.join(path.posix.dirname(file), from) !== module) return line;
    hit ||= list.replace(COMMENTS, '').split(',').some((item) => touched.has(item.trim().split(/\s/)[0]));
    return '';
  });
  return hit || rest.includes(path.posix.basename(module));
}
