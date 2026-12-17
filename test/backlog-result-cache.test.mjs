// DH-1272: hb task list, show and status answer from a stored result while nothing the answer depends on has changed.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { sharedWorkflowFile, statePath } from '../components/backlog/lib/names.mjs';
import { fixtures, git, run, tmp } from './backlog-helpers.mjs';

// Every read fetches, so a test never depends on the age of its fixture's last fetch.
const ENV = { HB_FETCH_WINDOW: '0' };
// A marker that is valid JSON, so a status --json hit can add its `now` to it.
const MARKER = `${JSON.stringify({ marker: 'DH-1272-MARKER' }, null, 2)}\n`;

const cacheRoot = (p) => path.join(commonDir(p), 'hb/cache');
// Every result entry of every script-hash folder, as absolute paths.
const entries = (p) => (fs.existsSync(cacheRoot(p)) ? fs.readdirSync(cacheRoot(p)) : [])
  .flatMap((d) => (fs.statSync(path.join(cacheRoot(p), d)).isDirectory() ? fs.readdirSync(path.join(cacheRoot(p), d)).filter((f) => /^result-[0-9a-f]{64}\.json$/.test(f)).map((f) => path.join(cacheRoot(p), d, f)) : []));
const dropEntries = (p) => { for (const f of entries(p)) fs.rmSync(f); };
const read = (p, args, options = {}) => {
  const res = run(p, args, { env: ENV, ...options });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
};
// A read and the entries it adds.
function reading(p, args, options) {
  const before = new Set(entries(p));
  const out = read(p, args, options);
  return { out, added: entries(p).filter((f) => !before.has(f)) };
}
// The one entry a read adds.
function stored(p, args, options) {
  const { out, added } = reading(p, args, options);
  assert.equal(added.length, 1, `entries added by ${args.join(' ')}`);
  return { out, file: added[0] };
}
const mark = (file) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), output: MARKER }));
// A status --json printed at another time differs only in `now`.
const same = (out) => { try { const { now, ...rest } = JSON.parse(out); return rest; } catch { return out; } };

test('hit: a list --json read stores an entry, and the next read prints the entry it finds', () => {
  const { project } = fixtures.tasks(1);
  const { file } = stored(project, ['list', '--json']);
  mark(file);
  assert.equal(read(project, ['list', '--json']), MARKER);
});

// DH-1578: hb ui reads its list at a pinned commit, so a --ref naming a full commit id answers from its stored entry.
test('hit: a list --json --ref <full commit id> read stores an entry, and the next identical read prints the entry it finds', () => {
  const { project } = fixtures.tasks(1);
  const args = ['list', '--json', '--ref', git(project, 'rev-parse', 'origin/hb/backlog')];
  const { file } = stored(project, args);
  mark(file);
  assert.equal(read(project, args), MARKER);
});

test('bypass: --now, --ref and --out read afresh', () => {
  const { project } = fixtures.tasks(1);
  const { out, file } = stored(project, ['list', '--json']);
  mark(file);
  for (const extra of [['--now', new Date().toISOString()], ['--ref', 'origin/hb/backlog']]) {
    const got = read(project, ['list', '--json', ...extra]);
    assert.ok(!got.includes('DH-1272-MARKER'), extra[0]);
    assert.equal(got, out, extra[0]);
  }
  const target = path.join(tmp(), 'list.json');
  assert.equal(read(project, ['list', '--json', '--out', target]), '');
  assert.equal(fs.readFileSync(target, 'utf8'), out);
});

// Each change moves one part of the key: the ledger commit, a task branch, the integration branch, the release files the
// fast-lane proposal reads, and the task script itself (run as a program from a changed copy). It passes with no result
// cache too: a read that stores nothing adds no entry before or after the change.
describe('a changed input is never answered from the stored entry', () => {
  const changes = (project) => {
    const pushOnto = (branch) => {
      const commit = git(project, 'commit-tree', `origin/${branch}^{tree}`, '-p', `origin/${branch}`, '-m', `move ${branch}`);
      git(project, 'push', '-q', 'origin', `${commit}:refs/heads/${branch}`);
    };
    const release = statePath(project, 'releases', 'r1');
    return [
      ['ledger commit', () => read(project, ['new', 'Another task'], { as: 'claude:coord' })],
      ['task branch', () => pushOnto('hb/task/DH-1')],
      ['integration branch', () => pushOnto('main')],
      ['release.json', () => {
        fs.mkdirSync(release, { recursive: true });
        fs.writeFileSync(statePath(project, 'active.json'), JSON.stringify({ release: 'r1' }));
        fs.writeFileSync(path.join(release, 'release.json'), JSON.stringify({ checks: 'none' }));
      }],
      ['checks-declaration.json', () => {
        const file = sharedWorkflowFile(release, 'checks-declaration.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ checks: 'none', file: 'hornbook.json', line: '"checks": "none"' }));
      }],
      ['script hash', () => fs.appendFileSync(statePath(project, 'bin/task.mjs'), '// changed copy\n'), { cli: true }],
    ];
  };
  for (const args of [['list', '--json'], ['show', 'DH-1', '--json'], ['status', 'DH-1', '--json']]) {
    test(args[0], () => {
      const { project } = fixtures.claimed();
      let options = {};
      for (const [name, change, after = options] of changes(project)) {
        dropEntries(project);
        const first = reading(project, args, options).added;
        for (const file of first) mark(file);
        change();
        options = after;
        const { out: cached, added } = reading(project, args, options);
        assert.ok(!cached.includes('DH-1272-MARKER'), name);
        // The entry is replaced: the changed read stores one of its own.
        assert.equal(added.length, first.length, name);
        fs.rmSync(cacheRoot(project), { recursive: true, force: true });
        assert.deepEqual(same(cached), same(read(project, args, options)), name);
      }
    });
  }
});

test('lease: status --json stores the lease expiry as its limit, shows the time of a hit and misses after the expiry', (t) => {
  const { project } = fixtures.claimed();
  const args = ['status', 'DH-1', '--json'];
  const { out, file } = stored(project, args);
  const { lease } = JSON.parse(out);
  assert.equal(lease.expired, false);
  const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(entry.validUntil, lease.expires);
  // The stored answer gets a field of its own, so the next read shows whether it came from the entry.
  fs.writeFileSync(file, JSON.stringify({ ...entry, output: `${JSON.stringify({ ...JSON.parse(entry.output), fromEntry: true }, null, 2)}\n` }));
  const before = Date.parse(lease.expires) - 60000;
  t.mock.timers.enable({ apis: ['Date'], now: before });
  const hit = JSON.parse(read(project, args));
  assert.equal(hit.fromEntry, true);
  assert.equal(hit.now, new Date(before).toISOString());
  t.mock.timers.setTime(Date.parse(lease.expires) + 1000);
  const late = JSON.parse(read(project, args));
  assert.equal(late.fromEntry, undefined);
  assert.equal(late.lease.expired, true);
  assert.equal(late.now, new Date(Date.parse(lease.expires) + 1000).toISOString());
});

test('safety: a damaged or deleted entry is a miss, a refused read stores nothing, and a folder keeps 20 entries', () => {
  const { project } = fixtures.tasks(1);
  const args = ['list', '--json'];
  const { out: want, file } = stored(project, args);
  const damage = [
    ['corrupt', () => fs.writeFileSync(file, '{"key": not json')],
    ['truncated', () => fs.writeFileSync(file, fs.readFileSync(file).subarray(0, Math.floor(fs.statSync(file).size / 2)))],
    ['deleted', () => fs.rmSync(file)],
  ];
  for (const [name, act] of damage) {
    assert.ok(fs.existsSync(file), `an entry exists before the ${name} case`);
    act();
    assert.equal(read(project, args), want, name);
  }
  const before = entries(project);
  const refused = run(project, ['status', 'DH-99', '--json'], { env: ENV });
  assert.notEqual(refused.status, 0);
  assert.deepEqual(entries(project), before);
  dropEntries(project);
  // 25 distinct reads that succeed: --status refuses an unknown stage (DH-2291), so each spells REFINING in its own mix of cases.
  const spelling = (i) => [...'refining'].map((c, b) => ((i >> b) & 1 ? c.toUpperCase() : c)).join('');
  for (let i = 0; i < 25; i++) read(project, ['list', '--status', spelling(i)]);
  assert.equal(entries(project).length, 20);
});
