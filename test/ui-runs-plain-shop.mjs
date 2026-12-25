// DH-2932: the page server of test/ui-runs-plain.test.mjs, on one synthetic project in scratch folders with a fixed clock:
// no network, no model and no real Archon. Not a test file.
import fs from 'node:fs';
import path from 'node:path';
import { statePath } from '../src/names.mjs';
import { setEnv } from './archon-homes-fixture.mjs';
import { refine, setup } from './backlog-helpers.mjs';
import { kept, png } from './ui-media-helpers.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { ID } from './ui-run-detail-helpers.mjs';
import { EventEmitter, MIN, T0, box, install, iso, optionsFor, output, pageUrl, runObject, writeJournal } from './ui-workflow-helpers.mjs';

// 80 letters and spaces, as long as a task's title may well be.
export const LONG_TITLE = 'Workflows gives the title of every task its room and says plainly how a run ends';
// 48 letters and spaces: one line of the title's column at 1440 px (DH-2937).
export const LINE_TITLE = 'Orders keep their number after you reload a page';
const TITLES = [LONG_TITLE, 'A landing says what to do about a check that stands still', LINE_TITLE];
// How long run 5 has been running.
export const NOW_MS = 49 * MIN + 40_000;
export const PICTURE = 'unit stood still for 900 s; it waited for: node child.mjs';
const DONE = { implement: 'completed', verify: 'completed', 'final-gate': 'completed' };
const FAILED = { implement: 'completed', verify: 'failed', 'final-gate': 'failed' };

// Where run `n` of the project keeps its artifacts: in an Archon workspace of the project, so its page may read them.
export const artifactsOf = (name, n) => path.join(process.env.ARCHON_HOME, 'hornbook-engines', '0.17.1', 'workspaces', 'o', name, 'artifacts', 'runs', ID(n));

// Run 1 has Results, 2 was given up while paused, 3 and 4 were blocked by a silent check whose picture lies in the run's
// own folder (3) or elsewhere (4), 5 runs now, for 49 min 40 s
// where the passed runs 1, 6 and 7 make 47 min usual. Landing `silent` waits on a silent check, `elsewhere` names a picture
// outside the project's run folders.
export async function shop(t) {
  const b = box('plain-drawn');
  setEnv(t, 'HB_HOME', path.join(b.root, 'home'));
  const project = setup(TITLES.length);
  TITLES.forEach((title, i) => refine(project.project, `DH-${i + 1}`, 'claude:coord', { title }));
  const dir = install(project);
  const put = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body)); return file; };
  const outside = put(path.join(b.root, 'elsewhere', 'unit.log.quiet.txt'), 'not for the page');
  const silent = (picture) => ({ verdict: 'blocked', recordExtra: { status: 'failed', nodes: FAILED, problems: ['gate verify is failed', ...Array.from({ length: 24 }, (_, i) => `the case number ${i + 1} of the orders page was not reached before the check stood still`)],
    failedChecks: [`check unit failed (log: ${picture.replace('.quiet.txt', '')}): stood still for 900 s; picture ${picture}`] } });
  const own = put(path.join(artifactsOf('drawn', 3), 'checks', 'unit.log.quiet.txt'), PICTURE);
  const runs = [
    { n: 1, task: 'DH-1', verdict: 'passed', recordExtra: { status: 'completed', nodes: DONE } },
    { n: 2, task: 'DH-2', verdict: 'paused', recordExtra: { status: 'paused', nodes: { implement: 'completed', verify: 'running' } } },
    { n: 3, task: 'DH-1', ...silent(own) },
    { n: 4, task: 'DH-3', ...silent(outside) },
    ...[6, 7].map((n) => ({ n, task: 'DH-2', verdict: 'passed', recordExtra: { status: 'completed', nodes: DONE } })),
  ];
  writeJournal(dir, b, [{ run: ID(5), task: 'DH-1' }, ...runs.map(({ n, recordExtra, ...r }) => {
    put(path.join(artifactsOf('drawn', n), 'run-record.json'), { run: ID(n), workflow: 'hornbook-task', verdict: r.verdict, startedAt: iso(-(n * 60 + 47) * MIN), completedAt: iso(-n * 60 * MIN), costUsd: 41.27, ...recordExtra });
    return { run: ID(n), at: iso(-n * 60 * MIN), usd: 41.27, rowTokens: 12345678, record: false, rowExtra: { artifacts: artifactsOf('drawn', n) }, ...r };
  })]);
  fs.appendFileSync(statePath(dir, 'runs.jsonl'), `${JSON.stringify({ run: ID(2), cancelLaunch: `l-${ID(2).slice(0, 6)}`, cancelledBy: 'human:pat', at: iso(-90 * MIN) })}\n`);
  kept({ dir }, 1, { 'after.png': png });
  const lane = (id, picture) => ({ v: 1, id, integration: 'main', remote: 'origin', base: 'b'.repeat(40), worktree: '/gone', at: iso(-300 * MIN), pushed: null, conflicts: [],
    steps: [{ task: 'DH-2', base: 'b'.repeat(40), reviewedHead: 'c'.repeat(40), merge: 'd'.repeat(40), how: 'merged', samePatch: true }],
    result: { head: 'd'.repeat(40), at: iso(-240 * MIN), checks: { unit: 'npm test' }, records: [{ id: 'unit', exitCode: null }], timedOut: { name: 'unit', seconds: 900, output: 'ok 1', quiet: { seconds: 900, picture } } } });
  const shot = put(statePath(dir, 'integration', 'host-checks', 'check-1', 'unit.quiet.txt'), PICTURE);
  put(statePath(dir, 'integration', 'lane', 'current.json'), lane('silent', path.relative(dir, shot)));
  put(statePath(dir, 'integration', 'lane', 'elsewhere', 'lane.json'), { ...lane('elsewhere', path.relative(dir, outside)), outcome: 'dropped', closed: iso(-200 * MIN) });
  const live = { ...runObject({ id: ID(5), status: 'running', origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, startedAt: -NOW_MS }), current_step_name: 'final-acceptance-gate' };
  const out = output();
  startUi(t, [dir], optionsFor(b, out, { signals: new EventEmitter(), version: null, extra: { now: () => new Date(T0), runRead: async () => ({ ...live, nodes: [] }), runList: async () => ({ runs: [structuredClone(live)] }) } }));
  return { url: await pageUrl(out), outside };
}
