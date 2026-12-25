// DH-2925: what an economy pump says it saves with each provider, the lower level it gives a small build, and the small
// open repairs of one file it names for joining.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { economyLines, repairGroups, savingLines } from '../src/economy-savings.mjs';
import { projectIo, pump } from '../src/pump.mjs';
import { ledgerTip, makeReady, refine, setup, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ACTOR = 'claude:coord';
const POOL = { total: 4, roles: { build: 2, refine: 1 } };
const CARRY = { codex: { idleSeconds: 240, contextTokens: 20000 } };
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text)); };

// A project whose active release builds on one provider at one level.
let n = 0;
function project({ provider = 'claude', level = 'high', build, pool = {}, lean, short = [], gate = '(manifest|economy)' } = {}) {
  const dir = path.join(TEST_TMP, `savings-${++n}`);
  const text = `name: hornbook-task\nprovider: ${provider}\nmodel: m\neffort: ${level}\nnodes:\n  - id: implement\n${build ? `    effort: ${build}\n    prompt: "x"` : '    loop:\n      prompt: "x"'}\n`;
  write(path.join(dir, 'hornbook.json'), { agentPool: { ...POOL, ...pool }, ...(lean && { leanPrompts: lean }) });
  write(path.join(dir, '.hornbook/active.json'), { release: 'rel-A', history: [] });
  write(path.join(dir, '.hornbook/releases/rel-A/release.json'), { id: 'rel-A', archon: { provider, model: 'm', effort: level }, shortSteps: { default: { 'hornbook-task': short } } });
  write(path.join(dir, '.hornbook/releases/rel-A/archon/hornbook/hornbook-task/hornbook-task.yaml'), text);
  write(path.join(dir, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), text);
  write(path.join(dir, '.archon/workflows/hornbook/.shared/gate.mjs'), gate);
  return dir;
}
// The three savings an economy pump of this project names, as { saving: words after it }.
const savings = (options) => Object.fromEntries(projectIo(project(options), ACTOR, POOL).economyLines().filter((l) => l.startsWith('economy saving, '))
  .map((l) => l.match(/^economy saving, ([^:]+): (.*)$/).slice(1)));

test('the start lines name every saving, and the reason for each one that is not in force', () => {
  const CLAUDE = 'not in force: builds run on Claude, whose conversation would load its instructions and whole history again and cost more than a fresh start';
  const LESS = 'in force: a build of a task of size S starts at medium instead of high, unless its card or its files ask for more; reviews keep their level';
  const NO_SHORT = 'not in force: hornbook.json names no step in leanPrompts';
  const NO_CARRY = process.platform === 'win32' ? 'not in force: the agent pool, which carries them, is not offered on Windows' : 'not in force: hornbook.json sets no agentPool.continue.codex';
  assert.deepEqual(savings({ provider: 'claude', pool: { continue: CARRY } }), { 'less thinking': LESS, 'carried conversations': CLAUDE, 'short prompts': NO_SHORT });
  assert.deepEqual(savings({ provider: 'codex' }), { 'less thinking': LESS, 'carried conversations': NO_CARRY, 'short prompts': NO_SHORT });
  assert.deepEqual(savings({ provider: 'pi' }), { 'less thinking': LESS, 'carried conversations': 'not in force: hb carries Codex conversations only, and builds run on pi', 'short prompts': NO_SHORT });
  if (process.platform !== 'win32') {
    assert.equal(savings({ provider: 'codex', pool: { continue: CARRY } })['carried conversations'],
      'in force: a build continues an idle Codex conversation of the same step, model and level, up to 240 seconds idle and 20000 tokens long');
  }
});

test('short prompts are in force for the steps the active release gave a short text', () => {
  assert.equal(savings({ lean: ['hornbook-task.implement'], short: ['implement'] })['short prompts'], 'in force: the short text goes to hornbook-task.implement');
  assert.match(savings({ lean: ['hornbook-task.implement'] })['short prompts'], /^not in force: the active release has no short text for the steps leanPrompts names; /);
});

test('less thinking says why no build starts lower', () => {
  const less = (options) => savings(options)['less thinking'];
  assert.match(less({ pool: { lessThinking: 'M' } }), /^in force: a build of a task of size S or M starts at medium instead of high/);
  assert.equal(less({ pool: { lessThinking: 'off' } }), 'not in force: agentPool.lessThinking is off');
  assert.equal(less({ level: 'low' }), 'not in force: the build is already at low, the lowest level');
  assert.equal(less({ build: 'medium' }), 'not in force: the model mapping gives the build step its own level, medium');
  assert.match(less({ gate: '(manifest)' }), /^not in force: the installed release cannot record economy as the source of a level; /);
  assert.match(less({ pool: { lessThinking: 'L' } }), /^not in force: agentPool\.lessThinking must be "S", "M" or "off"$/);
});

test('on Windows no conversation is carried, and small builds still start lower', () => {
  const [less, carried] = savingLines(project({ provider: 'codex', pool: { continue: CARRY } }), { level: 'high', build: 'high', provider: 'codex' }, 'win32');
  assert.match(less, /: in force: /);
  assert.equal(carried, 'economy saving, carried conversations: not in force: the agent pool, which carries them, is not offered on Windows');
});

// One pump cycle that finds nothing to do, with the lines of the project given.
async function startLines(dir, options) {
  const lines = [];
  const io = { max: () => 2, runs: () => [], recorded: () => new Map(), brief: () => ({ claims: [], next: [], delegations: [], settings: {}, decisions: [] }), refining: () => [],
    propose: () => ({ ids: [], free: 0 }), launches: () => ({ tasks: [], unnamed: [] }), poolWaiting: () => [], economyLines: projectIo(dir, ACTOR, POOL).economyLines };
  await pump(dir, ACTOR, { io, env: {}, once: true, lock: async () => async () => {}, say: (l) => lines.push(l), drift: () => null, ...options });
  return lines;
}

test('an economy pump says the savings right after its start line; another pump says none of them', async () => {
  const dir = project();
  const said = await startLines(dir, { economy: POOL });
  assert.match(said[0], /^pump started for 1 cycle \(economy: agent pool total 4, build 2, refine 1\)$/);
  assert.deepEqual(said.slice(1, 4).map((l) => l.split(':')[0]), ['economy saving, less thinking', 'economy saving, carried conversations', 'economy saving, short prompts']);
  assert.equal((await startLines(dir, {})).some((l) => l.includes('economy')), false);
});

test('three small open repairs of one file are named with one groom command, and nothing is written', () => {
  const { project: dir, remote } = setup(5);
  for (let i = 1; i <= 5; i++) refine(dir, `DH-${i}`, ACTOR, { path: 'src/shared.mjs' });
  makeReady(dir, 'DH-1');
  makeReady(dir, 'DH-3');
  task(dir, ['claim', 'DH-1'], { as: ACTOR });
  const tip = ledgerTip(remote);
  const said = projectIo(dir, ACTOR, POOL).economyLines('claude-subscription').filter((l) => l.startsWith('small repairs'));
  assert.equal(said.length, 1, said.join('\n'));
  assert.deepEqual([...new Set(said[0].match(/DH-\d+/g))], ['DH-2', 'DH-4', 'DH-5'], 'the claimed DH-1 and the approved DH-3 are not named');
  assert.deepEqual(said[0].match(/hb run hornbook-groom/g), ['hb run hornbook-groom']);
  assert.match(said[0], / hb run hornbook-groom 'Take the work of DH-4, DH-5 into this task: [^']*src\/shared\.mjs[^']*' --task DH-2 --as claude:coord --profile claude-subscription, /);
  assert.equal(ledgerTip(remote), tip);
});

test('paused, held, claimed, larger and parent tasks are not named, nor is a folder two tasks share', () => {
  const dir = project();
  fs.mkdirSync(path.join(dir, 'src'));
  const rows = [{ id: 'T-1' }, { id: 'T-2' }, { id: 'T-3', condition: 'PAUSED' }, { id: 'T-4', claimant: ACTOR }, { id: 'T-5', children: ['T-9'] }, { id: 'T-6', groomHold: { reason: 'wait' } }, { id: 'T-7' }, { id: 'T-8' }]
    .map((t, i) => ({ claimant: null, condition: null, children: [], ordinal: i, ...t }));
  const read = ([command, id]) => command === 'list' ? { tasks: rows }
    : { meta: { paths: id === 'T-8' ? ['src'] : ['a.md', 'src'] }, size: { class: id === 'T-7' ? 'M' : 'S' } };
  const said = economyLines(dir, ACTOR, undefined, { start: () => ({ level: 'high', build: 'high', provider: 'claude' }), read }).filter((l) => l.startsWith('small repairs'));
  assert.equal(said.length, 1, said.join('\n'));
  assert.deepEqual([...new Set(said[0].match(/T-\d/g))], ['T-1', 'T-2']);
  assert.ok(!said[0].includes('--profile'), said[0]);
});

test('at most three groups are named: most tasks first, then the oldest, each task once', () => {
  const tasks = [['A', 1, 'x', 'y'], ['B', 2, 'x'], ['C', 3, 'y', 'z'], ['D', 4, 'z'], ['E', 5, 'z'], ['F', 6, 'v'], ['G', 7, 'v'], ['H', 8, 'w'], ['I', 9, 'w'], ['J', 10, 'alone']]
    .map(([id, ordinal, ...files]) => ({ id, ordinal, files }));
  assert.deepEqual(repairGroups(tasks), [{ file: 'z', ids: ['C', 'D', 'E'] }, { file: 'x', ids: ['A', 'B'] }, { file: 'v', ids: ['F', 'G'] }]);
});

test('a backlog or release that cannot be read costs one line each, never the pump', () => {
  const fail = (words) => () => { throw new Error(`${words}\nmore`); };
  assert.deepEqual(economyLines(project(), ACTOR, undefined, { start: fail('no release'), read: fail('no ledger') }),
    ['economy: the savings in force cannot be read: no release', 'economy: the small repairs worth joining cannot be read: no ledger']);
});
