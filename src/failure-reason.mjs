// DH-2977: what failed in a check's output and what it said, for people: a landing's page and hb lane status show it. No
// verdict reads it. It knows the reports of node --test (the spec reporter's list of failing tests) and TAP; of any other
// output it keeps the last lines.
import { stripVTControlCharacters } from 'node:util';

const NAME_CHARS = 200, LINES = 40, CHARS = 4000, LAST_LINES = 12;
const FRAME = /^\s+at .*(?::\d+:\d+\)?|\((?:native|<anonymous>)\))(?: \{)?$/;
const THROWN = /^[\w$.]*(?:Error|Exception)\b[^:]*: /;

const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
// The lines up to the first stack frame, without the indentation they share and without blank lines at either end.
function said(lines) {
  const frame = lines.findIndex((l) => FRAME.test(l)), own = frame < 0 ? lines : lines.slice(0, frame);
  const indent = Math.min(...own.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return own.map((l) => l.slice(indent).trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
}

// A file that fails before its first case reports only "test failed"; the error it threw stands above that report.
function thrown(lines) {
  const at = lines.findLastIndex((l) => THROWN.test(l));
  return at < 0 ? '' : said(lines.slice(at, at + LINES));
}
const saidOr = (message, before) => (/^'?test failed'?$/.test(message) && thrown(before)) || message;
// Of several failures the one in `file`, else the first.
const pick = (found, file) => found.find((f) => file && f.where.replaceAll('\\', '/').includes(file)) ?? found[0] ?? null;

function nodeFailure(lines, file) {
  const start = lines.lastIndexOf('✖ failing tests:'), found = [];
  if (start < 0) return null;
  for (let i = start + 1; i < lines.length; i++) {
    const where = /^test at (.+):\d+:\d+$/.exec(lines[i])?.[1], name = where && /^✖ (.+?)(?: \([\d.]+ms\))?$/.exec(lines[i + 1] ?? '')?.[1];
    if (!name) continue;
    const from = i + 2, length = lines.slice(from).findIndex((l) => /^\S/.test(l));
    found.push({ where, name, message: said(lines.slice(from, length < 0 ? undefined : from + length)) });
  }
  const f = pick(found, file);
  return f && { case: f.name, message: saidOr(f.message, lines.slice(0, start)) };
}

function tapFailure(lines, file) {
  const found = [];
  lines.forEach((line, i) => {
    const [, indent, name] = /^(\s*)not ok \d+(?: - |\s+)?(.*)$/.exec(line) ?? [];
    if (name === undefined || /(?:^|\s)# (?:TODO|SKIP)\b/i.test(name)) return;
    const rest = lines.slice(i + 1), stop = rest.findIndex((l) => (/^\s*---$/.test(rest[0]) ? /^\s*\.\.\.$/ : /^\s*(?:(?:not )?ok \d|\d+\.\.\d|# Subtest)/).test(l));
    const block = stop < 0 ? rest : rest.slice(0, stop), at = block.findIndex((l) => /^\s*error: /.test(l));
    let message;
    if (at < 0) message = said(/^\s*---$/.test(block[0] ?? '') ? block.slice(1) : block.map((l) => l.replace(/^\s*# ?/, '')));
    else if (/error: [|>][-+]?$/.test(block[at])) {
      const own = block[at].search(/\S/), end = block.findIndex((l, n) => n > at && l.trim() && l.search(/\S/) <= own);
      message = said(block.slice(at + 1, end < 0 ? undefined : end));
    } else message = block[at].replace(/^\s*error: /, '').replace(/^(['"])(.*)\1$/, '$2');
    // A parent only counts its failed cases, which stand above it.
    if (/^\d+ subtests? failed$/.test(message)) return;
    found.push({ where: `${name}\n${block.join('\n')}`, name: name.replace(/\\([#\\])/g, '$1') || 'unnamed', message, before: lines.slice(0, i).map((l) => l.slice(indent.length).replace(/^# /, '')) });
  });
  const f = pick(found, file);
  return f && { case: f.name, message: saidOr(f.message, f.before) };
}

// { case, message } of a failed check's output, both plain text and bounded; `case` is null where the output names none,
// and the message is then its last lines. `file` is the failed test file; `tail` keeps to the last lines, for a check that
// ran out of time, whose failed cases are not why it ended. null for an empty output.
export function failureReason(output, { file = null, tail = false } = {}) {
  const text = stripVTControlCharacters(String(output)).replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '');
  const lines = text.split('\n'), found = tail ? null : nodeFailure(lines, file) ?? tapFailure(lines, file);
  if (!found) {
    const last = lines.map((l) => l.trimEnd()).filter(Boolean).slice(-LAST_LINES).join('\n');
    return last ? { case: null, message: last.length > CHARS ? `…${last.slice(1 - CHARS)}` : last } : null;
  }
  const all = found.message.split('\n'), kept = all.slice(0, LINES).join('\n');
  return { case: cut(found.case, NAME_CHARS), message: all.length > LINES || kept.length > CHARS ? `${kept.slice(0, CHARS)}\n…` : kept };
}

// The start of a message that says what failed, or the end of a check's last output: at most `lines` lines and `chars`
// characters; the whole message when it is within both.
export function shortReason({ case: name, message }, lines, chars) {
  const all = message.split('\n');
  const part = (name === null ? all.slice(-lines) : all.slice(0, lines)).join('\n');
  if (part.length > chars) return name === null ? `…${part.slice(1 - chars)}` : cut(part, chars);
  return part;
}
