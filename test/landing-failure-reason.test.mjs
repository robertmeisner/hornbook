// DH-2977: a landing whose check failed says which test case failed and what it said, on its page and in hb lane status.
// One real lane check per output format, on a fixture lane of DH-1 and DH-2; the page is WORKFLOWS_VIEW's route called in
// process. The check prints the file REASON_OUTPUT names, so a case needs only another recorded output.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneDrop, lanePrep, laneStatus } from '../src/lane.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { fixture } from './lane-fixture.mjs';
import { sealRelease } from './release-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';
// A file every commit of the lane holds; the fake singleTest takes it as its test file.
const FILE = 'app.mjs';

// Recorded from node --test (Node 24, spec reporter), shortened, with this lane's file names.
const NODE = `✔ workflow copies fetch and push only inside their own roots (338.109627ms)
✖ all project Git pushes use the workflow push guard (64.694631ms)
ℹ tests 2
ℹ fail 2

✖ failing tests:

test at test/other.test.mjs:9:1
✖ a case of another file (1.5ms)
  Error: not this one
      at TestContext.<anonymous> (file:///tmp/wt/test/other.test.mjs:9:10)

test at ${FILE}:274:1
✖ all project Git pushes use the workflow push guard (64.694631ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  + actual - expected
  
  + [
  +   'src/dh-2/DH-2.txt'
  + ]
  - []
  
      at TestContext.<anonymous> (file:///tmp/wt/${FILE}:291:10)
      at Test.run (node:internal/test_runner/test:1432:25) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    operator: 'deepStrictEqual'
  }
`;
// Recorded from node --test on a file that cannot start: its error stands above the report.
const CRASH = `node:internal/modules/esm/resolve:272
    throw new ERR_MODULE_NOT_FOUND(
          ^

Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/tmp/wt/src/dh-2/gone.mjs' imported from /tmp/wt/${FILE}
    at finalizeResolution (node:internal/modules/esm/resolve:272:11)

Node.js v24.24.0
✖ ${FILE} (65.516515ms)

✖ failing tests:

test at ${FILE}:1:1
✖ ${FILE} (65.516515ms)
  'test failed'
`;
// Recorded from node --test --test-reporter=tap, with a message of 500 lines and markup in it.
const TAP = `TAP version 13
# Subtest: outer
    # Subtest: inner <b>case</b>
    not ok 1 - inner <b>case</b>
      ---
      duration_ms: 3.191986
      failureType: 'testCodeFailure'
      error: |-
        said <img src=x onerror=alert(1)> in src/dh-2/DH-2.txt
${Array.from({ length: 500 }, (_, i) => `        line ${i + 1}`).join('\n')}
      code: 'ERR_ASSERTION'
      ...
    1..1
not ok 1 - outer
  ---
  error: '1 subtest failed'
  ...
1..1
`;
// A check in no known format, coloured, with a progress bar's carriage returns: its last lines are kept.
const PLAIN = `${Array.from({ length: 50 }, (_, i) => `compiling part ${i + 1}`).join('\r')}
\u001b[31msrc/dh-2/DH-2.txt:3 the total <b>17</b> is not 18\u001b[0m
\u0007stopped with 1 problem
`;

// The lane of DH-1 and DH-2; `single` gives the release a singleTest, so the failed file is bisected to DH-2's merge.
function lane() {
  const p = fixture(), rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  const script = path.join(rel, 'fails.cjs'), output = path.join(p.root, 'output.txt');
  fs.writeFileSync(script, `const fs = require('fs');
const alone = process.argv[2] === 'alone', fail = !alone || fs.existsSync('src/dh-2/DH-2.txt');
const ids = alone ? [process.argv[3]] : [${JSON.stringify(FILE)}, ...(process.env.REASON_ALSO ? [process.env.REASON_ALSO] : [])];
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify(ids.map((id) => ({ id, status: fail ? 'failed' : 'passed' }))));
if (fail) process.stdout.write(alone || !fs.existsSync(${JSON.stringify(path.join(shared, 'check-tiers.json'))}) ? fs.readFileSync(${JSON.stringify(output)}, 'utf8') : 'stopped early\\n');
process.exitCode = fail ? 1 : 0;
`);
  const command = { test: `"${process.execPath}" "${script}"`.replaceAll('\\', '/') };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(command));
  sealRelease(rel);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const tiers = path.join(shared, 'check-tiers.json');
  const check = (text, single) => {
    fs.writeFileSync(output, text);
    if (single) fs.writeFileSync(tiers, JSON.stringify({ quick: command, full: command, singleTest: [process.execPath, script, 'alone', '{test}'] }));
    else fs.rmSync(tiers, { force: true });
    sealRelease(rel);
    const checked = laneCheck(p.project);
    assert.equal(checked.ok, false, checked.lines.join('\n'));
    return checked;
  };
  return { p, id: prep.lane, check };
}
const current = (p) => path.join(p.project, '.harness/integration/lane/current.json');
const reasonOf = (p) => JSON.parse(fs.readFileSync(current(p), 'utf8')).result.failedReason;
const page = (p, id) => WORKFLOWS_VIEW.route({
  project: { key: 'shop', name: 'shop', ledger: 'abc', dir: p.project }, parts: ['p', 'shop', 'workflows', 'landing', id],
  query: new URLSearchParams(), ctx: { now: Date.now(), ownRuns: async () => ({ runs: [] }) }, read: async () => ({ history: [], findings: [] }),
});
const text = (html) => html.replace(/<[^>]+>/g, ' ').replaceAll('&#39;', "'").replace(/\s+/g, ' ');
const row = (html, task) => text(html.match(/<li class="ld-task[\s\S]*?<\/li>/g).find((li) => li.includes(`/task/${task}"`)));

test('a failed node test: its case, what it said and the task to take out', async () => {
  const { p, id, check } = lane();
  const checked = check(NODE, true);
  assert.deepEqual(checked.suspects, ['DH-2'], checked.lines.join('\n'));
  const html = await page(p, id), shown = text(html);
  assert.match(shown, /Failed case all project Git pushes use the workflow push guard What it said AssertionError/, shown);
  assert.ok(shown.includes('Expected values to be strictly deep-equal:') && shown.includes("+ 'src/dh-2/DH-2.txt'"), shown);
  assert.doesNotMatch(shown, /not this one|generatedMessage|node:internal/, 'neither another file nor the stack');
  // The place of the full output is the log of the file run alone, which holds the message.
  const { output } = reasonOf(p);
  assert.ok(html.includes(`<code>${output}</code>`), shown);
  assert.equal(fs.readFileSync(path.join(p.project, output), 'utf8'), NODE);
  assert.ok(html.includes('<code>hb lane split DH-2</code>'), shown);
  assert.match(row(html, 'DH-2'), /failed test points to it/);
  assert.doesNotMatch(row(html, 'DH-1'), /failed test/);

  const { lines, next } = laneStatus(p.project), at = lines.indexOf('failed case: all project Git pushes use the workflow push guard');
  assert.ok(at > 0, lines.join('\n'));
  assert.match(lines[at + 1], /^ {2}AssertionError .*Expected values to be strictly deep-equal:/);
  assert.match(next, /^hb lane split DH-2 /);
  assert.equal(lines.at(-1), `next: ${next}`);
  assert.ok(lines.length - 1 - at <= 6, 'a few lines only');
  assert.ok(lines.slice(at).includes(`  full output: ${output}`), lines.join('\n'));

  // A file that cannot start has no message of its own: the error above the report is shown.
  check(CRASH, true);
  assert.match(text(await page(p, id)), /Failed case app\.mjs What it said Error \[ERR_MODULE_NOT_FOUND\]: Cannot find module/);

  // Both stay once the lane is closed.
  assert.equal(laneDrop(p.project).ok, true);
  const closed = await page(p, id);
  assert.match(text(closed), /Failed case app\.mjs What it said/);
  assert.match(row(closed, 'DH-2'), /failed test points to it/);
  assert.ok(laneStatus(p.project).lines.includes('failed case: app.mjs'));
});

// DH-3142: with two such files, hb lane status names both with their outputs and says which one the task was searched for.
test('hb lane status names every file that failed alone too', async (t) => {
  const { p, id, check } = lane();
  process.env.REASON_ALSO = 'other.mjs';
  t.after(() => { delete process.env.REASON_ALSO; });
  const { broken } = check(NODE, true), { lines } = laneStatus(p.project);
  assert.deepEqual([broken.files.map((x) => x.file), broken.searched], [[FILE, 'other.mjs'], FILE], lines.join('\n'));
  for (const { file, output } of broken.files) assert.ok(lines.includes(`  failed test file: ${file} (output ${output})`), lines.join('\n'));
  assert.ok(lines.includes(`  the guilty task was searched for ${FILE} only; the other files are not shown to be its fault`), lines.join('\n'));
  assert.match(text(await page(p, id)), /Failed tests app\.mjs Points to DH-2 other\.mjs/);
});

test('other formats: a long message is cut and folded, and nothing of the output is markup', async () => {
  const { p, id, check } = lane();
  const checked = check(TAP, false);
  assert.deepEqual(checked.suspects, ['DH-2'], checked.lines.join('\n'));
  const reason = reasonOf(p);
  assert.equal(reason.case, 'inner <b>case</b>');
  assert.ok(reason.message.split('\n').length <= 41 && reason.message.length <= 4100 && reason.message.endsWith('…'), reason.message);
  const long = await page(p, id), fold = long.indexOf('<details', long.indexOf('What it said'));
  assert.ok(fold > 0 && long.slice(0, fold).includes('line 1\n') && !long.slice(0, fold).includes('line 20'), 'short at first');
  assert.ok(long.slice(fold).includes('line 20') && !long.includes('line 499'), 'the rest, to the bound, behind the fold');
  assert.ok(long.includes('inner &lt;b&gt;case&lt;/b&gt;') && long.includes('&lt;img src=x'), long);
  assert.doesNotMatch(long, /<img src=x|<b>case/);
  // Only file names link the failure to DH-2, so the command and the row stay as they were.
  assert.match(text(long), /May point to DH-2/);
  assert.ok(long.includes('<code>hb lane split [&lt;task&gt;...]</code>'), text(long));
  assert.match(row(long, 'DH-2'), /DH-2 ?\s*merged cleanly $/);
  assert.match(laneStatus(p.project).next, /^hb lane split \[<task>\.\.\.\]/);

  check(PLAIN, false);
  const plain = reasonOf(p), html = await page(p, id);
  assert.equal(plain.case, null);
  assert.ok(plain.message.endsWith('src/dh-2/DH-2.txt:3 the total <b>17</b> is not 18\nstopped with 1 problem'), JSON.stringify(plain.message));
  assert.doesNotMatch(plain.message, /[^\P{Cc}\n]/u);
  assert.match(text(html), /Last output .*the total &lt;b&gt;17&lt;\/b&gt; is not 18 stopped with 1 problem/);
  const { lines } = laneStatus(p.project), at = lines.indexOf('last output of the failed check:');
  assert.ok(at > 0 && lines.slice(at).includes('  stopped with 1 problem'), lines.join('\n'));

  // A record from before keeps its page and its status.
  const old = JSON.parse(fs.readFileSync(current(p), 'utf8'));
  delete old.result.failedReason;
  fs.writeFileSync(current(p), JSON.stringify(old));
  const before = text(await page(p, id));
  assert.match(before, /Failed test Not named by the checks|Failed test app\.mjs/);
  assert.doesNotMatch(before, /Failed case|What it said|Last output|Full output/);
  assert.ok(laneStatus(p.project).lines.includes('checks: failed'));
  assert.doesNotMatch(laneStatus(p.project).lines.join('\n'), /failed case:|last output of/);
});
