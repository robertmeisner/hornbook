// DH-152: a process that dev-harness starts must not open a console window on Windows. Three checks: a scan of every code
// file for child_process starts that lack `windowsHide: true`, a check that run() keeps the option when a caller passes
// false, and on Windows a probe that starts a console child through run() and looks for a window it leaves behind.
import assert from 'node:assert/strict';
import cp, { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run } from '../src/util.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { TEST_TMP } from './temp-root.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']);
const MODULES = new Set(['child_process', 'node:child_process']);

// ---- Lexer: enough JavaScript to find calls, not to run code. Comments are skipped. Strings, templates and regular
// expressions are single tokens, so their text never counts as code; the substitutions of a template are lexed as code.
const KEYWORDS_BEFORE_REGEX = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const ID_START = /[\p{ID_Start}$_]/u;
const ID_PART = /[\p{ID_Continue}$\u200c\u200d]/u;
const ESC = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };

function cook(raw) {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g, (m, e) => {
    if (e[0] === 'u' && e[1] === '{') return String.fromCodePoint(parseInt(e.slice(2, -1), 16));
    if (e[0] === 'u' && e.length === 5) return String.fromCharCode(parseInt(e.slice(1), 16));
    if (e[0] === 'x' && e.length === 3) return String.fromCharCode(parseInt(e.slice(1), 16));
    if (e === '\n' || e === '\r' || e === '\r\n') return '';
    return ESC[e] ?? e;
  });
}

// A token is { type: 'id' | 'punct' | 'num' | 'str' | 'tmpl' | 'regex', text | value, line, subs }.
// Parentheses and braces: what each one opens decides whether a / after its closing token is a regular expression.
const CONTROL = new Set(['if', 'while', 'for', 'with', 'catch']);
// Whether the keyword at out[at] starts a declaration (a statement, or follows export, default or async there).
const declarationAt = (out, at) => {
  let p = at - 1;
  if (isId(out[p], 'async')) p--;
  const prev = out[p];
  return !prev || (prev.type === 'punct' && [';', '{', '}'].includes(prev.text)) || isId(prev, 'export') || isId(prev, 'default');
};
// For a ( after out: a control condition, a function's parameter list (with whether the function is a declaration), or other.
const parenInfo = (out) => {
  const prev = out.at(-1);
  if (isId(prev) && CONTROL.has(prev.text)) return { kind: 'ctrl' };
  const fnAt = isId(prev, 'function') ? out.length - 1 : isId(prev) && isId(out.at(-2), 'function') ? out.length - 2 : -1;
  if (fnAt >= 0) return { kind: 'fn', decl: declarationAt(out, fnAt) };
  return { kind: 'other' };
};
// The nearest class keyword in the same header (before any { } or ;) decides a class body.
const classHeader = (out) => {
  for (let m = out.length - 1; m >= 0; m--) {
    const t = out[m];
    if (isId(t, 'class')) return t.decl === true;
    if (t.type === 'punct' && ['{', '}', ';'].includes(t.text)) return null;
  }
  return null;
};
// Whether a { after out opens a statement, class or function body (true) rather than an object literal or a function expression (false).
const opensBlock = (out) => {
  const cls = classHeader(out);
  if (cls !== null) return cls;
  const prev = out.at(-1);
  if (!prev) return true;
  if (prev.type === 'id') return ['else', 'try', 'finally', 'do'].includes(prev.text);
  if (prev.type === 'punct' && prev.text === ')') return prev.blockAfter === true;
  return prev.type === 'punct' && [';', '{', '}', '>'].includes(prev.text);
};

function tokenize(src) {
  let i = 0;
  let line = 1;
  if (src.startsWith('#!')) {
    const e = src.indexOf('\n');
    i = e < 0 ? src.length : e;
  }
  const newlines = (from, to) => src.slice(from, to).split('\n').length - 1;

  const regexAllowed = (out) => {
    const t = out[out.length - 1];
    if (!t) return true;
    if (t.type === 'id') return KEYWORDS_BEFORE_REGEX.has(t.text);
    // A slash after the ) of an if, while, for or with condition starts a regular expression; after any other ) it divides.
    if (t.type === 'punct' && t.text === ')') return t.kwParen === true;
    if (t.type === 'punct' && t.text === '}') return t.block === true; // a regular expression can follow a block, not an object literal
    if (t.type === 'punct') return t.text !== ']';
    return false;
  };

  const template = () => {
    const startLine = line;
    let raw = '';
    const subs = [];
    i++;
    for (;;) {
      if (i >= src.length) throw new Error(`unterminated template literal at line ${startLine}`);
      const ch = src[i];
      if (ch === '`') {
        i++;
        break;
      }
      if (ch === '\\') {
        if (src[i + 1] === '\n') line++;
        raw += src.slice(i, i + 2);
        i += 2;
      } else if (ch === '$' && src[i + 1] === '{') {
        raw += '\u0000';
        i += 2;
        subs.push(block(true));
      } else {
        if (ch === '\n') line++;
        raw += ch;
        i++;
      }
    }
    return { type: 'tmpl', value: cook(raw), subs, line: startLine };
  };

  const block = (inSub) => {
    const out = [];
    const parens = []; // for each open ( in this block: whether it opens an if, while, for or with condition
    const braces = []; // for each open { in this block: whether it opens a statement block rather than an object literal
    while (i < src.length) {
      const c = src[i];
      const d = src[i + 1];
      if (c === '\n') {
        line++;
        i++;
      } else if (/\s/.test(c)) {
        i++;
      } else if (c === '/' && d === '/') {
        while (i < src.length && src[i] !== '\n') i++;
      } else if (c === '/' && d === '*') {
        const e = src.indexOf('*/', i + 2);
        const end = e < 0 ? src.length : e + 2;
        line += newlines(i, end);
        i = end;
      } else if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
        out.push({ type: 'str', value: cook(src.slice(i + 1, j)), line });
        line += newlines(i, j + 1);
        i = j + 1;
      } else if (c === '`') {
        out.push(template());
      } else if (c === '/' && regexAllowed(out)) {
        let j = i + 1;
        let inClass = false;
        while (j < src.length && src[j] !== '\n' && (src[j] !== '/' || inClass)) {
          if (src[j] === '\\') j++;
          else if (src[j] === '[') inClass = true;
          else if (src[j] === ']') inClass = false;
          j++;
        }
        j++;
        while (j < src.length && ID_PART.test(src[j])) j++;
        out.push({ type: 'regex', line });
        i = j;
      } else if (ID_START.test(c)) {
        let j = i + 1;
        while (j < src.length && ID_PART.test(src[j])) j++;
        const id = { type: 'id', text: src.slice(i, j), line };
        if (id.text === 'class') id.decl = declarationAt(out, out.length);
        out.push(id);
        i = j;
      } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(d))) {
        let j = i + 1;
        while (j < src.length && /[0-9A-Za-z_.]/.test(src[j])) j++;
        out.push({ type: 'num', line });
        i = j;
      } else {
        if (c === '{') braces.push(opensBlock(out));
        if (c === '}' && inSub && braces.length === 0) {
          i++;
          return out;
        }
        const text = src.startsWith('...', i) ? '...' : c === '?' && d === '.' && !/[0-9]/.test(src[i + 2] ?? '') ? '?.' : c;
        const tok = { type: 'punct', text, line };
        if (text === '(') parens.push(parenInfo(out));
        if (text === ')') {
          const info = parens.pop() ?? { kind: 'other' };
          tok.kwParen = info.kind === 'ctrl';
          tok.blockAfter = info.kind !== 'fn' || info.decl === true;
        }
        if (text === '}') tok.block = braces.pop() === true;
        out.push(tok);
        i += text.length;
      }
    }
    if (inSub) throw new Error('unterminated template substitution');
    return out;
  };

  return block(false);
}

const flatten = (tokens) => tokens.flatMap((t) => (t.type === 'tmpl' ? [t, ...t.subs.flatMap(flatten)] : [t]));
const isP = (t, s) => t?.type === 'punct' && t.text === s;
const isId = (t, s) => t?.type === 'id' && (s === undefined || t.text === s);
const OPEN = ['(', '[', '{'];
const CLOSE = [')', ']', '}'];

// Index of the bracket that closes the one at `open`, or -1.
function closeOf(toks, open) {
  let depth = 0;
  for (let k = open; k < toks.length; k++) {
    const t = toks[k];
    if (t.type !== 'punct') continue;
    if (OPEN.includes(t.text)) depth++;
    else if (CLOSE.includes(t.text) && --depth === 0) return k;
  }
  return -1;
}

// Top-level comma-separated items of toks[s..e) as [start, end) index pairs.
function splitTop(toks, s, e) {
  const parts = [];
  let start = s;
  let depth = 0;
  for (let k = s; k < e; k++) {
    const t = toks[k];
    if (t.type !== 'punct') continue;
    if (OPEN.includes(t.text)) depth++;
    else if (CLOSE.includes(t.text)) depth--;
    else if (t.text === ',' && depth === 0) {
      parts.push([start, k]);
      start = k + 1;
    }
  }
  parts.push([start, e]);
  return parts.filter(([a, b]) => b > a);
}

// The rule (AC 2): the call's last argument is an object literal whose last windowsHide, spread or computed entry is
// `windowsHide: true` with the literal true. Returns null when the call passes, else the reason.
function optionsVerdict(toks, open) {
  const close = closeOf(toks, open);
  if (close < 0) return 'the call is not closed';
  const last = splitTop(toks, open + 1, close).at(-1);
  if (!last) return 'no options object';
  const [s, e] = last;
  if (!isP(toks[s], '{') || closeOf(toks, s) !== e - 1) return 'the last argument is not an object literal';
  let verdict = 'windowsHide: true is missing';
  for (const [a, b] of splitTop(toks, s + 1, e - 1)) {
    // A get, set, async or generator modifier does not change the key: `get windowsHide() {}` is an entry named windowsHide.
    let m = a;
    while (m + 1 < b && (isId(toks[m], 'get') || isId(toks[m], 'set') || isId(toks[m], 'async') || isP(toks[m], '*')) && !isP(toks[m + 1], ':') && !isP(toks[m + 1], ',') && !isP(toks[m + 1], '(')) m++;
    const t = toks[m];
    if (isP(t, '...') || isP(t, '[')) verdict = 'a spread or computed key comes last';
    else if (t.type === 'id' || t.type === 'str') {
      if ((t.type === 'str' ? t.value : t.text) !== 'windowsHide') continue;
      const literalTrue = b === m + 3 && isP(toks[m + 1], ':') && isId(toks[m + 2], 'true');
      verdict = literalTrue ? null : 'windowsHide is not the literal true';
    }
  }
  return verdict;
}

// The ranges in which a parameter shadows a name of the same spelling: the body of a function, method or arrow, or the
// expression of an arrow. shortcut: a const, let or var declared in a body does not shadow; the scan checks it as the import.
const NOT_A_METHOD = new Set(['if', 'while', 'for', 'switch', 'catch', 'with', 'function', 'return', 'typeof', 'await', 'yield', 'new', 'void', 'delete', 'in', 'of']);
function shadowRanges(toks) {
  const ranges = [];
  const namesIn = (open, close) => {
    const names = new Set();
    let depth = 0;
    let inDefault = -1; // the depth at which a default value started, or -1
    for (let m = open + 1; m < close; m++) {
      const t = toks[m];
      if (t.type === 'punct') {
        if (t.text === '(' || t.text === '[' || t.text === '{') depth++;
        else if (t.text === ')' || t.text === ']' || t.text === '}') {
          depth--;
          if (inDefault > depth) inDefault = -1;
        } else if (t.text === ',' && depth === inDefault) inDefault = -1;
        else if (t.text === '=' && inDefault === -1) inDefault = depth;
      } else if (isId(t) && inDefault === -1 && !isP(toks[m - 1], '.') && !isP(toks[m + 1], ':')) names.add(t.text);
    }
    return names;
  };
  // The parameter names in order when the list is plain identifiers (no defaults or patterns); otherwise null.
  const paramList = (open, close) => {
    const parts = splitTop(toks, open + 1, close);
    return parts.every(([a, b]) => b - a === 1 && isId(toks[a])) ? parts.map(([a]) => toks[a].text) : null;
  };
  const arrowBody = (from) => {
    if (isP(toks[from], '{')) return { from, to: closeOf(toks, from) };
    let depth = 0;
    let m = from;
    for (; m < toks.length; m++) {
      const t = toks[m];
      if (t.type !== 'punct') continue;
      if (t.text === '(' || t.text === '[' || t.text === '{') depth++;
      else if (t.text === ')' || t.text === ']' || t.text === '}') {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && (t.text === ',' || t.text === ';')) break;
    }
    return { from, to: m - 1 };
  };
  // The range starts at the parameter list, so the parameter names themselves are not uses of the import.
  const add = (names, from, to, params = null) => {
    if (names.size && to >= from) ranges.push({ from, to, names, params });
  };
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (isId(t, 'function')) {
      const open = isId(toks[k + 1]) ? k + 2 : k + 1;
      const close = isP(toks[open], '(') ? closeOf(toks, open) : -1;
      if (close >= 0 && isP(toks[close + 1], '{')) add(namesIn(open, close), open, closeOf(toks, close + 1), paramList(open, close));
    } else if (isP(t, '(')) {
      const close = closeOf(toks, k);
      if (close < 0) continue;
      if (isP(toks[close + 1], '=') && isP(toks[close + 2], '>')) add(namesIn(k, close), k, arrowBody(close + 3).to, paramList(k, close));
      else if (isP(toks[close + 1], '{') && isId(toks[k - 1]) && !NOT_A_METHOD.has(toks[k - 1].text) && !isP(toks[k - 2], '.')) {
        add(namesIn(k, close), k, closeOf(toks, close + 1), paramList(k, close)); // a method
      }
    } else if (isId(t) && isP(toks[k + 1], '=') && isP(toks[k + 2], '>') && !isP(toks[k - 1], '.')) {
      add(new Set([t.text]), k, arrowBody(k + 3).to, [t.text]);
    }
  }
  return ranges;
}

// Scans a token list. Returns one finding per child_process start ({ start: true }) and per form the rules cannot
// follow ({ start: false }). A finding with a reason is a violation; a start without one passes.
function scanTokens(toks, file) {
  const found = [];
  const B = new Map(); // a local name bound from child_process -> the imported name
  const N = new Set(); // a local name bound to the child_process module object
  const used = new Set(); // indexes of declaration tokens that are not uses
  const mark = (a, b) => {
    for (let k = a; k <= b; k++) used.add(k);
  };
  const bindPattern = (from, to, bind) => {
    // `{ a, b: c }` between from and to (exclusive)
    for (let m = from; m < to; ) {
      const imported = toks[m];
      let local = imported;
      if (isP(toks[m + 1], ':') || isId(toks[m + 1], 'as')) {
        local = toks[m + 2];
        m += 2;
      }
      bind(imported.text, local.text);
      m++;
      if (isP(toks[m], ',')) m++;
    }
  };

  for (let k = 0; k < toks.length; k++) {
    if (isId(toks[k], 'import') && !isP(toks[k + 1], '(') && !isP(toks[k + 1], '.')) {
      let s = k + 1;
      while (s < toks.length && toks[s].type !== 'str' && !isP(toks[s], ';')) s++;
      if (s < toks.length && toks[s].type === 'str' && MODULES.has(toks[s].value) && isId(toks[s - 1], 'from')) {
        mark(k, s);
        let m = k + 1;
        while (m < s - 1) {
          if (isP(toks[m], '*')) {
            N.add(toks[m + 2].text);
            m += 3;
          } else if (isP(toks[m], '{')) {
            const end = closeOf(toks, m);
            if (end < 0) break;
            bindPattern(m + 1, end, (imp, loc) => B.set(loc, imp));
            m = end + 1;
          } else {
            if (toks[m].type === 'id') N.add(toks[m].text);
            m++;
          }
        }
      }
    }
    if (isId(toks[k], 'require') && isP(toks[k + 1], '(') && toks[k + 2]?.type === 'str' && MODULES.has(toks[k + 2].value) && isP(toks[k - 1], '=')) {
      if (isId(toks[k - 2])) {
        N.add(toks[k - 2].text);
        mark(k - 2, k + 3);
      } else if (isP(toks[k - 2], '}')) {
        let p = k - 2;
        while (p >= 0 && !isP(toks[p], '{')) p--;
        bindPattern(p + 1, k - 2, (imp, loc) => {
          B.set(loc, imp);
          if (imp === 'default') N.add(loc);
        });
        mark(p, k + 3);
      }
    }
  }
  // A start function may be read only where the file replaces that same member of the module, and then only into an alias
  // (checked below). A bare reference to a module object is always a violation.
  const patched = new Set();
  toks.forEach((t, k) => {
    if (isId(t) && N.has(t.text) && isP(toks[k + 1], '.') && isId(toks[k + 2]) && isP(toks[k + 3], '=') && !isP(toks[k + 4], '=')) patched.add(toks[k + 2].text);
  });
  const shadows = shadowRanges(toks);
  const shadowed = (k, name) => shadows.some((r) => r.from <= k && k <= r.to && r.names.has(name));
  // An alias declared as `const a = ns.start;` for a patched member and not called there: the read is allowed here.
  const readsAllowed = new Set(); // indexes of the dot in such declarations
  const aliasDecls = new Set(); // indexes of the alias names
  const aliases = new Map(); // alias name -> [{ ns, member }]
  toks.forEach((t, k) => {
    if (!(isId(t, 'const') || isId(t, 'let') || isId(t, 'var')) || !isId(toks[k + 1]) || !isP(toks[k + 2], '=')) return;
    const [ns, dot, member] = [toks[k + 3], toks[k + 4], toks[k + 5]];
    if (!isId(ns) || !N.has(ns.text) || !isP(dot, '.') || !isId(member) || !START.has(member.text) || !patched.has(member.text) || isP(toks[k + 6], '(')) return;
    readsAllowed.add(k + 4);
    aliasDecls.add(k + 1);
    aliases.set(toks[k + 1].text, [...(aliases.get(toks[k + 1].text) ?? []), { ns: ns.text, member: member.text }]);
  });

  // The function assigned to a patched member, `ns.start = function (...) {...}`: the only place an alias may forward.
  const patchFns = [];
  toks.forEach((t, a) => {
    if (!(isId(t) && N.has(t.text) && isP(toks[a + 1], '.') && isId(toks[a + 2]) && START.has(toks[a + 2].text) && isP(toks[a + 3], '=') && !isP(toks[a + 4], '='))) return;
    const r = shadows.find((x) => x.params && x.from >= a + 4 && x.from - (a + 4) <= 2);
    if (r) patchFns.push({ member: toks[a + 2].text, ...r });
  });

  const checkMember = (i, line) => {
    const t = toks[i];
    let name;
    let after;
    if ((isP(t, '.') || isP(t, '?.')) && isId(toks[i + 1])) {
      name = toks[i + 1].text;
      after = i + 2;
    } else if (isP(t, '[') && toks[i + 1]?.type === 'str' && isP(toks[i + 2], ']')) {
      name = toks[i + 1].value;
      after = i + 3;
    } else {
      found.push({ line, what: 'child_process', reason: 'the module is used other than through a named member', start: false });
      return;
    }
    if (!START.has(name)) return;
    if (isP(toks[after], '(')) found.push(callFinding(after, name, line));
    else if (isP(toks[after], '=') && !isP(toks[after + 1], '=')) return; // a patch of the member
    else if (!readsAllowed.has(i)) found.push({ line, what: name, reason: `${name} is read, not called directly`, start: false });
  };
  const callFinding = (open, name, line) => ({ line, what: name, reason: optionsVerdict(toks, open), start: true });

  for (let k = 0; k < toks.length; k++) {
    if (used.has(k)) continue;
    const t = toks[k];
    const prev = toks[k - 1];
    const next = toks[k + 1];
    const afterDot = isP(prev, '.') || isP(prev, '?.');
    if (isId(t) && (B.has(t.text) || N.has(t.text)) && shadowed(k, t.text)) continue; // a parameter of the same name
    if (t.type === 'str' || t.type === 'tmpl') {
      if (t.value.includes('child_process')) {
        // A script written as text (a fixture that runs in another process) is code too.
        for (const f of scanSource(t.value, file)) found.push({ ...f, line: t.line });
      }
      if (t.type === 'str' && MODULES.has(t.value) && isId(prev, 'from')) {
        found.push({ line: t.line, what: 'child_process', reason: 'a re-export of child_process', start: false });
      }
    } else if (isId(t, 'import') && isP(next, '(')) {
      const arg = toks[k + 2];
      const literal = arg?.type === 'str' && !MODULES.has(arg.value);
      // shortcut: a dynamic import whose name is a template or a call is not followed; none in the repository names child_process that way.
      const computedName = isId(arg) && isP(toks[k + 3], ')');
      if (!literal && (arg?.type === 'str' || computedName)) found.push({ line: t.line, what: 'import()', reason: 'a dynamic import of child_process or of a name the scan cannot follow', start: false });
    } else if (isId(t, 'require') && isP(next, '(') && !afterDot) {
      const arg = toks[k + 2];
      if (arg?.type === 'str' && MODULES.has(arg.value)) checkMember(k + 4, t.line);
      else if (arg?.type !== 'str') found.push({ line: t.line, what: 'require()', reason: 'a require of a name the scan cannot follow', start: false });
    } else if (isId(t) && B.has(t.text) && !afterDot && !isId(prev, 'function')) {
      const name = B.get(t.text);
      if (isP(next, '(')) {
        if (START.has(name)) found.push(callFinding(k + 1, name, t.line));
      } else if (isP(next, ':') && (isP(prev, '{') || isP(prev, ','))) {
        // an object key, not a use
      } else if (START.has(name)) {
        found.push({ line: t.line, what: name, reason: `${name} is read, not called directly`, start: false });
      }
    } else if (isId(t) && N.has(t.text) && !afterDot) {
      if (!((isP(prev, '{') || isP(prev, ',')) && isP(next, ':'))) checkMember(k + 1, t.line);
    }
  }
  // An alias may restore its member or forward the patch's parameters in order. execFile also takes a callback.
  const patchParams = (u, infos) => patchFns.find((p) => infos.some((x) => x.member === p.member) && p.from <= u && u <= p.to)?.params ?? null;
  toks.forEach((t, u) => {
    if (!isId(t) || !aliases.has(t.text) || aliasDecls.has(u) || isP(toks[u - 1], '.') || isP(toks[u - 1], '?.')) return;
    const infos = aliases.get(t.text);
    const restore = isP(toks[u - 1], '=') && !isP(toks[u + 1], '=') && isP(toks[u - 3], '.') && infos.some((x) => x.ns === toks[u - 4]?.text && x.member === toks[u - 2]?.text);
    let forward = false;
    const close = isP(toks[u + 1], '.') && isId(toks[u + 2], 'call') && isP(toks[u + 3], '(') ? closeOf(toks, u + 3) : -1;
    const params = patchParams(u, infos);
    const arity = params?.length;
    if (close >= 0 && (arity === 3 || (arity === 4 && infos.some((x) => x.member === 'execFile')))) {
      const args = splitTop(toks, u + 4, close);
      forward = args.length === arity + 1 && args.every(([a, b]) => b - a === 1 && isId(toks[a])) && isId(toks[args[0][0]], 'this') && args.slice(1).every(([a], j) => toks[a].text === params[j]);
    }
    if (!restore && !forward) found.push({ line: t.line, what: t.text, reason: `${t.text} is an alias of a child_process start, used other than to restore the member or to forward its options`, start: false });
  });
  return found;
}

function scanSource(src, file) {
  return scanTokens(flatten(tokenize(src)), file);
}

// ---- Check 1 (AC 2): every code file, and the planted cases that prove the rule.
function codeFiles() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(mjs|js|cjs)$/.test(e.name)) out.push(path.relative(repoRoot, p).split(path.sep).join('/'));
    }
  };
  for (const d of ['src', 'bin', 'components', 'test']) walk(path.join(repoRoot, d));
  return out.sort();
}

test('every child_process start in src, bin, components and test passes windowsHide: true', (t) => {
  const files = codeFiles();
  const findings = files.flatMap((f) => scanSource(fs.readFileSync(path.join(repoRoot, f), 'utf8'), f).map((x) => ({ ...x, file: f })));
  const starts = findings.filter((x) => x.start);
  t.diagnostic(`${starts.length} child_process starts in ${new Set(starts.map((x) => x.file)).size} of ${files.length} code files`);
  assert.ok(starts.length > 0, 'the scan found no child_process start: the scanner is not reading the files');
  const bad = findings.filter((x) => x.reason).map((x) => `${x.file}:${x.line} ${x.what}: ${x.reason}`);
  assert.deepEqual(bad, [], `${bad.length} process starts do not pass windowsHide: true\n${bad.join('\n')}`);
});

// Planted sources: CHILD_PROCESS stands for the module name, so this file never contains a planted start as code.
const planted = (...lines) => lines.join('\n').replaceAll('CHILD_PROCESS', 'child_process');
const IMPORT_SPAWN = "import { spawnSync } from 'node:CHILD_PROCESS';";
const FAILS = [
  ['no options object', planted(IMPORT_SPAWN, "spawnSync('git', ['status']);")],
  ['options in a variable', planted(IMPORT_SPAWN, 'const options = { windowsHide: true };', "spawnSync('git', [], options);")],
  ['windowsHide only in a comment', planted(IMPORT_SPAWN, "spawnSync('git', [], { cwd: '.' /* windowsHide: true */ });")],
  ['windowsHide only in a string', planted(IMPORT_SPAWN, "spawnSync('git', [], { cwd: 'windowsHide: true' });")],
  ['windowsHide only in a nested object', planted(IMPORT_SPAWN, "spawnSync('git', [], { env: { windowsHide: true } });")],
  ['a later spread', planted(IMPORT_SPAWN, "spawnSync('git', [], { windowsHide: true, ...extra });")],
  ['windowsHide false', planted(IMPORT_SPAWN, "spawnSync('git', [], { windowsHide: false });")],
  ['a computed windowsHide key', planted(IMPORT_SPAWN, "spawnSync('git', [], { ['windowsHide']: true });")],
  ['windowsHide shorthand', planted(IMPORT_SPAWN, 'const windowsHide = true;', "spawnSync('git', [], { windowsHide });")],
  ['windowsHide not literal true', planted(IMPORT_SPAWN, "spawnSync('git', [], { windowsHide: !0 });")],
  ['cp.exec without the option', planted("import cp from 'node:CHILD_PROCESS';", "cp.exec('git status');")],
  ['aliased named import', planted("import { spawnSync as run2 } from 'node:CHILD_PROCESS';", "run2('git', [], { cwd: '.' });")],
  ['computed namespace key', planted("import cp from 'node:CHILD_PROCESS';", "cp['spawn']('git', [], {});")],
  ['computed namespace key from a variable', planted("import cp from 'node:CHILD_PROCESS';", "const name = 'spawn';", "cp[name]('git', [], { windowsHide: true });")],
  ['local alias of an imported function', planted(IMPORT_SPAWN, 'const run2 = spawnSync;', "run2('git', [], { windowsHide: true });")],
  ['local alias of a namespace member', planted("import cp from 'node:CHILD_PROCESS';", 'const f = cp.spawn;', "f('git', [], { windowsHide: true });")],
  ['a start passed as a value', planted("import { spawn } from 'node:CHILD_PROCESS';", '[1].map(spawn);')],
  ['a call through .call', planted("import cp from 'node:CHILD_PROCESS';", "cp.spawn.call(null, 'git', [], { windowsHide: true });")],
  ['destructured require without the option', planted("const { spawn: sp } = require('CHILD_PROCESS');", "sp('git', [], {});")],
  ['a require member call', planted("require('CHILD_PROCESS').spawnSync('git', []);")],
  ['a require of a variable name', planted("const name = 'CHILD_PROCESS';", 'const cp = require(name);', "cp.spawnSync('git', [], { windowsHide: true });")],
  ['a dynamic import of child_process', planted("const cp = await import('node:CHILD_PROCESS');", "cp.spawnSync('git', [], { windowsHide: true });")],
  ['a re-export of child_process', planted("export { spawnSync } from 'node:CHILD_PROCESS';")],
  ['a start inside a template substitution', planted(IMPORT_SPAWN, "const t = `${spawnSync('git', [])}`;")],
  ['a generated script without the option', planted("const code = `const { execFileSync } = require('CHILD_PROCESS');", "execFileSync('git', ['status']);`;")],
  ['a generated script with a substitution', planted("const code = `require('CHILD_PROCESS').spawn(${'git'}, [], { stdio: 'inherit' });`;")],
  ['a getter named windowsHide after the option', planted(IMPORT_SPAWN, "spawnSync('git', [], { windowsHide: true, get windowsHide() { return false; } });")],
  ['a setter named windowsHide after the option', planted(IMPORT_SPAWN, "spawnSync('git', [], { windowsHide: true, set windowsHide(v) {} });")],
  ['a method named windowsHide after the option', planted(IMPORT_SPAWN, "spawnSync('git', [], { windowsHide: true, windowsHide() {} });")],
  ['a read of a member the file does not patch', planted("import cp from 'node:CHILD_PROCESS';", 'cp.spawn = () => {};', 'const start = cp.spawnSync;', "start('git', []);")],
  ['an outer call of a name a parameter shadows', planted("import { exec } from 'node:CHILD_PROCESS';", "function run(exec) { return exec('x'); }", "exec('git', []);")],
  ['an alias of a patched start called directly', planted("import cp from 'node:CHILD_PROCESS';", 'const start = cp.spawnSync;', 'cp.spawnSync = () => {};', "start('git', []);")],
  ['a four-argument execFile patch reorders options', planted("import cp from 'node:CHILD_PROCESS';", 'const original = cp.execFile;', 'cp.execFile = function execFile(f, a, o, cb) { return original.call(this, f, o, a, cb); };')],
  ['a four-argument execFile patch drops its callback', planted("import cp from 'node:CHILD_PROCESS';", 'const original = cp.execFile;', 'cp.execFile = function execFile(f, a, o, cb) { return original.call(this, f, a, o); };')],
  ['an alias forwarding fewer parameters', planted("import cp from 'node:CHILD_PROCESS';", 'const original = cp.spawnSync;', 'cp.spawnSync = function spawnSync(c, a) { return original.call(this, c, a); };')],
  ['a start read into a call argument', planted("import cp from 'node:CHILD_PROCESS';", 'cp.spawnSync = () => {};', '[1].map(cp.spawnSync);')],
  ['a bare reference to the module in a patching file', planted("import cp from 'node:CHILD_PROCESS';", 'cp.spawnSync = () => {};', 'const m = cp;')],
  ['a start in a parameter default', planted(IMPORT_SPAWN, "function f(x = spawnSync('git', [])) {}")],
  ['an alias forwarded from a function that is not the patch', planted("import cp from 'node:CHILD_PROCESS';", 'const original = cp.spawnSync;', 'cp.spawnSync = () => ({});', 'function launch(c, a, o) { return original.call(this, c, a, o); }', "launch('git', [], { windowsHide: true });")],
  ['an alias forwarded with literal options from the patch', planted("import cp from 'node:CHILD_PROCESS';", 'const original = cp.spawnSync;', "cp.spawnSync = function spawnSync(c, a, o) { return original.call(this, c, a, {}); };")],
  ['a start after a function expression divided', planted(IMPORT_SPAWN, "const value = function () {} / spawnSync('git', []).status;")],
];
const PASSES = [
  ['a multi-line call with the option last', planted(IMPORT_SPAWN, "spawnSync(\n  'git',\n  ['status'],\n  {\n    cwd: '.',\n    windowsHide: true,\n  },\n);")],
  ['a spread before the option', planted(IMPORT_SPAWN, "spawnSync('git', [], { ...opts, windowsHide: true });")],
  ['an aliased import with the option', planted("import { spawnSync as run2 } from 'node:CHILD_PROCESS';", "run2('git', [], { windowsHide: true });")],
  ['RegExp exec and a regex with a quote', planted("const m = /a/.exec('a');", "const re = /'/;", "re.exec('a');")],
  ['a parameter named exec', 'function run(exec) { return exec("x"); }'],
  ['a function declaration with a start name', 'function spawnSync(a, b) { return [a, b]; }'],
  ['text in comments and strings', planted("// spawnSync('git')", "const s = \"spawnSync('git')\";")],
  ['a non-start import', planted("import { ChildProcess } from 'node:CHILD_PROCESS';", 'const x = ChildProcess;')],
  ['a hashbang line', planted('#!/usr/bin/env node', IMPORT_SPAWN, "spawnSync('git', [], { windowsHide: true });")],
  ['a generated script with the option last', planted("const code = `const { spawnSync } = require('CHILD_PROCESS');", "spawnSync('git', [], { windowsHide: true });`;")],
  ['a start inside a substitution with the option', planted(IMPORT_SPAWN, "const t = `${spawnSync('git', [], { windowsHide: true }).status}`;")],
  ['a patch of the namespace', planted("import cp from 'node:CHILD_PROCESS';", 'cp.spawnSync = () => ({});')],
  ['a four-argument execFile patch forwards all arguments', planted("import cp from 'node:CHILD_PROCESS';", 'const original = cp.execFile;', 'cp.execFile = function execFile(f, a, o, cb) { return original.call(this, f, a, o, cb); };')],
  ['a patch that forwards the original', planted("import cp from 'node:CHILD_PROCESS';", 'const original = cp.spawnSync;', 'cp.spawnSync = function spawnSync(c, a, o) { return original.call(this, c, a, o); };')],
  ['a regular expression after a block', planted(IMPORT_SPAWN, "if (true) {} /spawnSync('git', [])/.test('');")],
  ['a parameter default that starts a call with the option', planted(IMPORT_SPAWN, "function f(x = true ? spawnSync('git', [], { windowsHide: true }) : null) {}")],
  ['a non-start member read', planted("import cp from 'node:CHILD_PROCESS';", 'const c = cp.ChildProcess;')],
  ['a regular expression after an if condition', planted(IMPORT_SPAWN, "if (true) /spawnSync('git', [])/ .test('');")],
  ['a getter named windowsHide before the option', planted(IMPORT_SPAWN, "spawnSync('git', [], { get cwd() { return '.'; }, windowsHide: true });")],
  ['a parameter named like an import', planted("import { exec } from 'node:CHILD_PROCESS';", "function run(exec) { return exec('x'); }")],
  ['an arrow parameter named like an import', planted("import { exec } from 'node:CHILD_PROCESS';", "const run = (exec) => exec('x');")],
  ['a regular expression after a class declaration', planted(IMPORT_SPAWN, 'class A {}', "/spawnSync('git')/.test('x');", "spawnSync('git', [], { windowsHide: true });")],
  ['a regular expression after a statement block', planted(IMPORT_SPAWN, 'if (true) {}', "/spawnSync('git')/.test('x');", "spawnSync('git', [], { windowsHide: true });")],
  ['a start after a function expression, divided, with the option', planted(IMPORT_SPAWN, "const value = function () {} / spawnSync('git', [], { windowsHide: true }).status;")],
  ['a default value and a body call that both pass the option', planted("import { exec } from 'node:CHILD_PROCESS';", "function run(x = exec('git', [], { windowsHide: true })) {", "  return exec('git', [], { windowsHide: true });", '}')],
];

for (const [name, src] of FAILS) {
  test(`the scan fails: ${name}`, () => {
    assert.ok(scanSource(src, 'planted.mjs').some((x) => x.reason), `not flagged:\n${src}`);
  });
}
for (const [name, src] of PASSES) {
  test(`the scan passes: ${name}`, () => {
    assert.deepEqual(scanSource(src, 'planted.mjs').filter((x) => x.reason), []);
  });
}
// A name in a default value must not shadow the import in the body: the body call is the one finding, on line 3.
test('the scan reports a body call whose name a default value mentions', () => {
  const src = planted("import { exec } from 'node:CHILD_PROCESS';", "function run(x = exec('git', [], { windowsHide: true })) {", "  return exec('git', []);", '}');
  assert.deepEqual(scanSource(src, 'planted.mjs').filter((x) => x.reason).map((x) => [x.start, x.line]), [[true, 3]]);
});

// ---- Check 2 (AC 3): run() keeps windowsHide: true when a caller passes false. The recorder replaces spawnSync on the
// module object; the original is put back before the test ends, so the probe below runs with the real one.
test('run() starts its process with windowsHide: true even when the caller passes false', () => {
  const seen = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    seen.push(options);
    return { status: 0, stdout: '', stderr: '' };
  };
  syncBuiltinESMExports();
  try {
    run(process.execPath, ['-e', ''], { windowsHide: false });
  } finally {
    cp.spawnSync = original;
    syncBuiltinESMExports();
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0].windowsHide, true);
});

// ---- Check 3 (AC 5): on Windows, a console child that run() starts must not get a window that stays visible.
// Windows lists come from one PowerShell call each. The before-list is taken first; then a probe parent, started with no
// console, runs run() for a console child. The child writes its pid when it starts, so the after-list is taken about
// three seconds after that event and the child is found by its pid and its parent's pid, not by a command-line marker.
// The probe's only timed waits: the child's start (polled, 30 s at most) and the 3 s after it that AC 5 requires.
const ADD_TYPE = [
  "Add-Type -TypeDefinition @'",
  'using System;',
  'using System.Collections.Generic;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'public class WinInfo { public long Hwnd; public uint Pid; public bool Visible; public string Cls; }',
  'public static class WinList {',
  '  delegate bool EnumProc(IntPtr h, IntPtr l);',
  '  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);',
  '  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);',
  '  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);',
  '  public static List<WinInfo> Windows() {',
  '    var list = new List<WinInfo>();',
  '    EnumWindows((h, l) => {',
  '      uint pid; GetWindowThreadProcessId(h, out pid);',
  '      var sb = new StringBuilder(256); GetClassName(h, sb, 256);',
  '      list.Add(new WinInfo { Hwnd = h.ToInt64(), Pid = pid, Visible = IsWindowVisible(h), Cls = sb.ToString() });',
  '      return true;',
  '    }, IntPtr.Zero);',
  '    return list;',
  '  }',
  '}',
  "'@",
].join('\n');

// One PowerShell call: the top-level windows, then the process table, one tab-separated record per line.
// A delayed snapshot measures the full interval in the observer after PowerShell has started.
function snapshot(delayMs = 0) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    ADD_TYPE,
    delayMs ? `$watch = [Diagnostics.Stopwatch]::StartNew(); $samples = 0; while ($watch.ElapsedMilliseconds -lt ${delayMs}) { $samples++; Start-Sleep -Milliseconds 100 }; Write-Output ('O' + [char]9 + $watch.ElapsedMilliseconds + [char]9 + $samples)` : '',
    'foreach ($w in [WinList]::Windows()) { "W`t$($w.Hwnd)`t$($w.Pid)`t$([int]$w.Visible)`t$($w.Cls)" }',
    'foreach ($p in Get-CimInstance Win32_Process) { "P`t$($p.ProcessId)`t$($p.ParentProcessId)`t$($p.Name)`t$($p.CommandLine)" }',
  ].join('\n');
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120000,
  });
  if (res.error || res.status !== 0) throw new Error(`PowerShell snapshot failed: ${res.error?.message ?? res.stderr}`);
  const snap = { windows: [], processes: [], observation: null };
  for (const line of res.stdout.split(/\r?\n/)) {
    const f = line.split('\t');
    if (f[0] === 'O' && f.length === 3) snap.observation = { elapsedMs: Number(f[1]), samples: Number(f[2]) };
    else if (f[0] === 'W' && f.length === 5) snap.windows.push({ hwnd: f[1], pid: Number(f[2]), visible: f[3] === '1', cls: f[4] });
    else if (f[0] === 'P' && f.length >= 5) snap.processes.push({ pid: Number(f[1]), ppid: Number(f[2]), name: f[3], cmd: f.slice(4).join('\t') });
  }
  if (!snap.windows.length || !snap.processes.length) throw new Error('PowerShell snapshot listed no windows or no processes');
  return snap;
}

const descendants = (processes, root) => {
  const set = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of processes) {
      if (set.has(p.ppid) && !set.has(p.pid)) {
        set.add(p.pid);
        grew = true;
      }
    }
  }
  return set;
};

async function waitFor(ok, ms) {
  const end = performance.now() + ms;
  while (!ok()) {
    if (performance.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

function describeWindow(w, byPid, tree) {
  const owner = byPid.get(w.pid);
  const parent = owner && byPid.get(owner.ppid);
  const inTree = tree.has(w.pid) || (owner !== undefined && tree.has(owner.ppid));
  const who = (p, pid) => (p ? `pid ${p.pid} ${p.name} (parent ${p.ppid}) "${p.cmd}"` : `unidentified (pid ${pid})`);
  return `window ${w.hwnd} class ${w.cls}: owner ${who(owner, w.pid)}; owner's parent ${owner ? who(parent, owner.ppid) : 'unidentified'}; in the child's tree: ${inTree ? 'yes' : 'no'}`;
}

test('a console child started through run() opens no visible window on Windows', { skip: process.platform === 'win32' ? false : 'the window probe runs on Windows only', timeout: 120000 }, async (t) => {
  const dir = path.join(TEST_TMP, 'window-probe');
  fs.mkdirSync(dir, { recursive: true });
  const pidFile = path.join(dir, 'child.pid');
  const before = snapshot();
  const utilUrl = pathToFileURL(path.join(repoRoot, 'src', 'util.mjs')).href;
  const child = "require('fs').writeFileSync(process.env.HB_PROBE_PID_FILE, String(process.pid)); setInterval(() => {}, 1000);";
  const parentScript = `const { run } = await import(${JSON.stringify(utilUrl)});\nrun(${JSON.stringify(process.execPath)}, ['-e', ${JSON.stringify(child)}]);`;
  // The parent is detached and has no console; cleanup ends its owned process tree.
  const parent = spawn(process.execPath, ['--input-type=module', '-e', parentScript], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, HB_PROBE_PID_FILE: pidFile },
  });
  parent.unref();
  t.after(() => endTree(parent, { graceMs: 0 }));

  const started = await waitFor(() => /^\d+$/.test(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8') : ''), 60000);
  assert.ok(started, 'the probe child did not start: no pid file after 60 s');
  const childPid = Number(fs.readFileSync(pidFile, 'utf8'));
  const after = snapshot(3000);
  assert.ok(after.observation?.samples > 0 && after.observation.elapsedMs >= 3000, 'the observer measured the full three-second interval');
  console.log(`window observation: ${after.observation.elapsedMs} ms, ${after.observation.samples} samples`);
  const byPid = new Map(after.processes.map((p) => [p.pid, p]));
  assert.ok(byPid.get(childPid)?.ppid === parent.pid, `the child ${childPid} is not in the process table under the probe parent ${parent.pid}`);

  const known = new Set(before.windows.map((w) => w.hwnd));
  const tree = descendants(after.processes, childPid);
  const fresh = after.windows.filter((w) => w.visible && !known.has(w.hwnd)).map((w) => describeWindow(w, byPid, tree));
  assert.equal(fresh.length, 0, `${fresh.length} window(s) appeared and stayed visible after run() started a console child:\n${fresh.join('\n')}`);
});
