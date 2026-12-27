// DH-145: the optimisation log: the CLI and ledger checks, one group per acceptance criterion, in throwaway ledgers.
// The race and clone checks (criterion 9) are in backlog-optimisation-race.test.mjs; the build and release checks
// (criteria 6 and 8) are in backlog-optimisation-release.test.mjs. Clock values are passed in (--now), never read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { loadManifest, validate } from '../src/manifest.mjs';
import { writeJson } from '../src/util.mjs';
import { flagged, weight } from '../components/backlog/lib/optimisation.mjs';
import { git, ledgerTip, makeProject, run, task } from './backlog-helpers.mjs';
import { NOW, events, fresh, list, optimise, refused } from './backlog-optimisation-helpers.mjs';

test('1: add makes one ledger commit that names the actor, appends one add line and prints the new id', () => {
  const p = fresh();
  const before = Number(git(p.remote, 'rev-list', '--count', ledgerTip(p.remote)));
  const r = optimise(p, ['add', '--option', 'Batch the builds', '--effect', 'wall time falls', '--evidence', 'DH-9 run r1: 40 min against 55 min', '--status', 'works', '--json']);
  assert.equal(r.id, 'O1');
  const tip = ledgerTip(p.remote);
  assert.equal(Number(git(p.remote, 'rev-list', '--count', tip)), before + 1);
  assert.match(git(p.remote, 'log', '-1', '--format=%B', tip), /^Hb-Actor: claude:coord$/m);
  assert.deepEqual(events(p.remote), [{ event: 'add', id: 'O1', date: '2026-11-06', actor: 'claude:coord', option: 'Batch the builds', effect: 'wall time falls', status: 'works', evidence: 'DH-9 run r1: 40 min against 55 min' }]);
  assert.equal(optimise(p, ['add', '--option', 'Cut suite time', '--effect', 'e', '--evidence', 'r', '--status', 'unclear', '--json']).id, 'O2');
});

test('1: the default date is the UTC day of --now, and an id is not reused after an archive', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Late evening', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--now', '2026-11-06T23:30:00-02:00']);
  assert.equal(events(p.remote)[0].date, '2026-11-07');
  optimise(p, ['archive', 'O1', '--reason', 'checked']);
  assert.equal(optimise(p, ['add', '--option', 'Next', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--json']).id, 'O2');
});

test('2: a missing or invalid required part is refused and named, and the ledger tip does not move', () => {
  const p = fresh();
  const full = ['add', '--option', 'Batch', '--effect', 'faster', '--evidence', 'r1', '--status', 'works'];
  const drop = (flag) => { const i = full.indexOf(flag); return full.filter((_, j) => j !== i && j !== i + 1); };
  for (const flag of ['--option', '--effect', '--evidence', '--status']) assert.match(refused(p, drop(flag)), new RegExp(flag));
  assert.match(refused(p, [...full.slice(0, -1), 'good']), /--status/);
  assert.match(refused(p, ['add', '--option', '   ', '--effect', 'e', '--evidence', 'r', '--status', 'works']), /--option/);
  assert.match(refused(p, full, { as: '' }), /--as/);
  assert.match(refused(p, full, { as: '', env: { HB_ACTOR: 'claude:coord' } }), /--as/, 'HB_ACTOR alone must not name the writer');
  assert.match(refused(p, [...full, '--date', '2026-11-07']), /later than 2026-11-06/);
  assert.match(refused(p, [...full, '--date', '2026-13-01']), /--date/);
  assert.match(refused(p, [...full, '--now', 'soon']), /not a date or time/);
  optimise(p, full);
  assert.match(refused(p, ['confirm', 'O1']), /--evidence/);
  assert.match(refused(p, ['confirm', 'O1', '--evidence', 'x', '--status', 'good']), /--status/);
  assert.match(refused(p, ['archive', 'O1']), /--reason/);
  assert.match(refused(p, ['archive', 'O1', '--reason', 'x'], { as: '' }), /--as/);
  const q = makeProject();
  const res = run(q.project, ['optimise', ...full, '--now', NOW], { as: 'claude:coord' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no ledger/);
});

test('3: an option matching an active entry, ignoring case and spaces, is refused and names it; an archived one does not block', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Eat less', '--effect', 'e', '--evidence', 'r', '--status', 'unclear']);
  const msg = refused(p, ['add', '--option', '  Eat   Less ', '--effect', 'e2', '--evidence', 'r2', '--status', 'works']);
  assert.match(msg, /O1/);
  assert.match(msg, /confirm/);
  optimise(p, ['archive', 'O1', '--reason', 'moved to AGENTS.md']);
  assert.equal(optimise(p, ['add', '--option', 'eat less', '--effect', 'e3', '--evidence', 'r3', '--status', 'works', '--json']).id, 'O2');
});

test('4: confirm sets the later-dated fields, keeps an earlier one as evidence only, lets the later line win on a day, and refuses a future date', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Builds beside grooms', '--effect', 'a', '--evidence', 'r1', '--status', 'unclear', '--date', '2026-11-06']);
  const later = '2026-11-08T12:00:00Z';
  optimise(p, ['confirm', 'O1', '--evidence', 'r2', '--date', '2026-11-08', '--status', 'works', '--effect', 'b', '--rule', 'AGENTS.md#parallel', '--now', later]);
  let e = list(p, '2026-11-08T12:00:00Z').entries[0];
  assert.deepEqual([e.status, e.effect, e.rule, e.lastConfirmed, e.evidence.length], ['works', 'b', 'AGENTS.md#parallel', '2026-11-08', 2]);
  // Dated before the last confirmation (the default date is 2026-11-06): the evidence is kept and nothing else changes.
  optimise(p, ['confirm', 'O1', '--evidence', 'r3', '--status', 'fails', '--effect', 'c']);
  e = list(p, '2026-11-08T12:00:00Z').entries[0];
  assert.deepEqual([e.status, e.effect, e.lastConfirmed, e.evidence.length], ['works', 'b', '2026-11-08', 3]);
  // On one day the later line wins.
  optimise(p, ['confirm', 'O1', '--evidence', 'r4', '--date', '2026-11-08', '--status', 'fails', '--now', later]);
  optimise(p, ['confirm', 'O1', '--evidence', 'r5', '--date', '2026-11-08', '--status', 'unclear', '--now', later]);
  assert.equal(list(p, '2026-11-08T12:00:00Z').entries[0].status, 'unclear');
  // DH-3017: reviews that measured nothing stay as evidence and change no date, weight, status, effect or rule.
  const now = '2026-11-22T12:00:00Z';
  const facts = () => { const { evidence, ...rest } = list(p, now).entries[0]; return [rest, evidence.length]; };
  const [was, lines] = facts();
  assert.deepEqual([was.weight, was.flagged], [0.25, false]);
  for (const [day, days] of [['2026-11-20', 14], ['2026-11-22', 16]]) {
    optimise(p, ['confirm', 'O1', '--evidence', `review ${day}: first-pass rate n/a; cycle time n/a (${days} days each side)`, '--date', day, '--status', 'fails', '--effect', 'd', '--rule', 'x', '--now', now]);
  }
  assert.deepEqual(facts(), [was, lines + 2]);
  assert.equal(events(p.remote).filter((e) => e.event === 'confirm').length, 6, 'the recorded events stay');
  // One figure makes it a review again.
  optimise(p, ['confirm', 'O1', '--evidence', 'review 2026-11-22: first-pass rate n/a; cycle time 3.0h -> 2.0h (16 days each side)', '--status', 'fails', '--now', now]);
  assert.deepEqual([facts()[0].status, facts()[0].lastConfirmed], ['fails', '2026-11-22']);
  assert.match(refused(p, ['confirm', 'O1', '--evidence', 'x', '--date', '2026-11-09']), /later than 2026-11-06/);
});

test('5: archive keeps the lines and the reason, drops the entry from list, and refuses a confirm or archive of it or of an unknown id', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Old rule', '--effect', 'e', '--evidence', 'r', '--status', 'unclear']);
  optimise(p, ['archive', 'O1', '--reason', 'now a rule in AGENTS.md']);
  const ev = events(p.remote);
  assert.deepEqual(ev.map((x) => x.event), ['add', 'archive']);
  assert.equal(ev[1].reason, 'now a rule in AGENTS.md');
  assert.deepEqual(list(p).entries, []);
  assert.match(refused(p, ['confirm', 'O1', '--evidence', 'x']), /O1/);
  assert.match(refused(p, ['archive', 'O1', '--reason', 'again']), /O1/);
  assert.match(refused(p, ['confirm', 'O9', '--evidence', 'x']), /O9/);
});

test('6: the weight is 1, 0.5 and 0.25 at 0, 7 and 14 days, never more than 1, and the half-life sets the rate', () => {
  const e = { lastConfirmed: '2026-11-06' };
  assert.equal(weight(e, '2026-11-06T23:59:00Z', 7), 1);
  assert.equal(weight(e, '2026-11-13T00:00:00Z', 7), 0.5);
  assert.equal(weight(e, '2026-11-20T00:00:00Z', 7), 0.25);
  assert.equal(weight(e, '2026-11-20T00:00:00Z', 14), 0.5);
  assert.equal(weight(e, '2026-11-01T00:00:00Z', 7), 1, 'a day before the confirmation counts as 0 days');
});

test('6: list gives those weights with the default half-life, and names where the half-life came from', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Batch builds', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--date', '2026-11-06']);
  const w = (now) => list(p, now).entries[0].weight;
  assert.deepEqual([w('2026-11-06T12:00:00Z'), w('2026-11-13T12:00:00Z'), w('2026-11-20T12:00:00Z')], [1, 0.5, 0.25]);
  const j = list(p, '2026-11-13T12:00:00Z');
  assert.deepEqual([j.halfLifeDays, j.halfLifeSource, j.release], [7, 'default', null]);
});

test('7: list orders by weight, states the half-life first, flags only entries below 0.25, shows every field in JSON, and writes nothing', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Old', '--effect', 'eo', '--evidence', 'ro', '--status', 'unclear', '--date', '2026-10-22']);
  optimise(p, ['add', '--option', 'Edge', '--effect', 'ee', '--evidence', 're', '--status', 'works', '--date', '2026-10-23']);
  optimise(p, ['add', '--option', 'Fresh', '--effect', 'ef', '--evidence', 'rf', '--status', 'fails', '--date', '2026-11-06']);
  const before = ledgerTip(p.remote);
  const j = list(p);
  assert.deepEqual(j.entries.map((e) => e.id), ['O3', 'O2', 'O1']);
  assert.deepEqual(j.entries.map((e) => e.flagged), [false, false, true]);
  assert.equal(j.entries[1].weight, 0.25, 'exactly 0.25 is not flagged');
  assert.deepEqual(j.entries[2].evidence, [{ date: '2026-10-22', actor: 'claude:coord', text: 'ro' }]);
  assert.deepEqual(Object.keys(j.entries[0]).sort(), ['effect', 'evidence', 'firstSeen', 'flagged', 'id', 'lastConfirmed', 'option', 'rule', 'status', 'weight']);
  const text = task(p.project, ['optimise', 'list', '--now', NOW]).split('\n');
  assert.equal(text[0], 'half-life 7 days, from the default (the active release sets none)');
  assert.match(text.find((l) => l.startsWith('O1 ')), /re-test or archive/);
  assert.match(text.find((l) => l.startsWith('O2 ')), /^O2\s+0\.250 /);
  assert.doesNotMatch(text.find((l) => l.startsWith('O2 ')), /re-test or archive/);
  assert.equal(text.filter((l) => l.includes('re-test or archive')).length, 1);
  assert.equal(ledgerTip(p.remote), before, 'list wrote to the ledger');
});

test('7: the flag is true exactly below 0.25', () => {
  assert.equal(flagged(0.2499), true);
  assert.equal(flagged(0.25), false);
});

test('8: validate refuses a half-life that is not a positive number, and an unknown key, naming the key', () => {
  const m = (optimisation) => ({ name: 'x', version: '1.0.0', components: {}, optimisation });
  for (const bad of [0, -1, '14', null, Infinity]) assert.throws(() => validate(m({ halfLifeDays: bad })), /optimisation\.halfLifeDays/, String(bad));
  assert.throws(() => validate(m({ halfLife: 3 })), /optimisation\.halfLife is not a setting/);
  validate(m({ halfLifeDays: 14 }));
});

test('8: an invalid inherited half-life is refused even when the project overrides it with a valid one', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'opt-inherit-'));
  writeJson(path.join(root, 'profile/harness.json'), { name: 'profile', version: '1.0.0', optimisation: { halfLifeDays: 0 }, components: {} });
  writeJson(path.join(root, 'project/harness.json'), { extends: '../profile', optimisation: { halfLifeDays: 10 }, components: {} });
  assert.throws(() => loadManifest(path.join(root, 'project')), /optimisation\.halfLifeDays must be a positive number/);
});

test('10: hb task help lists optimise with add, confirm, archive and list', () => {
  const res = run(fresh().project, ['help']);
  const line = res.stdout.split('\n').find((l) => /^ {2}optimise\b/.test(l));
  assert.ok(line, res.stdout);
  for (const sub of ['add', 'confirm', 'archive', 'list']) assert.match(line, new RegExp(`\\b${sub}\\b`));
});
