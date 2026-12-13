// DH-162: hb task new writes the full form, every section with one hint line and its marker lines, and the docs define
// each field. Fixtures are built once per name and copied per test.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTask, taskFileName, taskVersion } from '../components/backlog/lib/format.mjs';
import { fixtures, git, ledgerTip, run, task, taskPath } from './backlog-helpers.mjs';
import { guideText } from './guide-text.mjs';

const CO = 'claude:coord';
const KEYS = ['id', 'title', 'status', 'created_date', 'labels', 'dependencies', 'ordinal', 'po', 'owner', 'coordinator', 'implementer',
  'baseline', 'integration', 'environment', 'paths', 'permissions'];
// The sections of a new task, in order, with the marker names the format defines.
const FORM = [
  ['Description', 'SECTION:DESCRIPTION'], ['Scope', 'SECTION:HB_SCOPE'], ['Excluded', 'SECTION:HB_EXCLUDED'], ['Acceptance Criteria', 'AC'],
  ['Definition of Done', 'DOD'], ['Implementation Plan', 'SECTION:PLAN'], ['Open Questions', 'SECTION:HB_QUESTIONS'], ['Implementation Notes', 'SECTION:NOTES'],
];
const begin = (m) => `<!-- ${m}:BEGIN -->`;
const end = (m) => `<!-- ${m}:END -->`;

const newTask = (p, title, extra = []) => task(p.project, ['new', title, ...extra, '--json'], { as: CO }).id;
const file = (p, id) => fs.readFileSync(taskPath(p.project, id), 'utf8');
const write = (p, id, text) => fs.writeFileSync(taskPath(p.project, id), text);
// The text with the marker's BEGIN line removed, or its END line.
const without = (text, line) => text.replace(`${line}\n`, '');
// The sections in order: each heading's title and its lines up to the next heading, trimmed.
const sectionsOf = (text) => text.split(/^## /m).slice(1).map((chunk) => {
  const [title, ...lines] = chunk.split('\n');
  return { title: title.trim(), lines: lines.map((l) => l.trim()) };
});
// The non-blank lines between a section's heading and its BEGIN line.
const hintsOf = (s, m) => s.lines.slice(0, s.lines.indexOf(begin(m))).filter(Boolean);
const reasonsOf = (p, id) => task(p.project, ['status', id, '--json']).gates.find((g) => g.into === 'READY').reasons;
const EMPTY = [
  'section Description is empty', 'section Scope is empty', 'section Excluded is empty', 'section Acceptance Criteria is empty',
  // The owner is not asked at READY: it is a person often named later, and acceptance waits for it (DONE's gate).
  'section Definition of Done is empty', 'section Implementation Plan is empty', 'field po is empty',
  'field coordinator is empty', 'field implementer is empty',
  'field environment is empty', 'field permissions is empty', 'field paths is empty', 'no grill receipt',
];

test('task filenames keep short names and names of exactly 240 UTF-8 bytes', () => {
  assert.equal(taskFileName('DH-1', 'Short title'), 'dh-1 - Short-title.md');
  const expected = `dh-1 - ${'한'.repeat(76)}ab.md`;
  assert.equal(Buffer.byteLength(expected), 240);
  assert.equal(taskFileName('DH-1', '한'.repeat(76) + 'ab'), expected);
});

test('a long Korean title survives new and show with a shorter filename', () => {
  const p = fixtures.tasks(0);
  const title = '한'.repeat(120);
  const id = newTask(p, title);
  const shown = task(p.project, ['show', id, '--json']);
  assert.equal(shown.meta.title, title);
  const name = path.basename(shown.file);
  assert.ok(Buffer.byteLength(name) <= 240);
  assert.equal(path.basename(taskPath(p.project, id)), name);
  assert.equal(name, `dh-1 - ${'한'.repeat(76)}.md`);
});

describe('hb task new writes the full form', () => {
  // One copy holds the tasks that the tests below only read or refuse; each test that writes gets a copy of its own.
  let form;
  before(() => {
    const p = fixtures.tasks(0);
    form = {
      p,
      id: newTask(p, 'Form'),
      described: newTask(p, 'Described', ['--description', 'Typed description.']),
      blank: newTask(p, 'Blank', ['--description', '']),
    };
  });

  test('human role defaults apply to new tasks and explicit flags override them', () => {
    const p = fixtures.tasks(0);
    // Another person's name goes into a role only with that person's words; a person records themself without a quote.
    assert.match(task(p.project, ['role-default', 'po', 'human:ann'], { as: 'human:bob', fail: true }), /names a person: add --channel/);
    task(p.project, ['role-default', 'po', 'human:ada'], { as: 'human:ada' });
    assert.match(task(p.project, ['who']), /human:ada/);
    for (const [role, value] of Object.entries({ po: 'human:ann', owner: 'human:bob', coordinator: 'claude:c', implementer: 'pool:agents' })) {
      task(p.project, ['role-default', role, value, ...(value.startsWith('human:') ? ['--channel', 'chat: "make it so"'] : [])], { as: 'human:ann' });
    }
    // A person overrides the owner default; an agent may not pass over it (DH-711).
    assert.match(task(p.project, ['new', 'Passed over', '--owner', 'human:override'], { as: CO, fail: true }), /may not change the owner of <the new task> \(human:bob\)/);
    const meta = parseTask(file(p, task(p.project, ['new', 'Defaults', '--owner', 'human:override', '--json'], { as: 'human:ann' }).id)).meta;
    assert.deepEqual([meta.po, meta.owner, meta.coordinator, meta.implementer], ['human:ann', 'human:override', 'claude:c', 'pool:agents']);
    for (const args of [['po', ''], ['invalid', 'x'], ['po', 'a\nb'], ['po', 'x', '--clear']]) {
      assert.equal(run(p.project, ['role-default', ...args], { as: 'human:ann' }).status, 1);
    }
    assert.equal(run(p.project, ['role-default', 'po', 'x'], { as: CO }).status, 1);
    task(p.project, ['role-default', 'po', '--clear'], { as: 'human:ann' });
    assert.equal(parseTask(file(p, newTask(p, 'Cleared'))).meta.po, '');
  });

  test('the front matter keeps its keys in order, with status IDEA', () => {
    const { p, id } = form;
    const front = file(p, id).match(/^---\n([\s\S]*?)\n---\n/)[1];
    assert.deepEqual(front.split('\n').filter((l) => /^\w+:/.test(l)).map((l) => l.split(':')[0]), KEYS);
    assert.match(front, /^status: IDEA$/m);
  });

  test('the role flags write their fields, and an empty or multiline value is refused and writes nothing', () => {
    const p = fixtures.tasks(0);
    const id = newTask(p, 'Roles', ['--po', 'human:ann', '--owner', 'human:ann', '--coordinator', 'claude:c', '--implementer', 'pool:agents']);
    const meta = parseTask(file(p, id)).meta;
    assert.deepEqual([meta.po, meta.owner, meta.coordinator, meta.implementer], ['human:ann', 'human:ann', 'claude:c', 'pool:agents']);
    // AC 4: a role given without a value on one line is refused before anything is written.
    const tip = ledgerTip(p.remote);
    const count = fs.readdirSync(path.join(p.project, 'backlog/tasks')).length;
    for (const [flag, value] of [['--po', ''], ['--owner', ''], ['--coordinator', 'a\nb'], ['--implementer', 'a\rb']]) {
      const res = run(p.project, ['new', 'Refused', flag, value], { as: CO });
      assert.equal(res.status, 1, flag);
      assert.equal(res.stderr, `task: ${flag} needs a non-empty value on one line\n`, flag);
    }
    assert.equal(ledgerTip(p.remote), tip);
    assert.equal(fs.readdirSync(path.join(p.project, 'backlog/tasks')).length, count);
  });

  test('each section has its heading, one hint line and its marker lines, in form order, with no Final Summary', () => {
    const { p, id } = form;
    const text = file(p, id);
    const secs = sectionsOf(text);
    assert.deepEqual(secs.map((s) => s.title), FORM.map(([title]) => title));
    FORM.forEach(([title, marker], i) => {
      const { lines } = secs[i];
      assert.equal(lines.filter((l) => l === begin(marker)).length, 1, `${title} has one BEGIN line`);
      assert.equal(lines.filter((l) => l === end(marker)).length, 1, `${title} has one END line`);
      assert.ok(lines.indexOf(begin(marker)) < lines.indexOf(end(marker)), `${title} has BEGIN before END`);
      const hints = hintsOf(secs[i], marker);
      assert.equal(hints.length, 1, `${title} has one hint line above its BEGIN line`);
      assert.match(hints[0], /between the marker lines below\.$/, title);
    });
    assert.match(hintsOf(secs[0], 'SECTION:DESCRIPTION')[0], /two to four plain sentences for a person with no context/);
    assert.ok(!text.includes('Final Summary'));
  });

  test('parsing reads every section as empty; READY lists the empty sections, the fields and the grill', () => {
    const { p, id } = form;
    const parsed = parseTask(file(p, id));
    for (const [key, value] of Object.entries(parsed.sections)) assert.ok(value === '' || (Array.isArray(value) && !value.length), key);
    assert.deepEqual(reasonsOf(p, id), EMPTY);
  });

  test('typed text between the marker lines reads back alone, and no section is listed as empty', () => {
    const p = fixtures.tasks(0);
    const id = newTask(p, 'Typed');
    const content = {
      'SECTION:DESCRIPTION': 'Typed description.', 'SECTION:HB_SCOPE': 'Typed scope.', 'SECTION:HB_EXCLUDED': 'Typed excluded.',
      AC: '- [ ] #1 It works', DOD: '- [ ] #1 Tests pass', 'SECTION:PLAN': 'Typed plan.',
      'SECTION:HB_QUESTIONS': '- [ ] #1 Is the cap per key?', 'SECTION:NOTES': 'Typed notes.',
    };
    const typed = FORM.reduce((text, [, marker]) => text.replace(`${begin(marker)}\n${end(marker)}`,
      `${begin(marker)}\n${content[marker]}\n${end(marker)}`), file(p, id));
    write(p, id, typed);
    task(p.project, ['save', id], { as: CO });
    const parsed = parseTask(file(p, id));
    assert.equal(parsed.sections.description, 'Typed description.');
    assert.equal(parsed.sections.scope, 'Typed scope.');
    assert.equal(parsed.sections.excluded, 'Typed excluded.');
    assert.equal(parsed.sections.plan, 'Typed plan.');
    assert.deepEqual(parsed.sections.acceptance, [{ checked: false, text: 'It works' }]);
    assert.deepEqual(parsed.sections.dod, [{ checked: false, text: 'Tests pass' }]);
    assert.equal(parsed.sections.questions, '- [ ] #1 Is the cap per key?');
    assert.equal(parsed.sections.notes, 'Typed notes.');
    assert.ok(!JSON.stringify(parsed.sections).includes('between the marker lines below'));
    assert.deepEqual(reasonsOf(p, id), EMPTY.slice(6));
  });

  test('--description fills the Description section and writes no Description hint', () => {
    const { p, described: id } = form;
    const secs = sectionsOf(file(p, id));
    assert.deepEqual(hintsOf(secs[0], 'SECTION:DESCRIPTION'), []);
    assert.equal(parseTask(file(p, id)).sections.description, 'Typed description.');
    assert.equal(hintsOf(secs[1], 'SECTION:HB_SCOPE').length, 1, 'the other sections keep their hints');
  });

  test('an explicitly empty --description also writes no Description hint', () => {
    const { p, blank: id } = form;
    assert.deepEqual(hintsOf(sectionsOf(file(p, id))[0], 'SECTION:DESCRIPTION'), []);
  });

  test('marker text in --description is written between its marker lines', () => {
    const { p } = form;
    for (const text of [`A\n${end('SECTION:DESCRIPTION')}\nB`, `A ${begin('SECTION:HB_SCOPE')} B`]) {
      const id = newTask(p, 'Marker description', ['--description', text]);
      assert.ok(file(p, id).includes(`${begin('SECTION:DESCRIPTION')}\n${text}\n${end('SECTION:DESCRIPTION')}`));
    }
  });

  test('a --description with a marker that reads back as prose is written, and reads back exactly', () => {
    const p = fixtures.tasks(0);
    const prose = 'The example <!-- AC:BEGIN --> stays in prose.';
    const id = newTask(p, 'Prose', ['--description', prose]);
    assert.equal(parseTask(file(p, id)).sections.description, prose);
    assert.deepEqual(hintsOf(sectionsOf(file(p, id))[0], 'SECTION:DESCRIPTION'), []);
  });

  test('a --description with trailing spaces, a leading blank line or a decomposed accent is written normalized, as sections are', () => {
    const { p } = form;
    for (const [text, read] of [['Trailing spaces.  ', 'Trailing spaces.'], ['\nLeading blank line.', 'Leading blank line.'], ['Cafe\u0301 decomposed.', 'Caf\u00e9 decomposed.']]) {
      const id = newTask(p, 'Normal', ['--description', text]);
      assert.equal(parseTask(file(p, id)).sections.description, read, JSON.stringify(text));
    }
  });
});

describe('save checks marker lines', () => {
  let p, id, full;
  before(() => {
    p = fixtures.tasks(0);
    id = newTask(p, 'Marker cases');
    full = file(p, id);
  });
  const check = (text, gaps) => {
    if (!text.startsWith('---')) text = full.slice(0, full.indexOf('## Description')) + text;
    write(p, id, text);
    const res = run(p.project, ['save', id], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, gaps.map(({ title, missing }) => note(title, missing)).join(''));
    assert.equal(file(p, id).replace(/^status: .*$/m, 'status: IDEA'), text.replace(/^status: .*$/m, 'status: IDEA'));
    const saved = git(p.remote, 'show', `hb/backlog:tasks/${path.basename(taskPath(p.project, id))}`);
    assert.equal(saved.replace(/^status: .*$/m, 'status: IDEA'), text.replace(/^status: .*$/m, 'status: IDEA').trimEnd());
  };
  const S = 'SECTION:HB_SCOPE';
  const E = 'SECTION:HB_EXCLUDED';

  test('a complete form has no gaps', () => {
    check(full, []);
  });

  // A section heading typed in a complete section's text starts no region.
  test('a section heading typed inside another section\'s text is read as text there, and a complete form with it has no gaps', () => {
    const D = 'SECTION:DESCRIPTION';
    const inner = full.replace(`${begin(D)}\n`, `${begin(D)}\n## Scope\n\nA heading in the text.\n`);
    assert.match(parseTask(inner).sections.description, /^## Scope\n\nA heading in the text\.$/);
    check(inner, []);
  });

  // A task file with no Scope section (its heading, hint and markers absent), whose Description text has a Scope heading.
  test('a Scope heading typed in Description, in a task with no Scope section, is text and has no gaps', () => {
    const D = 'SECTION:DESCRIPTION';
    const noScope = full.replace(/## Scope\n[\s\S]*?(?=## Excluded)/, '').replace(`${begin(D)}\n`, `${begin(D)}\n## Scope\n\nA heading in the text.\n`);
    assert.equal(parseTask(noScope).sections.description, '## Scope\n\nA heading in the text.');
    check(noScope, []);
  });

  test('a heading and its exact hint inside a complete Description are content', () => {
    const D = 'SECTION:DESCRIPTION';
    const hint = full.split('## Scope\n\n')[1].split('\n')[0];
    const inner = full.replace(`${begin(D)}\n`, `${begin(D)}\n## Scope\n\n${hint}\n`);
    check(inner, []);
    const old = `## Description\n\n${begin(D)}\n## Scope\n\n${hint}\n${end(D)}\n`;
    check(old, []);
  });

  test('a heading and an unrelated marker inside Description are content', () => {
    const D = 'SECTION:DESCRIPTION';
    const inner = full.replace(`${begin(D)}\n`, `${begin(D)}\n## Scope\n${begin('AC')}\n`);
    assert.equal(parseTask(inner).sections.description, `## Scope\n${begin('AC')}`);
    check(inner, []);
  });

  test('a heading and its BEGIN inside Description are content', () => {
    const D = 'SECTION:DESCRIPTION';
    const inner = full.replace(`${begin(D)}\n`, `${begin(D)}\n## Scope\n${begin(S)}\n`);
    assert.equal(parseTask(inner).sections.description, `## Scope\n${begin(S)}`);
    check(inner, []);
  });

  test('a BEGIN inside Description does not hide a missing Scope BEGIN', () => {
    const D = 'SECTION:DESCRIPTION';
    const inner = without(full, begin(S)).replace(`${begin(D)}\n`, `${begin(D)}\n${begin(S)}\n`);
    assert.equal(parseTask(inner).sections.description, begin(S));
    check(inner, [{ title: 'Scope', missing: [begin(S)] }]);
  });

  test('a heading and its complete marker pair inside Description are content', () => {
    const D = 'SECTION:DESCRIPTION';
    const inner = full.replace(`${begin(D)}\n`, `${begin(D)}\n## Scope\n${begin(S)}\n${end(S)}\n`);
    assert.equal(parseTask(inner).sections.description, `## Scope\n${begin(S)}\n${end(S)}`);
    check(inner, []);
  });

  test('a complete Description span protects headings even when its END was moved', () => {
    const D = 'SECTION:DESCRIPTION';
    const moved = without(full, begin(S)).replace(`${end(D)}\n`, '').replace('## Implementation Notes', `${end(D)}\n\n## Implementation Notes`);
    check(moved, []);
  });

  test('a complete Description span protects a heading with both markers removed', () => {
    const D = 'SECTION:DESCRIPTION';
    const moved = without(without(full, begin(S)), end(S)).replace(`${end(D)}\n`, '').replace('## Implementation Notes', `${end(D)}\n\n## Implementation Notes`);
    check(moved, []);
  });

  test('a moved END and Description content can produce identical task files', () => {
    const D = 'SECTION:DESCRIPTION';
    const moved = without(without(full, begin(S)), end(S)).replace(`${end(D)}\n`, '').replace('## Excluded', `${end(D)}\n\n## Excluded`);
    const scopeText = full.split('## Scope\n\n')[1].split(`${begin(S)}\n${end(S)}\n`)[0];
    const content = full.replace(`## Scope\n\n${scopeText}${begin(S)}\n${end(S)}\n\n`, '')
      .replace(`${begin(D)}\n${end(D)}\n`, `${begin(D)}\n\n## Scope\n\n${scopeText}\n${end(D)}\n`);
    assert.equal(moved, content);
  });

  test('an END moved before a later heading with both Scope markers removed is indistinguishable from content', () => {
    const D = 'SECTION:DESCRIPTION';
    const moved = without(without(full, begin(S)), end(S)).replace(`${end(D)}\n`, '').replace('## Excluded', `${end(D)}\n\n## Excluded`);
    // The identical-bytes case above is content under the coordinator's decision.
    check(moved, []);
  });

  test('a complete duplicate Scope heading after a span has no gaps', () => {
    const D = 'SECTION:DESCRIPTION';
    const moved = without(without(full, begin(S)), end(S)).replace(`${end(D)}\n`, '').replace('## Implementation Notes', `${end(D)}\n\n## Implementation Notes`);
    const dup = `${moved}\n## Scope\n\n${begin(S)}\n${end(S)}\n`;
    check(dup, []);
  });

  test('a marker line moved under another heading is missing under its own heading', () => {
    const moved = without(without(full, begin(S)), end(S)).replace(`${end(E)}\n`, `${end(E)}\n${begin(S)}\n${end(S)}\n`);
    check(moved, [{ title: 'Scope', missing: [begin(S), end(S)] }]);
  });

  test('a heading outside every marker span ends the section above it, so markers under it are missing', () => {
    const under = full.replace('## Scope\n\n', '## Scope\n\n## Other\n\n');
    check(under, [{ title: 'Scope', missing: [begin(S), end(S)] }]);
  });

  test('a heading inside a span is text, whatever its title, so a complete form with one has no gaps', () => {
    const N = 'SECTION:NOTES';
    const inner = full.replace(`${begin(N)}\n`, `${begin(N)}\n## Results\n\nA result.\n`);
    check(inner, []);
  });

  test('a marker inside a prose line does not count as a marker line', () => {
    const prose = full.replace(`${begin(S)}\n`, `The line ${begin(S)} is in prose.\n`);
    check(prose, [{ title: 'Scope', missing: [begin(S)] }]);
  });

  test('a heading in another case is matched, and a section whose heading is absent is not listed', () => {
    const lower = without(without(full, begin(S)), end(S)).replace('## Scope', '## scope');
    check(lower, [{ title: 'Scope', missing: [begin(S), end(S)] }]);
    check(full.replace('## Scope', '## Range'), []);
  });
});

test('save names a missing Scope BEGIN even when Description contains that marker', () => {
  const p = fixtures.tasks(0);
  const id = newTask(p, 'Embedded marker');
  const scope = begin('SECTION:HB_SCOPE');
  const description = begin('SECTION:DESCRIPTION');
  const edited = without(file(p, id), scope).replace(`${description}\n`, `${description}\n${scope}\n`);
  write(p, id, edited);
  const res = run(p.project, ['save', id], { as: CO });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, `note: section Scope lacks ${scope} under its heading, so its text may not be read\n`);
  assert.equal(file(p, id).replace(/^status: .*$/m, 'status: IDEA'), edited);
});

describe('the docs define the fields and say where text goes', () => {
  const root = path.join(import.meta.dirname, '..');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const guide = guideText();
  const readme = read('docs/readme-reference.md');
  const skill = read('components/delivery/skills/hb-delivery/SKILL.md');
  const FIELDS = ['title', 'labels', 'dependencies', 'po', 'owner', 'coordinator', 'implementer', 'baseline', 'integration', 'environment', 'paths', 'permissions'];
  // One bullet per field, with its definition and one example in code.
  const defined = (text, field) => new RegExp(`^\\s*- \\*\\*${field}:\\*\\* .*Example: \`${field}: `, 'm').test(text);

  test('the guide has "The fields of a task" under Everyday use, before "A task from idea to done"', () => {
    const everyday = guide.search(/^## Everyday use$/m);
    const fields = guide.search(/^### The fields of a task$/m);
    const idea = guide.search(/^### A task from idea to done$/m);
    assert.ok(everyday >= 0 && everyday < fields && fields < idea, 'order');
    assert.equal(guide.slice(everyday + 1, idea).match(/^## /m), null, 'no other ## heading between them');
  });

  test('the guide and the hb-delivery backlog section define each field with one example, and say which fields READY requires', () => {
    const fieldsPart = guide.slice(guide.search(/^### The fields of a task$/m), guide.search(/^### A task from idea to done$/m));
    assert.ok(skill.includes('(coordinator-playbook.md#backlog-records)'), 'entry directly routes task fields before editing');
    const reference = read('components/delivery/skills/hb-delivery/coordinator-playbook.md');
    const backlog = reference.split('## Backlog records\n')[1]?.split('\n## ')[0];
    assert.ok(backlog, 'routed backlog section is present');
    for (const f of FIELDS) {
      assert.ok(defined(fieldsPart, f), `guide defines ${f} with an example`);
      assert.ok(defined(backlog, f), `hb-delivery defines ${f} with an example`);
      const fieldLine = (text) => text.split('\n').find((line) => line.trimStart().startsWith(`- **${f}:**`)).trim();
      assert.equal(fieldLine(fieldsPart), fieldLine(backlog), `${f} has the same definition and example`);
    }
    assert.match(fieldsPart, /READY requires the nine fields/);
    assert.match(backlog, /READY requires the nine fields/);
  });

  test('the guide says where text goes, that hint lines are not read, and what save and --description do', () => {
    assert.match(guide, /Type each section's text between its marker lines, below its hint/);
    assert.match(guide, /The hint lines are not read, so you may delete them/);
    assert.match(guide, /prints one `note:` line on stderr that names the section and the line it lacks/);
    assert.match(guide, /READY needs the fields and sections listed under/);
  });

  test('the README Backlog section says the full form is written, where text goes, hint lines are not read, and save names a section', () => {
    const backlog = readme.slice(readme.search(/^## Backlog$/m), readme.search(/^## Run workflows$/m));
    for (const s of ['writes the full form', 'type the text between', 'The hint lines are not read', 'names each section whose heading lacks a marker line',
      'prints no such note for a complete file']) {
      assert.ok(backlog.includes(s), s);
    }
  });
});

const note = (title, lacks) => `note: section ${title} lacks ${lacks.join(' and ')} under its heading, so its text may not be read\n`;

describe('save names a section whose marker lines are missing', () => {
  test('a draft with markers removed is saved as written, with one note per section in form order', () => {
    const p = fixtures.tasks(0);
    const id = newTask(p, 'Draft');
    const edited = without(without(file(p, id), begin('SECTION:HB_SCOPE')), begin('SECTION:HB_EXCLUDED'))
      .replace(`${end('SECTION:HB_EXCLUDED')}\n`, '');
    write(p, id, edited);
    const res = run(p.project, ['save', id], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, note('Scope', [begin('SECTION:HB_SCOPE')]) + note('Excluded', [begin('SECTION:HB_EXCLUDED'), end('SECTION:HB_EXCLUDED')]));
    assert.equal(file(p, id), edited);
  });

  test('--dry-run prints the note and writes nothing', () => {
    const p = fixtures.tasks(0);
    const id = newTask(p, 'Dry');
    const before = ledgerTip(p.remote);
    const edited = without(file(p, id), begin('SECTION:HB_SCOPE'));
    write(p, id, edited);
    const res = run(p.project, ['save', id, '--dry-run'], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, note('Scope', [begin('SECTION:HB_SCOPE')]));
    assert.equal(ledgerTip(p.remote), before);
  });

  // A text change makes a new task version, which moves a READY task back under the guard's "new task version" reason
  // (state.mjs reopenReason). A move with no new version is refused, as the next test with a material question shows.
  test('a READY task that lost a marker line is saved as before: the note comes first, then the existing new-version note', () => {
    const p = fixtures.ready();
    const edited = without(file(p, 'DH-1'), begin('SECTION:HB_SCOPE'));
    write(p, 'DH-1', edited);
    const res = run(p.project, ['save', 'DH-1'], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, `${note('Scope', [begin('SECTION:HB_SCOPE')])}note: DH-1 moved from READY to REFINING (new task version)\n`);
    assert.equal(task(p.project, ['status', 'DH-1', '--json']).stage, 'REFINING');
    assert.equal(file(p, 'DH-1').replace(/^status: .*$/m, 'status: READY'), edited);
  });

  test('an edit the stage guard refuses gets its note first, and nothing is written', () => {
    const p = fixtures.ready();
    const before = ledgerTip(p.remote);
    // A material question adds no task version, so the guard refuses the move back to REFINING; the note on a
    // non-normative section comes before the refusal.
    write(p, 'DH-1', `${file(p, 'DH-1').replace(/\n*$/, '\n')}\n${[
      '## Open Questions', '', begin('SECTION:HB_QUESTIONS'), '- [ ] material: is this right?', end('SECTION:HB_QUESTIONS'), '',
      '## Implementation Notes', '', end('SECTION:NOTES'), '',
    ].join('\n')}`);
    const res = run(p.project, ['save', 'DH-1'], { as: CO });
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, `${note('Implementation Notes', [begin('SECTION:NOTES')])}task: refused: this write would move DH-1 from READY to REFINING; reopen it with reject or scope-change, or change the task\n`);
    assert.equal(ledgerTip(p.remote), before);
  });

  test('a line typed under the hint with BEGIN missing is named; adding BEGIN reads the text back once', () => {
    const p = fixtures.tasks(0);
    const id = newTask(p, 'Typed under hint');
    const S = 'SECTION:HB_SCOPE';
    write(p, id, without(file(p, id), begin(S)).replace(`${end(S)}`, `Typed scope.\n${end(S)}`));
    const first = run(p.project, ['save', id], { as: CO });
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stderr, note('Scope', [begin(S)]));
    assert.equal(parseTask(file(p, id)).sections.scope, '');
    write(p, id, file(p, id).replace(`Typed scope.\n${end(S)}`, `${begin(S)}\nTyped scope.\n${end(S)}`));
    const second = run(p.project, ['save', id], { as: CO });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stderr, '');
    assert.equal(parseTask(file(p, id)).sections.scope, 'Typed scope.');
    assert.equal(file(p, id).split(begin(S)).length - 1, 1, 'one BEGIN line');

    write(p, id, without(file(p, id), end(S)));
    const missingEnd = run(p.project, ['save', id], { as: CO });
    assert.equal(missingEnd.status, 0, missingEnd.stderr);
    assert.equal(missingEnd.stderr, note('Scope', [end(S)]));
    write(p, id, file(p, id).replace('Typed scope.\n', `Typed scope.\n${end(S)}\n`));
    const restored = run(p.project, ['save', id], { as: CO });
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(restored.stderr, '');
    assert.equal(parseTask(file(p, id)).sections.scope, 'Typed scope.');
    assert.equal(file(p, id).split(end(S)).length - 1, 1, 'one END line');
  });

  test('a complete file gets no note, and save --json prints the object it printed before, with its values', () => {
    const p = fixtures.tasks(1);
    const same = run(p.project, ['save', 'DH-1', '--json'], { as: CO });
    assert.equal(same.status, 0, same.stderr);
    assert.equal(same.stderr, '');
    assert.equal(same.stdout, `${JSON.stringify({ id: 'DH-1', version: null, ledger: ledgerTip(p.remote), unchanged: true }, null, 2)}\n`);
    write(p, 'DH-1', file(p, 'DH-1').replace('The change.', 'The wider change.'));
    const changed = run(p.project, ['save', 'DH-1', '--json'], { as: CO });
    assert.equal(changed.status, 0, changed.stderr);
    assert.equal(changed.stderr, '');
    assert.equal(changed.stdout, `${JSON.stringify({ id: 'DH-1', version: taskVersion(parseTask(file(p, 'DH-1'))), ledger: ledgerTip(p.remote), unchanged: false }, null, 2)}\n`);
  });

  // A `## ` line inside a complete section's text is text: the markers are all there, so the file gets no note.
  test('a heading inside a complete section text gets no note, and reads back with its text', () => {
    const p = fixtures.tasks(1);
    write(p, 'DH-1', file(p, 'DH-1').replace(`${begin('SECTION:DESCRIPTION')}\n`, `${begin('SECTION:DESCRIPTION')}\n## Scope\n\nA heading inside the description.\n`));
    const res = run(p.project, ['save', 'DH-1', '--json'], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    assert.match(parseTask(file(p, 'DH-1')).sections.description, /^## Scope$/m);
  });
});

// Acceptance remains the source of the saved task view.
test('a save of an accepted task whose ticks and record were altered restores both, byte for byte', () => {
  const p = fixtures.at('ACCEPTANCE');
  task(p.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: 'human:robert' });
  const onLedger = () => git(p.remote, 'show', `hb/backlog:tasks/${path.basename(taskPath(p.project, 'DH-1'))}`);
  const accepted = onLedger();
  const altered = file(p, 'DH-1').replace(/^- \[x\]/gm, '- [ ]')
    .replace(/(<!-- SECTION:FINAL_SUMMARY:BEGIN -->)[\s\S]*?(<!-- SECTION:FINAL_SUMMARY:END -->)/, '$1\nNone yet.\n$2');
  assert.notEqual(altered, accepted);
  write(p, 'DH-1', altered);
  const res = run(p.project, ['save', 'DH-1', '--json'], { as: CO });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, "note: DH-1: the ticks and Final Summary record were set from the owner's acceptance in the ledger, not as saved\n");
  assert.equal(onLedger(), accepted);
});
