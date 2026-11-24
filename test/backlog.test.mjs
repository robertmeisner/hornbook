import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTask, renderTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { guideText } from './guide-text.mjs';

const fixture = (f) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures/backlogmd', f), 'utf8');

describe('grooming rules', () => {
  test('human-summary wants a short plain opening paragraph in the Description', async () => {
    const { BUILTIN } = await import('../components/backlog/lib/groom.mjs');
    const rule = BUILTIN.find((r) => r.id === 'human-summary');
    const check = (description) => rule.check(parseTask(renderTask({ id: 'X-1', title: 'x', status: 'IDEA' }, { description, acceptance: [], dod: [] })));
    assert.deepEqual(check('Agents can see who works on what. This saves duplicate work.\n\nDetails follow with `code`.'), []);
    assert.match(check('').join(), /no opening summary/);
    assert.match(check('- a list item\n- another').join(), /plain prose/);
    assert.match(check('Run `hb doctor` to see it.').join(), /plain prose/);
    assert.match(check('One. Two. Three. Four. Five. Six.').join(), /long/);
  });
});

describe('Backlog.md compatibility', () => {
  test('a task edited by Backlog.md 1.55.3 parses, keeps harness fields and its version', () => {
    const ours = parseTask(fixture('hb-written.md'));
    const theirs = parseTask(fixture('backlogmd-edited.md'));
    assert.equal(taskVersion(theirs), taskVersion(ours));
    for (const k of ['po', 'owner', 'coordinator', 'implementer', 'integration', 'permissions']) assert.equal(theirs.meta[k], ours.meta[k]);
    assert.deepEqual(theirs.meta.paths, ours.meta.paths);
    assert.deepEqual(theirs.meta.labels, ['compat-check']);
    assert.equal(theirs.meta.created_date, '2026-11-03 11:07');
    assert.equal(theirs.sections.notes, 'Edited by Backlog.md 1.55.3.');
  });
});

describe('task format', () => {
  test('version ignores CRLF, BOM and trailing whitespace but sees normative edits', () => {
    const t = renderTask({ id: 'DH-1', title: 'x', status: 'IDEA', po: 'human:a', paths: ['src'] }, { description: 'Do it.', acceptance: [{ checked: false, text: 'works' }], dod: [] });
    const v = taskVersion(parseTask(t));
    assert.equal(taskVersion(parseTask(`﻿${t.replace(/\n/g, '\r\n').replace('Do it.', 'Do it.   ')}`)), v);
    assert.equal(taskVersion(parseTask(t.replace('status: IDEA', 'status: READY'))), v, 'status is not normative');
    assert.notEqual(taskVersion(parseTask(t.replace('Do it.', 'Do more.'))), v);
    assert.notEqual(taskVersion(parseTask(t.replace('human:a', 'human:b'))), v);
  });
});

// The failures of a guide and README against the builder version and the USAGE text in bin/hb.mjs's source.
const docFailures = ({ hbSource, version, guide, readme }) => {
  const usage = hbSource?.match(/const USAGE = `([\s\S]*?)`;/)?.[1];
  if (usage === undefined) throw new Error('bin/hb.mjs holds no USAGE text');
  const commands = [...new Set([...usage.matchAll(/^ {2}([a-z][a-z-]*)\b/gm)].map((m) => m[1]))];
  if (!commands.length) throw new Error('USAGE text yields no commands');
  const failures = [];
  // A sentence-ending dot is allowed, but a version continuation is not.
  if (!new RegExp(`^Applies to builder ${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w+-]|\\.[\\w-])`, 'm').test(guide)) failures.push('update docs/guide.md for this builder version');
  for (const c of commands) {
    if (![readme, guide].some((doc) => new RegExp(`(?<![\\w-])hb ${c}(?![\\w-])`).test(doc))) failures.push(`document hb ${c} in README.md or docs/guide.md`);
  }
  if (!/\]\((?:\.\/)?docs\/guide\.md(?:#[^)]*)?\)/.test(readme)) failures.push('link docs/guide.md from README.md');
  return failures;
};

describe('documentation', () => {
  const read = (f) => fs.readFileSync(path.join(import.meta.dirname, '..', f), 'utf8');
  const hbSource = (...lines) => `const USAGE = \`hb <command>\n${lines.map((l) => `  ${l}\n`).join('')}\`;`;
  const docs = { version: '1.2.3', guide: 'Applies to builder 1.2.3.\nUse hb up and hb upgrade.', readme: 'See [guide](docs/guide.md).' };
  const ok = { hbSource: hbSource('up', 'upgrade [x]'), ...docs };

  test('the guide names the current builder version and every hb command, and the README links the guide', () => {
    const { version } = JSON.parse(read('package.json'));
    assert.deepEqual(docFailures({ hbSource: read('bin/hb.mjs'), version, guide: guideText(), readme: read('README.md') }), []);
  });

  test('a fixture with every command documented passes', () => {
    assert.deepEqual(docFailures(ok), []);
    assert.deepEqual(docFailures({ ...ok, version: '1.2.3-beta.1+build.2', guide: 'Applies to builder 1.2.3-beta.1+build.2.\nhb up hb upgrade' }), []);
  });

  test('a stale or extended builder version fails', () => {
    assert.match(docFailures({ ...ok, version: '1.2.3-beta.1+build.2', guide: 'Applies to builder 1.2.3-beta.1+build.2.extra\nhb up hb upgrade' }).join(), /builder version/);
    for (const guide of ['Applies to builder 1.2.3-beta.1\nhb up hb upgrade', 'Applies to builder 1.2.3+build.1\nhb up hb upgrade', 'Applies to builder 1.2.2.\nhb up hb upgrade', 'Applies to builder 1.2.34.\nhb up hb upgrade', 'Applies to builder 1.2.3.4\nhb up hb upgrade', 'hb up hb upgrade']) {
      assert.match(docFailures({ ...ok, guide }).join(), /builder version/, guide);
    }
  });

  test('a command is documented only by the complete token hb <command>', () => {
    assert.deepEqual(docFailures({ ...ok, guide: 'Applies to builder 1.2.3.\nUse hb upgrade.' }), ['document hb up in README.md or docs/guide.md']);
    assert.deepEqual(docFailures({ ...ok, readme: `${docs.readme} hb up.`, guide: 'Applies to builder 1.2.3.\nhb upgrade' }), []);
  });

  test('usage text that is missing, does not parse or lists no command is an error', () => {
    for (const source of [undefined, '', 'const USAGE = `hb <command>\n  up', 'const USAGE = `hb <command>\n\n`;']) {
      assert.throws(() => docFailures({ ...ok, hbSource: source }), /USAGE/, String(source));
    }
  });

  test('a README with no link to docs/guide.md fails', () => {
    assert.deepEqual(docFailures({ ...ok, readme: 'docs/guide.md is the guide.' }), ['link docs/guide.md from README.md']);
  });
});

test('wrapped front matter preserves values and rejects ambiguous scalars', () => {
  const read = (front) => parseTask(`---\n${front}\n---\n`).meta;
  const meta = read("title: a\n  groom funnel\ndependencies:\n  - DH-1\n  - 'DH, 2'\npaths:\n  - src/a\n  - 'src/it''s'\nenvironment: >\n  alpha\n  beta\npermissions: >-\n  alpha\n  beta");
  assert.equal(meta.title, 'a groom funnel');
  assert.deepEqual(meta.dependencies, ['DH-1', 'DH, 2']);
  assert.deepEqual(meta.paths, ['src/a', "src/it's"]);
  assert.equal(meta.environment, 'alpha beta\n');
  assert.equal(meta.permissions, 'alpha beta');
  assert.deepEqual(parseTask(renderTask(meta, {})).meta, meta);
  for (const value of ['>+', '>2', '>\n  alpha\n\n  beta', '>\n  alpha\n    beta', '>\n  # comment', 'a\n  b\n\n  c', 'a\n  b\n    c', 'a\n  b # c', 'a: b\n  c', 'a\n  # comment', 'a\n  b: c', '>-0']) {
    assert.throws(() => read(`title: ${value}`), value);
  }
});

test('a folded line may hold a colon or a hash mid-line, as valid YAML and existing ledger tasks do', () => {
  assert.equal(parseTask("---\ntitle: >\n  a: b\n---\n").meta.title, 'a: b\n');
  assert.equal(parseTask("---\ntitle: >\n  a # b\n---\n").meta.title, 'a # b\n');
});

test('multiline scalar lines ending in a colon are rejected', () => {
  for (const value of ['>\n  alpha:\n  beta', '>-\n  alpha:\n  beta', 'alpha:\n  beta', 'alpha\n  beta:\n  gamma']) {
    assert.throws(() => parseTask(`---\ntitle: ${value}\n---\n`), value);
  }
});

test('single-line scalars starting with greater-than retain their values', () => {
  for (const value of ['>foo', '> hello', '>+foo', '>2 things']) {
    const meta = parseTask(`---\ntitle: ${value}\n---\n`).meta;
    assert.equal(meta.title, value);
    assert.deepEqual(parseTask(renderTask(meta, {})).meta, meta);
  }
  for (const value of ['>+', '>2', '>-2', '>2+', '>+2']) {
    assert.throws(() => parseTask(`---\ntitle: ${value}\n---\n`), value);
  }
});

test('plain scalar continuation reads as a single value', () => {
  assert.equal(parseTask('---\ntitle: a\n  groom funnel\n---\n').meta.title, 'a groom funnel');
  assert.throws(() => parseTask('---\ntitle: alpha: \n  beta\n---\n'));
});

test('literal blocks keep dash-prefixed lines as text', () => {
  const meta = parseTask('---\ntitle: |-\n  - alpha\n  beta\n---\n').meta;
  assert.equal(meta.title, '- alpha\nbeta');
  assert.deepEqual(parseTask(renderTask(meta, {})).meta, meta);
});

test('task diagnostics distinguish missing metadata from a malformed line', async () => {
  const { buildModel } = await import('../components/backlog/lib/state.mjs');
  const files = new Map([
    ['tasks/no-front.md', 'broken'],
    ['tasks/no-id.md', '---\ntitle: missing\n---\n'],
    ['tasks/bad.md', '---\nid: X-1\nbad line\n---\n'],
    ['tasks/good.md', '---\nid: X-2\nstatus: DONE\n---\n'],
  ]);
  const model = buildModel(files, new Map());
  assert.deepEqual(model.taskErrors, [
    'tasks/bad.md: unreadable front matter line: bad line (line 3: bad line)',
    'tasks/no-front.md: task file has no front matter',
    'tasks/no-id.md: no id',
  ]);
  assert.deepEqual(model.errors, model.taskErrors);
  assert.equal(model.tasks.get('X-2').meta.status, 'DONE');
});

test('malformed first line of a continued scalar reports that line', () => {
  assert.throws(() => parseTask('---\nid: DH-1\ntitle: bad: value\n  continuation\n---\n'),
    /unreadable multiline scalar: title: bad: value \(line 3: title: bad: value\)/);
});
