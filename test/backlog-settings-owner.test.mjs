// DH-714: the owner (a person, an agent made the owner, or a ledger-wide owner delegate) changes every harness setting;
// the coordinator and PO defaults also list the shared files. An agent passes --channel and the commit names its basis.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, importCommits, ledgerTip, run, setup, task } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const message = (remote) => git(remote, 'log', '-1', '--format=%B', 'refs/heads/hb/backlog');
const hb = (remote) => JSON.parse(git(remote, 'show', 'refs/heads/hb/backlog:hb.json'));
const OWNER = 'claude:owner';

// One project with the coordinator and PO defaults named, a person's owner, then an agent made the owner.
function project() {
  const p = setup(1);
  task(p.project, ['role-default', 'coordinator=claude:coord', 'po=claude:po', 'implementer=pool:agents'], { as: 'human:robert', });
  task(p.project, ['role-default', `owner=${OWNER}`], { as: 'human:robert' });
  return p;
}

test('an agent that is the owner default sets parallel.max with --channel; the commit names the role and the channel', () => {
  const { project: pr, remote } = project();
  task(pr, ['set', 'parallel.max', '5', '--channel', 'chat: "run five at once"'], { as: OWNER });
  assert.equal(hb(remote).parallel.max, 5);
  assert.match(message(remote), /Set parallel\.max \(as the owner default; channel: chat: "run five at once"\)/);
});

test('a ledger-wide owner delegate sets parallel.max and pumpConfirm, and the commit names the delegation receipt', () => {
  const { project: pr, remote } = project();
  task(pr, ['delegate', '*', '--role', 'owner', '--delegate', 'codex:deputy', '--channel', 'chat: deputy'], { as: 'human:robert' });
  const receipt = task(pr, ['history', '--json']).history.find((r) => r.type === 'delegation').receipt;
  for (const [key, value] of [['parallel.max', '4'], ['pumpConfirm', 'true']]) {
    task(pr, ['set', key, value, '--channel', `chat: ${key}`], { as: 'codex:deputy' });
    assert.match(message(remote), new RegExp(`Set ${key.replace('.', '\\.')}.*by delegation .*${receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*channel: chat: ${key.replace('.', '\\.')}`), key);
  }
  assert.deepEqual([hb(remote).parallel.max, hb(remote).pumpConfirm], [4, true]);
});

test('the coordinator and PO defaults set the shared-file lists, and are refused for parallel.max with the owner and the command named', () => {
  const { project: pr, remote } = project();
  for (const as of ['claude:coord', 'claude:po']) {
    task(pr, ['set', 'parallel.additive', '["CHANGELOG.md"]', '--channel', 'chat: additive'], { as });
    task(pr, ['set', 'parallel.exclusive', '["package.json"]', '--channel', 'chat: exclusive'], { as });
    const refused = task(pr, ['set', 'parallel.max', '9', '--channel', 'chat: more'], { as, fail: true });
    assert.match(refused, new RegExp(`${as} may not change parallel\\.max: it is changed by a person, the owner \\(${OWNER}\\)`), as);
    assert.match(refused, /hb task set parallel\.max <value> --channel/, as);
  }
  assert.deepEqual(hb(remote).parallel, { additive: ['CHANGELOG.md'], exclusive: ['package.json'] });
});

test('an agent that may set a key but omits --channel writes nothing; an implementer is refused for every key', () => {
  const { project: pr, remote } = project();
  const tip = ledgerTip(remote);
  assert.match(task(pr, ['set', 'parallel.max', '5'], { as: OWNER, fail: true }), /add --channel/);
  assert.match(task(pr, ['set', 'parallel.additive', '["a.md"]', '--channel', ' '], { as: 'claude:coord', fail: true }), /add --channel/);
  assert.equal(ledgerTip(remote), tip);
  const values = { 'parallel.max': '2', 'parallel.exclusive': '["a"]', 'parallel.additive': '["a.md"]', integration: 'main', fastLane: '{"enabled":true}', taskLimits: '{"large":{"criteria":9}}', goalFit: 'warn', maxRunChars: '30000', pumpConfirm: 'true' };
  for (const [key, value] of Object.entries(values)) {
    const refused = task(pr, ['set', key, value, '--channel', 'chat: x'], { as: 'codex:impl', fail: true });
    assert.match(refused, new RegExp(`codex:impl may not change ${key.replace('.', '\\.')}: it is changed by a person, the owner \\(${OWNER}\\)`), key);
  }
  assert.equal(ledgerTip(remote), tip);
});

test('a person needs no channel, and every setting key is open to the owner agent', () => {
  const { project: pr, remote } = project();
  task(pr, ['set', 'parallel.max', '6'], { as: 'human:robert' });
  const values = { 'parallel.exclusive': '["a"]', integration: 'main', fastLane: '{"enabled":true}', taskLimits: '{"large":{"criteria":9}}', goalFit: 'required', maxRunChars: '30000', pumpConfirm: 'true' };
  for (const [key, value] of Object.entries(values)) task(pr, ['set', key, value, '--channel', 'chat: x'], { as: OWNER });
  assert.deepEqual([hb(remote).goalFit, hb(remote).maxRunChars, hb(remote).pumpConfirm], ['required', 30000, true]);
});

test('whoever may set taskSize may set taskLimits, and {} removes the setting', () => {
  const { project: pr, remote } = project();
  task(pr, ['delegate', '*', '--role', 'coordinator', '--delegate', 'codex:deputy', '--channel', 'chat: deputy'], { as: 'human:robert' });
  for (const as of [OWNER, 'codex:deputy', 'claude:coord', 'claude:po', 'codex:impl']) {
    const tried = ['taskSize', 'taskLimits'].map((key) => {
      const res = run(pr, ['set', key, key === 'taskSize' ? 'large' : '{"large":{"supportFiles":60}}', '--channel', 'chat: sizes'], { as });
      const { [key]: stored } = hb(remote);
      task(pr, ['set', 'taskSize', 'small'], { as: 'human:robert' });
      task(pr, ['set', 'taskLimits', '{}'], { as: 'human:robert' });
      assert.equal(hb(remote).taskLimits, undefined);
      return [res.status, stored !== undefined && stored !== 'small'];
    });
    assert.deepEqual(tried[1], tried[0], as);
    assert.equal(tried[1][1], [OWNER, 'codex:deputy'].includes(as), as);
  }
});

test('parallel.exclusive says the list replaces the defaults, prints the resulting list and names the six defaults it drops', () => {
  const { project: pr } = project();
  const text = task(pr, ['set', 'parallel.exclusive', '["x"]', '--channel', 'chat: x'], { as: 'claude:coord' });
  assert.match(text, /replaces the default list; the resulting list is \["x"\]; it drops the defaults package\.json, package-lock\.json, hornbook\.json, harness\.json, hornbook\.lock\.json, harness\.lock\.json/);
  const json = task(pr, ['set', 'parallel.exclusive', '["x","package.json"]', '--json', '--channel', 'chat: y'], { as: 'claude:coord' });
  assert.deepEqual(json.dropped, ['package-lock.json', 'hornbook.json', 'harness.json', 'hornbook.lock.json', 'harness.lock.json']);
});

test('the owner agent changes and clears the po, coordinator and implementer defaults; an implementer agent and a missing channel are refused', () => {
  const { project: pr, remote } = project();
  const defaults = () => fs.readFileSync(path.join(pr, 'backlog/config.yml'), 'utf8');
  task(pr, ['role-default', 'po=claude:po2', 'coordinator=claude:coord2', '--channel', 'chat: new roles'], { as: OWNER });
  assert.match(message(remote), /Role default po=claude:po2 coordinator=claude:coord2 \(as the owner default; channel: chat: new roles\)/);
  assert.match(defaults(), /po: 'claude:po2'/);
  assert.match(task(pr, ['role-default', 'implementer=pool:any'], { as: OWNER, fail: true }), /add --channel/);
  task(pr, ['role-default', 'implementer', '--clear', '--channel', 'chat: none'], { as: OWNER });
  assert.doesNotMatch(defaults(), /implementer:/);
  assert.match(task(pr, ['role-default', 'po=codex:impl', '--channel', 'chat: x'], { as: 'codex:impl', fail: true }), new RegExp(`codex:impl may not set these role defaults: .*changed by a person, the owner \\(${OWNER}\\)`));
  assert.match(task(pr, ['role-default', 'implementer', '--clear', '--channel', 'chat: x'], { as: 'codex:impl', fail: true }), /codex:impl may not change a role default: it is changed by a person, the owner/);
  // The owner role itself keeps its own rules: an agent owner does not hand it over or clear it by this path.
  assert.match(task(pr, ['role-default', 'owner', '--clear', '--channel', 'chat: x'], { as: OWNER, fail: true }), /may not change a role default/);
});

// Criterion 7: no user-visible text still says that only a person may change a setting the owner may now change. The pages and
// skills are checked in test/scan/backlog-texts.test.mjs.
test('the help does not say a person alone changes a setting', () => {
  const helpText = run(setup(0).project, ['help'], {}).stdout;
  const stale = /only a person may (change|set)|(only|alone) a person (changes|sets)|(\(|—|, )a person only\)?|only a person changes it|the person runs `hb task set|person runs hb task set/i;
  assert.equal(helpText.match(stale)?.[0], undefined);
  assert.match(helpText, /parallel\.exclusive.*REPLACES the defaults/s);
});

// The setting admission (auto by default, or declared) is the owner's, like the other settings; hb deliver reads
// it and the limit parallel.max from status --json.
test('the owner sets admission to auto and declared; status --json carries the setting and the limit', () => {
  const { project: pr, remote } = project();
  const status = () => task(pr, ['status', 'DH-1', '--json']);
  const tip = ledgerTip(remote);
  assert.deepEqual([status().admission, status().parallelMax], ['auto', 3]);
  assert.deepEqual(task(pr, ['brief', '--json']).settings.admission, { value: 'auto', source: 'default' });
  assert.match(task(pr, ['brief']), /admission: auto \(default\)/);
  assert.equal(ledgerTip(remote), tip, 'reads do not store the default');
  task(pr, ['set', 'admission', 'auto', '--channel', 'chat: one call builds and integrates'], { as: OWNER });
  assert.equal(hb(remote).admission, 'auto');
  assert.deepEqual(task(pr, ['brief', '--json']).settings.admission, { value: 'auto', source: 'stored' });
  assert.match(message(remote), /Set admission \(as the owner default; channel: chat: one call builds and integrates\)/);
  task(pr, ['set', 'parallel.max', '5'], { as: 'human:robert' });
  assert.deepEqual([status().admission, status().parallelMax], ['auto', 5]);
  assert.match(task(pr, ['set', 'admission', 'declared'], { as: 'human:robert' }), /set admission to "declared"/);
  assert.deepEqual([hb(remote).admission, status().admission], ['declared', 'declared']);
  assert.deepEqual(task(pr, ['brief', '--json']).settings.admission, { value: 'declared', source: 'stored' });
  assert.match(task(pr, ['help', 'set']), /set admission declared\|auto[^]*example: hb task set admission auto/);
});

// pumpConfirm is on when unset: reads show that and store nothing; only an authorized set stores a choice, even one equal to the default.
test('an authorized set stores an explicit pumpConfirm choice, even when it equals the default', () => {
  const { project: pr, remote } = project();
  const tip = ledgerTip(remote);
  const shown = () => task(pr, ['brief', '--json']).settings.pumpConfirm;
  assert.deepEqual(shown(), { value: true, source: 'default' });
  assert.equal(hb(remote).pumpConfirm, undefined);
  assert.equal(ledgerTip(remote), tip, 'reads do not store the default');
  for (const as of ['claude:coord', 'claude:po', 'codex:impl']) assert.match(task(pr, ['set', 'pumpConfirm', 'false', '--channel', 'chat: x'], { as, fail: true }), new RegExp(`${as} may not change pumpConfirm`), as);
  assert.equal(ledgerTip(remote), tip, 'a refused set writes nothing');
  task(pr, ['set', 'pumpConfirm', 'true', '--channel', 'chat: keep it on'], { as: OWNER });
  assert.equal(hb(remote).pumpConfirm, true);
  assert.match(message(remote), /Set pumpConfirm to true \(as the owner default; channel: chat: keep it on\)/);
  assert.deepEqual(shown(), { value: true, source: 'stored' });
  task(pr, ['set', 'pumpConfirm', 'false'], { as: 'human:robert' });
  assert.equal(hb(remote).pumpConfirm, false);
  assert.deepEqual(shown(), { value: false, source: 'stored' });
  assert.match(task(pr, ['help', 'set']), /set pumpConfirm true\|false\s+on when unset[^]*opt out with hb task set pumpConfirm false/);
  // An invalid stored value is repaired by an authorized set, never read as the default.
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': '{"pumpConfirm":"yes"}' } }]);
  assert.equal(shown().source, 'invalid');
  task(pr, ['set', 'pumpConfirm', 'true'], { as: 'human:robert' });
  assert.deepEqual([hb(remote).pumpConfirm, shown()], [true, { value: true, source: 'stored' }]);
});

test('invalid or unreadable ledger settings never become the auto default', () => {
  const { project: pr, remote } = project();
  const ref = 'refs/heads/hb/backlog';
  for (const value of ['{', 'null', '[]', '"auto"', '{"admission":null}', '{"admission":"other"}', '{"parallel":{"max":null}}', '{"parallel":{"max":0}}']) {
    importCommits(remote, ref, [{ files: { 'hb.json': value } }]);
    const tip = ledgerTip(remote);
    const res = run(pr, ['status', 'DH-1', '--json']);
    assert.equal(res.status, 0, `${value}: ${res.stderr}`);
    const status = JSON.parse(res.stdout);
    if (value.includes('parallel')) assert.equal(status.parallelMax, null, value);
    else { assert.equal(status.admission, null, value); assert.match(status.admissionError, /hb\.json/, value); }
    assert.equal(ledgerTip(remote), tip);
  }
});

test('an unreadable hb.json blob in a ledger snapshot is reported, not defaulted', () => {
  const { project: pr } = project();
  const env = { ...process.env, GIT_INDEX_FILE: path.join(pr, '.git', 'hb-missing-index') };
  const runGit = (...args) => execFileSync('git', args, { cwd: pr, env, encoding: 'utf8', windowsHide: true }).trim();
  const ref = 'refs/remotes/origin/hb/backlog', tip = runGit('rev-parse', ref);
  runGit('read-tree', tip);
  runGit('update-index', '--add', '--cacheinfo', `100644,${'f'.repeat(40)},hb.json`);
  const tree = runGit('write-tree', '--missing-ok');
  const commit = runGit('commit-tree', tree, '-p', tip, '-m', 'unreadable settings fixture');
  runGit('update-ref', ref, commit);
  const res = run(pr, ['status', 'DH-1', '--json', '--no-fetch']);
  assert.equal(res.status, 0, res.stderr);
  const status = JSON.parse(res.stdout);
  assert.equal(status.admission, null);
  assert.match(status.admissionError, /hb\.json/);
});

for (const kind of ['empty tree', 'invalid UTF-8']) test(`ledger status rejects an hb.json ${kind} without hiding the task`, () => {
  const { project: pr, remote } = project();
  const ref = 'refs/remotes/origin/hb/backlog';
  const runGit = (args, input) => execFileSync('git', args, { cwd: pr, input, encoding: 'utf8', windowsHide: true }).trim();
  const tip = runGit(['rev-parse', ref]);
  const root = runGit(['ls-tree', tip]).split('\n').filter((line) => !line.endsWith('\thb.json'));
  const emptyTree = runGit(['mktree'], '');
  const badBlob = runGit(['hash-object', '-w', '--stdin'], Buffer.concat([Buffer.from('{"admiss'), Buffer.from([0xff]), Buffer.from('on":"declared"}')]));
  const entry = kind === 'empty tree' ? `040000 tree ${emptyTree}\thb.json` : `100644 blob ${badBlob}\thb.json`;
  const tree = runGit(['mktree'], `${[...root, entry].join('\n')}\n`);
  const commit = runGit(['commit-tree', tree, '-p', tip, '-m', 'damaged settings fixture']);
  const before = ledgerTip(remote);
  for (let i = 0; i < 2; i++) { // also exercise a cached snapshot
    const status = task(pr, ['status', 'DH-1', '--json', '--ref', commit]);
    assert.equal(status.id, 'DH-1');
    assert.equal(status.admission, null, entry);
    assert.match(status.admissionError, /hb\.json/, entry);
    assert.match(task(pr, ['status', 'DH-1', '--ref', commit]), /hb\.json/);
  }
  assert.equal(ledgerTip(remote), before);
});

test('a valid UTF-8 replacement character in settings is not mistaken for invalid bytes', () => {
  const { project: pr, remote } = project();
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': '{"note":"�"}' } }]);
  const status = task(pr, ['status', 'DH-1', '--json']);
  assert.equal(status.admission, 'auto');
  assert.equal(status.admissionError, undefined);
});

test('an unknown admission value or a non-owner changes nothing', () => {
  const { project: pr, remote } = project();
  const tip = ledgerTip(remote);
  for (const value of ['maybe', 'true', '"yes"', 'AUTO', '']) assert.match(task(pr, ['set', 'admission', value, '--channel', 'chat: x'], { as: OWNER, fail: true }), /admission must be declared or auto/, value);
  for (const as of ['claude:coord', 'claude:po', 'codex:impl']) {
    assert.match(task(pr, ['set', 'admission', 'auto', '--channel', 'chat: x'], { as, fail: true }), new RegExp(`${as} may not change admission: it is changed by a person, the owner \\(${OWNER}\\)`), as);
  }
  assert.equal(ledgerTip(remote), tip);
  assert.equal(hb(remote).admission, undefined);
});
