// DH-1501: tests that start the UI exercise every view through src/ui.mjs or the startUi helper and import no view
// module, so the changed tier selects them when a src/ui-*.mjs view module changes, and not for their UI start alone.
// DH-1703, DH-2840: a changed page, README or skill starts none of the nine files that test a program and once read one of
// them; the light files of test/scan/ hold those cases, and a change to the program still starts the file that tests it.
// DH-1777, DH-2664: a change to a shipped workflow file selects the workflow description tests, the guide size test included.
// DH-1854: a change to a guide page or the guide index selects the opening-summary rule's test.
// DH-1661: a change to a view module alone selects test/ui-drawn.test.mjs, the drawn-page check.
// DH-1949: a change to one hb ui source file selects the ui guard tests, and the hb-testing skill states the rule.
// DH-2656: a change to the website, to docs/site, to its publishing workflow, to the README, whose start message the page
// repeats, or to the app's Dark theme and its photo, which the page wears, selects test/site.test.mjs.
// DH-2745: a change to a guide page, document, policy or skill selects none of the seven files with slow setup for its text alone.
// DH-2654: a change to a model set selects the tests that read the shipped sets, those that read one set by name included.
// DH-2841: a changed help text starts test/command-help.test.mjs, which holds the cases that read the help, and none of the
// seven slow files they came from.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { changedSelection } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

// One git repository for the file: a UI entry, a view module, a test that imports the entry, one that calls the start
// helper, one that imports the view module and an unrelated source module with its own test.
const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ui-start-'));
const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
write('src/ui.mjs', "import './ui-decisions.mjs';\nexport const openUi = () => 1;\n");
write('src/ui-decisions.mjs', 'export const decisions = 1;\n');
write('src/other.mjs', 'export const other = 1;\n');
write('test/ui-page-helpers.mjs', "import { openUi } from '../src/ui.mjs';\nexport const startUi = () => openUi();\n");
write('test/ui-entry.test.mjs', "import { openUi } from '../src/ui.mjs';\nopenUi();\n");
write('test/ui-start.test.mjs', "import { startUi } from './ui-page-helpers.mjs';\nstartUi(null, [], {});\n");
write('test/ui-decisions.test.mjs', "import { decisions } from '../src/ui-decisions.mjs';\n");
write('test/other.test.mjs', "import { other } from '../src/other.mjs';\n");
const counter = 'components/workflows/.shared/test-writes.cjs';
const counterTest = 'test/dh-1244-check-writes.test.mjs';
write(counter, 'module.exports = 1;\n');
write(counterTest, `import writes from '../${counter}';\n`);
// Documents the copied-documents rule reads, one it does not, and the rule's test.
for (const doc of ['README.md', 'docs/guide.md', 'docs/guide/local-remote.md', 'docs/costs.md']) write(doc, '# doc\n');
write('test/guide-index.test.mjs', '\n');
// The website, its check, its publishing workflow, the app's colours and photo that the page repeats, and their test.
const SITE = ['site/index.html', 'docs/site/check.py', '.github/workflows/pages.yml', 'src/ui-shell.mjs', 'src/ui-assets/trails-dark.webp'];
for (const file of [...SITE, 'test/site.test.mjs']) write(file, '\n');
// A shipped workflow file, another file in its folder, and the workflow description tests.
write('components/workflows/demo/demo.yaml', 'name: demo\n');
write('components/workflows/demo/notes.md', '# notes\n');
write('test/workflow-about-shipped.test.mjs', '\n');
write('test/workflow-about.test.mjs', '\n');
write('test/dh-29-guide.test.mjs', '\n');
// A 3D world with its two tests, what every world stands on, and one of the tests that read all of it.
for (const file of ['worlds/popup/index.js', 'stage/kit/ease.js', 'sample.js']) write(`components/fun-worlds/${file}`, '\n');
for (const name of ['fun-world-popup', 'fun-world-popup-drawn', 'fun-stage-kit']) write(`test/${name}.test.mjs`, '\n');
write('components/backlog/task.mjs', '\n');
write('components/backlog/lib/cache.mjs', '\n');
write('test/backlog-overlap.test.mjs', '\n');
// DH-2745: the seven test files with slow setup, the texts whose rules named them, and the two workflows they still test.
const SLOW = ['check-setup', 'dh-51-brief', 'groom-rounds', 'hornbook-workflow-names', 'next-step', 'shipped-pins', 'spend-limits']
  .map((name) => `test/${name}.test.mjs`);
const TEXTS = ['docs/guide/local-remote.md', 'docs/guide.md', 'docs/readme-reference.md', 'docs/workflows.md', 'docs/capabilities.md',
  'docs/agent-guide.md', 'docs/coordinator-rules.md', 'docs/cold-start.md', 'components/policy/policy.md',
  ...['hb-coordinator/SKILL', 'hb-owner/SKILL', 'hb-implementer/SKILL', 'hb-po/SKILL', 'hb-delivery/SKILL', 'hb-delivery/coordinator-playbook']
    .map((name) => `components/delivery/skills/${name}.md`)];
const workflowFile = (name) => `components/workflows/${name}/${name}.yaml`;
for (const file of [...SLOW, ...TEXTS, workflowFile('hornbook-groom'), workflowFile('hornbook-task')]) write(file, '\n');
// DH-2840: the nine files that test a program, the light files that hold their cases about pages, and the programs.
const PROGRAM_TESTS = ['backlog-documents', 'backlog-landed', 'backlog-settings-owner', 'backlog-skeleton', 'dh-509-workflow-skill-component',
  'dh-787-required-fields', 'no-harness-guidance', 'platform-support', 'suggestions'].map((name) => `test/${name}.test.mjs`);
const LIGHT = ['test/scan/backlog-texts.test.mjs', 'test/scan/setup-texts.test.mjs'];
const PROGRAMS = {
  'components/backlog/commands/delivery.mjs': 'backlog-landed',
  'components/backlog/commands/editing.mjs': 'backlog-skeleton',
  'components/backlog/commands/grooming.mjs': 'dh-787-required-fields',
  'components/backlog/commands/setup.mjs': 'backlog-documents backlog-settings-owner',
  'src/brief.mjs': 'no-harness-guidance',
  'bin/hb-main.mjs': 'no-harness-guidance',
  'src/edit.mjs': 'dh-509-workflow-skill-component',
};
for (const file of [...PROGRAM_TESTS, ...LIGHT, ...Object.keys(PROGRAMS), 'components/delivery/skills/hb-batch/SKILL.md', 'components/delivery/skills/hb-delivery/backlog.md']) write(file, '\n');
// DH-2654: two model sets, one of them read by name, and the tests that read the shipped sets.
const SETS = ['model-sets/mix.yaml', 'model-sets/new-set.yaml'];
const SET_READERS = ['deepseek', 'dh-785-init-model-set', 'metrics-cohorts', 'model-set-sonnet', 'model-sets', 'models', 'skill-text']
  .map((name) => `test/${name}.test.mjs`);
for (const file of [...SETS, ...SET_READERS]) write(file, '\n');
// DH-2841: the help texts, the seven files whose cases read them before, and the light file that holds those cases now.
const HELP_READERS = ['delivery-entry', 'next-step', 'person-name', 'promote', 'release-command', 'run-message', 'run-settled-check']
  .map((name) => `test/${name}.test.mjs`);
const HELP_CASES = 'test/command-help.test.mjs';
for (const file of [...HELP_READERS, HELP_CASES, 'src/help-text.mjs']) write(file, '\n');
// DH-2859: the update report, whose program another test starts, and that test.
for (const file of ['src/diff.mjs', 'test/diff.test.mjs', 'test/harness.test.mjs']) write(file, '\n');
// DH-3103: the answer to a mistyped command, which another test reaches only by starting hb.
for (const file of ['src/wrong-turns.mjs', 'test/wrong-turns.test.mjs', 'test/doctor-repair-ends.test.mjs']) write(file, '\n');
// DH-2882: a page of the panel's manual with the tests that read it, and the two modules the trial driver test reaches by path.
const MANUAL_READERS = ['guide-links', 'ui-help-entry', 'ui-manual-measures', 'ui-manual-work', 'ui-manual'].map((name) => `test/${name}.test.mjs`);
for (const file of ['docs/guide/manual/tasks.md', ...MANUAL_READERS, 'src/build.mjs', 'src/manifest.mjs', 'test/trial-driver.test.mjs']) write(file, '\n');
// Two unrelated tests keep the three UI tests within the two-thirds cap.
write('test/pad-a.test.mjs', '\n');
write('test/pad-b.test.mjs', '\n');
git(dir, 'init', '-q');
git(dir, 'add', '-A');
git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
const base = git(dir, 'rev-parse', 'HEAD');
const change = (name, text, message) => {
  git(dir, 'checkout', '-q', base);
  write(name, text);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', message);
};

test('a view module change selects the tests that start the UI, within the cap', () => {
  change('src/ui-decisions.mjs', 'export const decisions = 2;\n', 'change a view module');
  const selection = changedSelection(base, dir);
  assert.deepEqual(selection.files, ['test/ui-decisions.test.mjs', 'test/ui-entry.test.mjs', 'test/ui-start.test.mjs']);
  assert.equal(selection.capped, false);
});

test('a changed update report selects the test that starts hb diff', () => {
  change('src/diff.mjs', '// changed\n', 'change the update report');
  assert.deepEqual(changedSelection(base, dir).files, ['test/diff.test.mjs', 'test/harness.test.mjs']);
});

test('a changed answer to a mistyped command selects the test that follows what hb doctor prints', () => {
  change('src/wrong-turns.mjs', '// changed\n', 'change the answer to a mistyped command');
  assert.deepEqual(changedSelection(base, dir).files, ['test/doctor-repair-ends.test.mjs', 'test/wrong-turns.test.mjs']);
});

test('a changed page of the panel manual selects the tests that read the manual pages', () => {
  change('docs/guide/manual/tasks.md', '# changed\n', 'change a manual page');
  assert.deepEqual(changedSelection(base, dir).files, MANUAL_READERS);
});

test('a changed 3D world selects both of its tests, and the stage or the sample facts only the one without a browser', () => {
  const [kit, plain, drawn] = ['fun-stage-kit', 'fun-world-popup', 'fun-world-popup-drawn'].map((name) => `test/${name}.test.mjs`);
  change('components/fun-worlds/worlds/popup/index.js', '// changed\n', 'change a world');
  assert.deepEqual(changedSelection(base, dir).files, [kit, drawn, plain].sort());
  for (const file of ['stage/kit/ease.js', 'sample.js']) {
    change(`components/fun-worlds/${file}`, '// changed\n', `change ${file}`);
    assert.deepEqual(changedSelection(base, dir).files, [kit, plain], file);
  }
});

test('a changed release build or project setup reader selects the trial driver test', () => {
  for (const file of ['src/build.mjs', 'src/manifest.mjs']) {
    change(file, '// changed\n', `change ${file}`);
    assert.deepEqual(changedSelection(base, dir).files, ['test/trial-driver.test.mjs'], file);
  }
});

test('a change outside the UI modules does not select a test for its UI start alone', () => {
  change('src/other.mjs', 'export const other = 2;\n', 'change another module');
  assert.deepEqual(changedSelection(base, dir).files, ['test/other.test.mjs']);
});

test('a changed page, README or skill starts none of the nine files that test a program, only the light files with their cases', () => {
  const started = {};
  for (const text of ['README.md', ...TEXTS, 'components/delivery/skills/hb-batch/SKILL.md', 'components/delivery/skills/hb-delivery/backlog.md']) {
    change(text, '# changed\n', `change ${text}`);
    const { union } = changedSelection(base, dir);
    for (const file of LIGHT) assert.ok(union.includes(file), `${text}: ${file}`);
    const found = union.filter((file) => PROGRAM_TESTS.includes(file));
    if (found.length) started[text] = found;
  }
  assert.deepEqual(started, {});
});

test('a changed program starts the file of the nine that tests it', () => {
  for (const [program, names] of Object.entries(PROGRAMS)) {
    change(program, '// changed\n', `change ${program}`);
    const { files } = changedSelection(base, dir);
    for (const name of names.split(' ')) assert.ok(files.includes(`test/${name}.test.mjs`), `${program}: ${name}`);
  }
});

test('a changed help text starts none of the seven slow files that once read it, only the light file with their cases', () => {
  change('src/help-text.mjs', '// changed\n', 'change a help text');
  const { union } = changedSelection(base, dir);
  assert.deepEqual(union.filter((file) => HELP_READERS.includes(file)), [], 'a changed help text starts slow files');
  assert.ok(union.includes(HELP_CASES), HELP_CASES);
});

test('a change to a document the copied-documents rule does not read does not select its test', () => {
  change('docs/costs.md', '# changed\n', 'change docs/costs.md');
  assert.ok(!changedSelection(base, dir).files.includes('test/backlog-documents.test.mjs'));
});

test('a change to the website, its check, its publishing workflow, the README or the look of the app selects the site test', () => {
  for (const file of [...SITE, 'README.md']) {
    change(file, '# changed\n', `change ${file}`);
    assert.ok(changedSelection(base, dir).files.includes('test/site.test.mjs'), file);
  }
});

test('a change to a guide page or the guide index selects the opening-summary rule test', () => {
  for (const doc of ['docs/guide/local-remote.md', 'docs/guide.md']) {
    change(doc, '# changed\n', `change ${doc}`);
    assert.ok(changedSelection(base, dir).files.includes('test/guide-index.test.mjs'), doc);
  }
});

test('a changed text selects no test file with slow setup for its text alone', () => {
  const slow = {};
  for (const text of TEXTS) {
    change(text, '# changed\n', `change ${text}`);
    const found = changedSelection(base, dir).files.filter((file) => SLOW.includes(file));
    if (found.length) slow[text] = found;
  }
  assert.deepEqual(slow, {});
});

test('a changed workflow still selects the slow file that tests it', () => {
  for (const [name, file] of [['hornbook-groom', 'test/groom-rounds.test.mjs'], ['hornbook-task', 'test/check-setup.test.mjs']]) {
    change(workflowFile(name), `name: ${name}\n`, `change ${name}`);
    assert.ok(changedSelection(base, dir).files.includes(file), file);
  }
});

test('a change to a model set selects the tests that read the sets', () => {
  for (const set of SETS) {
    change(set, 'default: codex/some-model\n', `change ${set}`);
    assert.deepEqual(changedSelection(base, dir).files, SET_READERS, set);
  }
});

const ABOUT_TESTS = ['test/dh-29-guide.test.mjs', 'test/workflow-about-shipped.test.mjs', 'test/workflow-about.test.mjs'];

for (const action of ['modify', 'move', 'remove']) {
  test(`${action} the disk-write counter selects its test with or without a quick pass`, () => {
    git(dir, 'checkout', '-q', base);
    if (action === 'modify') write(counter, 'module.exports = 2;\n');
    if (action === 'move') git(dir, 'mv', counter, 'moved.cjs');
    if (action === 'remove') git(dir, 'rm', '-q', counter);
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', action);
    for (const proof of [null, git(dir, 'rev-parse', 'HEAD^{tree}')]) {
      const selection = changedSelection(base, dir, proof);
      assert.equal(selection.skippedQuick, Boolean(proof));
      assert.ok(selection.files.includes(counterTest), counterTest);
    }
  });
}

test('a change to the task script or its library selects the backlog overlap test, one outside the backlog does not', () => {
  const overlap = 'test/backlog-overlap.test.mjs';
  change('components/backlog/task.mjs', '// changed\n', 'change the task script');
  assert.ok(changedSelection(base, dir).files.includes(overlap));
  change('components/backlog/lib/cache.mjs', '// changed\n', 'change the backlog cache');
  assert.ok(changedSelection(base, dir).files.includes(overlap));
  change('src/other.mjs', '// changed\n', 'change a module outside the backlog');
  assert.ok(!changedSelection(base, dir).files.includes(overlap));
});

test('a change to a shipped workflow file selects the workflow description tests', () => {
  change('components/workflows/demo/demo.yaml', 'name: demo\ndescription: changed\n', 'change a shipped workflow');
  const { files } = changedSelection(base, dir);
  for (const file of ABOUT_TESTS) assert.ok(files.includes(file), file);
});

test('a change to another file beside a shipped workflow does not select the workflow description tests', () => {
  change('components/workflows/demo/notes.md', '# changed\n', 'change a file beside a workflow');
  const { files } = changedSelection(base, dir);
  for (const file of ABOUT_TESTS) assert.ok(!files.includes(file), file);
});

// DH-1661: the drawn-page check reaches verify through the changed tier: a commit that changes only a view module selects
// the real test/ui-drawn.test.mjs, copied into a repository of its own beside the UI entry and the view module.
test('a change to a view module alone selects the drawn-page check', () => {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'ui-drawn-'));
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  };
  put('src/ui.mjs', "import './ui-board.mjs';\nexport const openUi = () => 1;\n");
  put('src/ui-board.mjs', 'export const board = 1;\n');
  put('test/ui-drawn.test.mjs', fs.readFileSync(path.join(import.meta.dirname, 'ui-drawn.test.mjs'), 'utf8'));
  for (const pad of ['a', 'b', 'c']) put(`test/pad-${pad}.test.mjs`, '\n');
  const commit = (message) => git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', message);
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  commit('base');
  const start = git(repo, 'rev-parse', 'HEAD');
  put('src/ui-board.mjs', 'export const board = 2;\n');
  commit('change the board');
  const selection = changedSelection(start, repo);
  assert.deepEqual(selection.files, ['test/ui-drawn.test.mjs']);
  assert.equal(selection.capped, false);
});

// DH-1949: the ui guard tests read every src/ui-*.mjs file through a folder walk or the view registry, import none of the
// changed view modules directly, and still run when one view module alone changes.
const GUARDS = ['test/ui-shared-parts.test.mjs', 'test/ui-theme.test.mjs', 'test/ui-view-styles.test.mjs'];
test('a change to one hb ui source file alone selects the tests that guard every ui file', () => {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'ui-guards-'));
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  };
  put('src/ui-run-row.mjs', 'export const runRow = 1;\n');
  put('src/ui-views.mjs', "import { runRow } from './ui-run-row.mjs';\nexport const REGISTERED = [runRow];\n");
  put('test/ui-view-styles.test.mjs', "import { REGISTERED } from '../src/ui-views.mjs';\n");
  put('test/ui-theme.test.mjs', "import fs from 'node:fs';\nfs.readdirSync('src').filter((f) => /^ui-.*\\.mjs$/.test(f));\n");
  put('test/ui-shared-parts.test.mjs', "import fs from 'node:fs';\nfs.readdirSync('src').filter((f) => /^ui-.*\\.mjs$/.test(f));\n");
  for (const pad of ['a', 'b', 'c']) put(`test/pad-${pad}.test.mjs`, '\n');
  const commit = (message) => git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', message);
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  commit('base');
  const start = git(repo, 'rev-parse', 'HEAD');
  put('src/ui-run-row.mjs', 'export const runRow = 2;\n');
  commit('change the run row');
  const selection = changedSelection(start, repo);
  assert.deepEqual(selection.files, GUARDS);
  assert.equal(selection.capped, false);
});

test('the shipped testing guidance says a guard test that reads every file of a kind runs in the changed tier', () => {
  const skill = fs.readFileSync(path.join(import.meta.dirname, '../components/delivery/skills/hb-testing/SKILL.md'), 'utf8');
  const lines = skill.split('\n').filter((line) => line.startsWith('- '));
  assert.ok(lines.some((line) => /guard test that reads every file of a kind runs in the changed tier whenever a file of that kind changes/.test(line)),
    'one hb-testing bullet states the guard-test rule');
});

// DH-2940, DH-3103: the files that stopped a landing because no build had run them run however full the time budget is, and
// their time takes no room from the others: with room for 17 s the 13 s file still runs beside them.
test('a file that once stopped a landing is never left out, and the others are left out as before', () => {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'never-left-out-'));
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  };
  const [mid, dear, pad] = ['mid', 'dear', 'pad-a'].map((name) => `test/${name}.test.mjs`);
  const listed = { 'dh-2294-brief-ended-tasks': 12, 'dh-51-brief': 44, 'doctor-repair-ends': 36, 'trial-driver': 16, 'ui-page': 57 };
  const always = Object.fromEntries(Object.entries(listed).map(([name, seconds]) => [`test/${name}.test.mjs`, seconds]));
  put('src/mod.mjs', 'export const mod = 1;\n');
  for (const file of [...Object.keys(always), mid, dear]) put(file, "import { mod } from '../src/mod.mjs';\n");
  for (const name of ['a', 'b', 'c', 'd']) put(`test/pad-${name}.test.mjs`, '\n');
  const commit = (message) => git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', message);
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  commit('base');
  const start = git(repo, 'rev-parse', 'HEAD');
  put('src/mod.mjs', 'export const mod = 2;\n');
  commit('change the module');
  for (const [padSeconds, left] of [[0, [dear, mid]], [310, [dear]]]) {
    put('test/test-seconds.json', JSON.stringify({ ...always, [mid]: 13, [dear]: 20, [pad]: padSeconds }));
    const selection = changedSelection(start, repo, null, true);
    assert.deepEqual(selection.leftOut.map((x) => x.file), left, `${padSeconds} s of other tests`);
    assert.deepEqual(selection.files, [...Object.keys(always), dear, mid].filter((file) => !left.includes(file)).sort());
  }
});
