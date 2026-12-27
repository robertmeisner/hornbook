// DH-2743: a merge run that passes but whose landing hb refuses reads as Blocked in every run view of the page, and its
// task's VERIFY card names the check that stopped it. One real refused merge (test/integrate-helpers.mjs: a local
// origin, the stand-in Archon, a failing check) serves the file; the other states are changed copies of its integration
// journal. The page is started on that project. No network, no real Archon, no model call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture, integrate, journal, journalDir, journalFiles, refusal, useArchon } from './integrate-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { readyUrl, startUi } from './ui-page-helpers.mjs';
import { EventEmitter, box, install, optionsFor, output, page } from './ui-workflow-helpers.mjs';

const HOUR = 3600_000;
const LATER = '00000002-0000-4000-8000-000000000002';

// The refused merge, made once: the project, its run id, its integration journal and the run journal as hb left them.
let made;
const refused = () => made ??= (async () => {
  Object.assign(process.env, { HB_HEAVY_CHECKS: '0' });
  delete process.env.HB_TEST_RESULTS;
  const p = fixture({ hostCheck: 'node -e "process.exit(1)"' });
  useArchon(p);
  assert.equal(await refusal(integrate(p)), 'check-failed');
  // The page's own children run without the stand-in Archon's shim.
  delete process.env.NODE_OPTIONS;
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  const run = journalFiles(p)[0].replace('.json', '');
  const dir = install(p.project), landing = journal(p, run), file = statePath(dir, 'runs.jsonl');
  // The stand-in Archon gives a run no end time; a real one ends just before hb runs the checks. A merge started in the
  // foreground has no launch row, so the page finds its task elsewhere.
  const verdict = { ...JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1)), at: new Date(Date.parse(landing.at) - 60_000).toISOString() };
  assert.equal(verdict.verdict, 'passed', 'the run journal holds the merge run as passed');
  const rows = (list) => fs.writeFileSync(file, list.map((x) => `${JSON.stringify(x)}\n`).join(''));
  rows([verdict]);
  return { dir, run, landing, verdict, rows, put: (id, j) => fs.writeFileSync(path.join(journalDir(p), `${id}.json`), typeof j === 'string' ? j : JSON.stringify(j)) };
})();

// The page two hours after the check failed.
async function open(t, r) {
  const b = box('refused'), out = output();
  startUi(t, [r.dir], optionsFor(b, out, { signals: new EventEmitter(), port: 1, version: null, extra: { now: () => new Date(Date.parse(failedAt(r)) + 2 * HOUR + 60_000) } }));
  const url = await readyUrl(out);
  return (rel) => page(url, `/p/shop/${rel}`);
}
const failedAt = (r) => r.landing.hostChecks[0].timing.at;
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const rowOf = (body, run, mark = '') => body.split('<tr').find((x) => x.includes(mark) && x.includes(run))?.split('</tr>')[0] ?? '';
const cardOf = (body) => body.split('<li class="stage-card').find((x) => x.includes('data-key="VERIFY:DH-1"'))?.split('</li>')[0] ?? assert.fail('a VERIFY card for DH-1');
const why = (body) => text(/<dt>Why it stopped<\/dt><dd>([\s\S]*?)<\/dd>/.exec(body)?.[1] ?? '');

test('a refused merge reads as blocked with its reason in every run view', async (t) => {
  const r = await refused();
  const read = await open(t, r);
  const list = text(rowOf(await read('workflows'), r.run, 'data-run='));
  assert.match(list, /\bBlocked\b/, 'the run list');
  assert.doesNotMatch(list, /Passed/);
  const own = await read(`workflows/run/${r.run}`);
  assert.match(text(own.slice(own.indexOf('<h1'), own.indexOf('id="outcome"'))), /\bBlocked\b/, "the run's page");
  assert.match(why(own), /^check test exited 1\b/, "the run's page gives hb's own reason");
  const panel = await read('tasks?task=DH-1');
  const inPanel = text(panel.slice(panel.lastIndexOf('<', panel.indexOf(r.run))).slice(0, 1500));
  assert.match(inPanel, /\bBlocked\b/, "the task's panel");
  assert.doesNotMatch(inPanel, /Passed/);
  const attempt = text(rowOf(await read('workflows?ended=failed'), r.run, 'failed:shop:'));
  assert.match(attempt, /\bBlocked\b/, "the list of failed attempts");
  assert.match(attempt, /check test exited 1\b/, "and hb's own reason there");
});

test('the card of a task whose merge failed a check is not ready to land', async (t) => {
  const r = await refused();
  t.after(() => r.put(r.run, r.landing));
  const read = await open(t, r);
  const at = failedAt(r);
  const named = async (how) => {
    const card = cardOf(await read('tasks?layout=board'));
    assert.doesNotMatch(card, /ready to land/, how);
    assert.match(text(card), /not merged · check test failed 2h ago/, how);
    assert.ok(card.includes(`<time datetime="${at}"`), `the time the check failed: ${how}`);
    assert.ok(card.includes(`/workflows/run/${r.run}"`), `leads to the run: ${how}`);
  };
  await named('as refused');
  // An upgrade closes the refused merge: another code, message and time; the list of checks stays.
  const later = new Date(Date.parse(at) + HOUR).toISOString();
  const other = (code, message) => ({ ...r.landing, at: later, refusal: { ...r.landing.refusal, code, message, at: later } });
  r.put(r.run, other('closed', 'closed by hb upgrade at candidate, where it was refused [check-failed]; main was not changed and no receipt was written'));
  await named('closed by an upgrade');
  assert.match(why(await read(`workflows/run/${r.run}`)), /^check test exited 1\b.*closed by hb upgrade/, "the run's page still names the check");
  // The setup of the checks failed, so no check ran.
  r.put(r.run, { ...other('check-failed', 'setup npm ci exited 1'), hostChecks: [], hostSetup: { exitCode: 1, timedOut: false, cleanupConfirmed: true } });
  assert.match(text(cardOf(await read('tasks?layout=board'))), /not merged · the checks could not start 1h ago/);
  // Another refusal is no matter of a check: the run is still Blocked, the card stays as it was.
  r.put(r.run, { ...other('receipt-refused', 'the receipt was refused'), hostChecks: r.landing.hostChecks.map((c) => ({ ...c, exitCode: 0 })) });
  assert.doesNotMatch(cardOf(await read('tasks?layout=board')), /not merged/);
  assert.match(text(rowOf(await read('workflows'), r.run, 'data-run=')), /\bBlocked\b/);
  // Without a readable integration journal the run reads as the run journal has it.
  r.put(r.run, '{');
  assert.match(text(rowOf(await read('workflows'), r.run, 'data-run=')), /\bPassed\b/);
});

test('a later merge settles the refused one', async (t) => {
  const r = await refused();
  t.after(() => r.rows([r.verdict]));
  const at = new Date(Date.parse(failedAt(r)) + HOUR).toISOString();
  r.rows([r.verdict, { ...r.verdict, run: LATER, at }]);
  r.put(LATER, { ...r.landing, run: LATER, phase: 'done', refusal: null, at, hostChecks: [] });
  const read = await open(t, r);
  const attempt = text(rowOf(await read('workflows?ended=failed'), r.run, 'failed:shop:'));
  assert.match(attempt, /Passed later/, 'the list keeps the old attempt as settled');
  assert.match(text(rowOf(await read('workflows'), LATER, 'data-run=')), /\bPassed\b/, 'the new run');
  assert.doesNotMatch(cardOf(await read('tasks?layout=board')), /not merged/, 'the card has no mark of the refusal');
});
