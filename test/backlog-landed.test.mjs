// hb task landed: a task accepted on its integration branch later reaches another branch (a staging branch merged to main
// by pull request). The command records that as one `landing` receipt per task and leaves the stage, version and owner
// acceptance as they were. Everything runs offline against a local bare remote that has a `staging` and a `main` branch.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateReceipt } from '../components/backlog/lib/state.mjs';
import { advance, clone, git, importCommits, ledgerTip, makeReady, setup, sharedSnapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { guideText } from './guide-text.mjs';
import { privateRoute, publicHb } from './private-route-fixture.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const COORD = 'claude:coord';
const OWNER = 'human:robert';
const PR = 'https://github.com/acme/app/pull/12';
const CHANNEL = 'chat 2026-11-17: "merged to main by pull request"';
// Reads reuse the clone's latest fetch: writes always fetch, so the origin refs are current without one per read.
const WINDOW = { HB_FETCH_WINDOW: '30' };
const read = (p, args, opts = {}) => task(p.project, args, { ...opts, env: { ...WINDOW, ...(opts.env ?? {}) } });

// DH-1 and DH-2 are DONE (integrated on main), DH-3 is still refining. Origin's `main` then takes commit `merged`, as a
// pull request's squash merge would, and its `staging` branch holds the commit `stagingOnly`, which main does not.
const built = () => sharedSnapshot('landed', () => {
  const p = setup(3);
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: 'codex:w1' });
    advance(p.project, id, 'DONE');
  }
  const commit = (branch, file) => {
    git(p.project, 'checkout', '-q', '-B', `tmp-${branch}`, `origin/${branch}`);
    fs.writeFileSync(path.join(p.project, file), `${file}\n`);
    git(p.project, 'add', file);
    git(p.project, 'commit', '-qm', file);
    git(p.project, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    return git(p.project, 'rev-parse', 'HEAD');
  };
  const stagingOnly = (() => { git(p.project, 'push', '-q', 'origin', 'origin/main:refs/heads/staging'); git(p.project, 'fetch', '-q', 'origin'); return commit('staging', 'staging.txt'); })();
  const merged = commit('main', 'merged.txt');
  return { ...p, stagingOnly, merged };
});

const landed = (p, ids, extra = [], { as = COORD, ...opts } = {}) => task(p.project, ['landed', ...ids, '--on', 'main', '--commit', p.merged, '--channel', CHANNEL, ...extra], { as, ...opts });
// The same landing on `staging`, the branch the tests delete or rewrite, since origin's HEAD is `main`.
const onStaging = (p, ids, opts = {}) => task(p.project, ['landed', ...ids, '--on', 'staging', '--commit', p.stagingOnly, '--channel', CHANNEL], { as: COORD, ...opts });
const show = (p, id = 'DH-1') => read(p, ['show', id, '--json']);
const status = (p, id = 'DH-1') => read(p, ['status', id, '--json']);
const ledgerCount = (p) => Number(git(p.project, 'rev-list', '--count', 'origin/hb/backlog'));
const receipt = (p, file) => JSON.parse(git(p.project, 'show', `origin/hb/backlog:${file}`));

describe('hb task landed', () => {
  test('records one landing receipt with the accepted verify and its integrated commit, and show lists it', () => {
    const p = built();
    const verify = read(p, ['history', 'DH-1', '--json']).history.findLast((r) => r.type === 'verify').receipt;
    const out = landed(p, ['DH-1'], ['--pr', PR]);
    assert.match(out, /recorded the landing of DH-1 on main/);
    const { landings } = show(p);
    assert.equal(landings.length, 1);
    assert.deepEqual({ ...landings[0], at: undefined }, { branch: 'main', commit: p.merged, pr: PR, actor: COORD, at: undefined, receipt: landings[0].receipt });
    assert.ok(Date.parse(landings[0].at) > 0);
    const r = receipt(p, landings[0].receipt);
    assert.deepEqual([r.type, r.branch, r.commit, r.pr, r.channel, r.verify], ['landing', 'main', p.merged, PR, CHANNEL, verify]);
    assert.equal(r.integrated, receipt(p, verify).integrated);
    // A task without a landing, and one that is not DONE, list none.
    assert.deepEqual(show(p, 'DH-2').landings, []);
    assert.deepEqual(show(p, 'DH-3').landings, []);
  });

  test('the task stays DONE at the same version, its owner decision still counts and a landing may leave out the pull request', () => {
    const p = built();
    const before = status(p);
    landed(p, ['DH-1']);
    const after = status(p);
    assert.equal(after.stage, 'DONE');
    assert.equal(after.version, before.version);
    assert.deepEqual([after.claim, after.released, after.condition], [before.claim, before.released, before.condition]);
    assert.ok(after.gates.every((g) => g.ok), JSON.stringify(after.gates));
    // The ticked criteria follow the owner decision that counts.
    assert.ok(show(p).sections.acceptance.every((c) => c.checked));
    assert.equal(show(p).landings[0].pr, null);
  });

  test('refuses and writes nothing when the task is not at DONE, the commit is not on origin\'s branch, or the actor may not record it', () => {
    const p = built();
    const tip = ledgerTip(p.remote);
    const refused = (why, args, opts = {}) => {
      const err = task(p.project, ['landed', ...args], { as: COORD, fail: true, ...opts });
      assert.match(err, why);
      assert.equal(ledgerTip(p.remote), tip, 'nothing is written');
    };
    const base = ['--on', 'main', '--commit', p.merged, '--channel', CHANNEL];
    refused(/DH-3: it is REFINING, not DONE/, ['DH-3', ...base]);
    // One task that may not be recorded stops the whole write.
    refused(/DH-3: it is REFINING, not DONE/, ['DH-1', 'DH-3', ...base]);
    refused(/full 40-character commit id/, ['DH-1', '--on', 'main', '--commit', p.merged.slice(0, 12), '--channel', CHANNEL]);
    refused(/is not on origin\/main after a fetch/, ['DH-1', '--on', 'main', '--commit', p.stagingOnly, '--channel', CHANNEL]);
    refused(/is not on origin\/main after a fetch/, ['DH-1', '--on', 'main', '--commit', '0'.repeat(40), '--channel', CHANNEL]);
    refused(/origin has no release/, ['DH-1', '--on', 'release', '--commit', p.merged, '--channel', CHANNEL]);
    refused(/--pr is an http or https URL/, ['DH-1', ...base, '--pr', 'ftp://example.com/pr/1']);
    refused(/claude:stranger may not record it; only its coordinator \(claude:coord\), its PO \(human:robert\)/, ['DH-1', ...base], { as: 'claude:stranger' });
    // The implementer confers nothing: only the coordinator, the PO or a delegate of either may.
    refused(/codex:w1 may not record it/, ['DH-1', ...base], { as: 'codex:w1' });
    assert.deepEqual(show(p).landings, []);
  });

  test('the commit is checked against origin\'s freshly fetched branch, and a delegate of the PO may record', () => {
    const p = built();
    // Another clone advances origin's main after this checkout last fetched it.
    const other = clone(p.root, p.remote, 'other');
    git(other, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(other, 'later.txt'), 'later\n');
    git(other, 'add', 'later.txt');
    git(other, 'commit', '-qm', 'merged later');
    git(other, 'push', '-q', 'origin', 'main');
    const later = git(other, 'rev-parse', 'HEAD');
    task(p.project, ['delegate', '*', '--role', 'po', '--delegate', 'claude:po', '--channel', 'chat: "you may record landings"'], { as: OWNER });
    task(p.project, ['landed', 'DH-1', '--on', 'main', '--commit', later, '--channel', CHANNEL], { as: 'claude:po' });
    const [landing] = show(p).landings;
    assert.deepEqual([landing.commit, landing.actor], [later, 'claude:po']);
  });

  test('two ids are one ledger commit; repeating the same command writes nothing and exits 0', () => {
    const p = built();
    const count = ledgerCount(p);
    landed(p, ['DH-1', 'DH-2'], ['--pr', PR]);
    assert.equal(ledgerCount(p), count + 1);
    for (const id of ['DH-1', 'DH-2']) assert.equal(show(p, id).landings.length, 1, id);
    const tip = ledgerTip(p.remote);
    const again = landed(p, ['DH-1', 'DH-2'], ['--pr', PR]);
    assert.match(again, /nothing written: DH-1, DH-2 already recorded/);
    assert.equal(ledgerTip(p.remote), tip);
    // The same task on another branch is a new landing; of two ids, only the one without it is written.
    task(p.project, ['landed', 'DH-1', '--on', 'staging', '--commit', p.stagingOnly, '--channel', CHANNEL], { as: COORD });
    const mixed = task(p.project, ['landed', 'DH-1', 'DH-2', '--on', 'staging', '--commit', p.stagingOnly, '--channel', CHANNEL], { as: COORD });
    assert.match(mixed, /recorded the landing of DH-2 on staging.*; DH-1 already recorded/);
    assert.deepEqual(show(p).landings.map((l) => l.branch), ['main', 'staging']);
    assert.deepEqual(show(p, 'DH-2').landings.map((l) => l.branch), ['main', 'staging']);
    assert.equal(ledgerCount(p), count + 3);
  });

  test('a landing receipt file with no commit is skipped as invalid, and one with a full commit is still listed', () => {
    const p = built();
    landed(p, ['DH-1']);
    const [{ receipt: file }] = show(p).landings;
    const { commit, ...without } = receipt(p, file);
    // The same landing as a later file that names no commit: the ledger commit that wrote it must not stand in for one.
    importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { [file.replace(/\.json$/, '-nocommit.json')]: `${JSON.stringify(without)}\n` } }]);
    assert.equal(commit, p.merged);
    // Read fresh: the import wrote straight to the bare remote, so the cached fetch would not see the invalid receipt.
    assert.deepEqual(task(p.project, ['show', 'DH-1', '--json']).landings.map((l) => [l.receipt, l.commit]), [[file, p.merged]]);
  });

  test('repeating a recorded landing after origin\'s branch was deleted exits 0, says it is recorded and writes nothing', () => {
    const p = built();
    onStaging(p, ['DH-1']);
    git(p.project, 'push', '-q', 'origin', ':refs/heads/staging');
    const tip = ledgerTip(p.remote);
    assert.match(onStaging(p, ['DH-1']), /nothing written: DH-1 already recorded/);
    assert.equal(ledgerTip(p.remote), tip);
  });

  test('repeating a recorded landing after origin\'s branch was rewritten off the commit exits 0, says it is recorded and writes nothing', () => {
    const p = built();
    onStaging(p, ['DH-1']);
    // `merged` does not hold the staging-only commit, so staging no longer contains what the landing names.
    git(p.project, 'push', '-q', '-f', 'origin', `${p.merged}:refs/heads/staging`);
    const tip = ledgerTip(p.remote);
    assert.match(onStaging(p, ['DH-1']), /nothing written: DH-1 already recorded/);
    assert.equal(ledgerTip(p.remote), tip);
  });

  test('with one id recorded and one not, a missing origin branch still refuses naming it and writes nothing', () => {
    const p = built();
    onStaging(p, ['DH-1']);
    git(p.project, 'push', '-q', 'origin', ':refs/heads/staging');
    const tip = ledgerTip(p.remote);
    assert.match(onStaging(p, ['DH-1', 'DH-2'], { fail: true }), /nothing recorded:\n {2}origin has no staging/);
    assert.equal(ledgerTip(p.remote), tip);
    assert.deepEqual(show(p, 'DH-2').landings, []);
  });

  test('a process that may only read the backlog is refused before the fetch moves origin\'s remote-tracking ref', () => {
    const p = built();
    // Another clone advances origin's main, so a fetch would move this checkout's origin/main.
    const other = clone(p.root, p.remote, 'other');
    git(other, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(other, 'later.txt'), 'later\n');
    git(other, 'add', 'later.txt');
    git(other, 'commit', '-qm', 'merged later');
    git(other, 'push', '-q', 'origin', 'main');
    const before = git(p.project, 'rev-parse', 'refs/remotes/origin/main');
    assert.notEqual(git(other, 'rev-parse', 'HEAD'), before);
    const tip = ledgerTip(p.remote);
    assert.match(landed(p, ['DH-1'], [], { env: { HB_READONLY: '1' }, fail: true }), /this process may only read the backlog \(HB_READONLY is set/);
    assert.equal(git(p.project, 'rev-parse', 'refs/remotes/origin/main'), before);
    assert.equal(ledgerTip(p.remote), tip);
  });

  test('help lists landed with its flags, record refuses the landing type and the guide describes the command', () => {
    const p = built();
    const help = task(p.project, ['help', 'landed']);
    assert.match(help, /landed <id>\.\.\. --on <branch> --commit <sha> \[--pr <url>\] --channel "<words>"/);
    assert.match(help, /example: hb task landed /);
    assert.match(task(p.project, ['help']), /^ {2}landed <id>\.\.\. --on <branch>/m);
    const file = writeJsonFile(tmp(), 'l.json', { branch: 'main' });
    assert.match(task(p.project, ['record', 'DH-1', 'landing', '--file', file], { as: COORD, fail: true }), /landing has its own command: hb task landed/);
    const guide = guideText();
    for (const text of ['hb task landed', 'squash or rebase', 'not at DONE', 'landings']) assert.ok(guide.includes(text), text);
  });

  test('on a private workflow route only a public commit that contains the accepted integration commit is recorded, on the private ledger', () => {
    const p = built();
    git(p.project, 'fetch', '-q', 'origin');
    git(p.project, 'checkout', '-q', '-B', 'main', 'origin/main');
    fs.writeFileSync(path.join(p.project, 'harness.json'), '{ "name": "landed" }\n');
    git(p.project, 'add', 'harness.json');
    git(p.project, 'commit', '-qm', 'manifest');
    git(p.project, 'push', '-q', 'origin', 'HEAD:main');
    const merged = git(p.project, 'rev-parse', 'HEAD');
    const s = privateRoute(p);
    // A fixture-controlled code-only publication: a public branch whose commit holds none of the accepted work.
    const root = git(s.project, 'rev-list', '--max-parents=0', 'HEAD');
    git(s.project, 'push', '-q', 'origin', `${root}:refs/heads/release`);
    const publicRefs = () => git(s.publicRepo, 'for-each-ref', '--format=%(refname) %(objectname)');
    const before = publicRefs();
    const tip = ledgerTip(s.privateRepo);
    const integrated = JSON.parse(git(s.privateRepo, 'show', `refs/heads/hb/backlog:${task(s.project, ['history', 'DH-1', '--json']).history.findLast((r) => r.type === 'verify').receipt}`)).integrated;
    const err = task(s.project, ['landed', 'DH-1', '--on', 'release', '--commit', root, '--channel', CHANNEL], { as: COORD, fail: true });
    assert.match(err, new RegExp(`DH-1: ${root} on origin/release does not contain its accepted integration commit ${integrated.slice(0, 12)}`));
    assert.equal(ledgerTip(s.privateRepo), tip, 'nothing is written');
    const args = ['landed', 'DH-1', '--on', 'main', '--commit', merged, '--channel', CHANNEL];
    assert.match(task(s.project, args, { as: COORD }), /recorded the landing of DH-1 on main/);
    const { landings } = task(s.project, ['show', 'DH-1', '--json']);
    assert.deepEqual(landings.map((l) => [l.branch, l.commit]), [['main', merged]]);
    const r = JSON.parse(git(s.privateRepo, 'show', `refs/heads/hb/backlog:${landings[0].receipt}`));
    assert.deepEqual([r.type, r.commit, r.integrated], ['landing', merged, integrated]);
    const once = ledgerTip(s.privateRepo);
    assert.match(task(s.project, args, { as: COORD }), /nothing written: DH-1 already recorded/);
    assert.equal(ledgerTip(s.privateRepo), once);
    assert.deepEqual([publicRefs(), publicHb(s)], [before, '']);
  });

  test('a landing receipt needs full commit ids, text fields and an http or https pull request', () => {
    const base = { task: 'DH-1', type: 'landing', at: '2026-11-17T10:00:00.000Z', harness: {}, role: 'coordinator', actor: { id: COORD, kind: 'agent', host: 'claude', session: 's', model: 'm' },
      branch: 'main', commit: 'a'.repeat(40), verify: 'receipts/DH-1/v.json', integrated: 'b'.repeat(40), channel: 'chat' };
    assert.deepEqual(validateReceipt(base), []);
    assert.deepEqual(validateReceipt({ ...base, pr: PR }), []);
    assert.match(validateReceipt({ ...base, commit: 'a'.repeat(12) }).join(), /full 40-character/);
    // A model entry carries the ledger commit in `commit` and the receipt's own in `landed`, empty when it names none.
    assert.deepEqual(validateReceipt({ ...base, commit: 'c'.repeat(40), landed: 'a'.repeat(40) }), []);
    assert.match(validateReceipt({ ...base, commit: 'c'.repeat(40), landed: '' }).join(), /full 40-character/);
    assert.match(validateReceipt({ ...base, integrated: undefined }).join(), /missing integrated/);
    assert.match(validateReceipt({ ...base, pr: 'ftp://example.com/1' }).join(), /http or https/);
    assert.match(validateReceipt({ ...base, branch: ' ' }).join(), /branch, verify and channel/);
  });
});
