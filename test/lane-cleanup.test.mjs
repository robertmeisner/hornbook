import assert from 'node:assert/strict';
import test from 'node:test';
import { exitedGroup } from '../components/backlog/lib/lane-cleanup.mjs';

const group = process.pid, child = group + 1, other = group + 2;
const stat = (pid, state = 'Z', parent = 1, pgid = group, start = 123) =>
  [pid, '(a ) name)', state, parent, pgid, ...Array(16).fill(0), start, 0].join(' ');
const supervisor = stat(group, 'R', 10);
const zombie = stat(child);
const unrelated = stat(other, 'Z', 1, other);

// Each listing selects the table for the stat reads which follow it.
function observe({ first = [zombie], second = first, left = [child], platform = 'linux',
  busy = false, retryUnconfirmed = false, registry = false, tracked = false } = {}) {
  const tables = [first, second];
  let table;
  const files = {
    statSync(file, options) {
      assert.equal(file, 'results.running');
      assert.equal(options.throwIfNoEntry, false);
      return registry ? {} : undefined;
    },
    readdirSync(dir) {
      assert.equal(dir, '/proc');
      const rows = tables.shift();
      if (rows === null) throw Error('cannot list processes');
      table = new Map([supervisor, ...rows].map(row => [row.split(' ')[0], row]));
      return ['self', ...table.keys()];
    },
    readFileSync(file, encoding) {
      assert.equal(encoding, 'utf8');
      const row = table.get(/^\/proc\/(\d+)\/stat$/.exec(file)[1]);
      if (!row.includes(' ')) throw Error('unreadable stat');
      return row;
    },
  };
  return exitedGroup({ left, watch: { busy, state: { retryUnconfirmed } }, draining: 'results.running',
    outside: { left: () => tracked }, files, platform });
}

test('only stable exited children under PID 1 explain a watched group left behind', () => {
  const both = [zombie, stat(other)];
  assert.equal(observe({ left: [child, other], first: both, second: both.toReversed() }), group);
  assert.equal(observe({ first: [zombie, unrelated] }), group);
  for (const [reason, row] of Object.entries({
    live: { first: [stat(child, 'S')] },
    mixed: { left: [child, other], first: [zombie, stat(other, 'R')] },
    unrelated: { first: [unrelated], left: [] },
    parent: { first: [stat(child, 'Z', 2)] },
    empty: { first: [], left: [] },
    supervisorOnly: { first: [], left: [group] },
    unknown: { left: null },
    unavailable: { second: null },
    missing: { second: [] },
    unreadable: { second: [zombie, String(other)] },
    truncated: { first: [zombie, other + ' (lost) Z 1 ' + group] },
    malformed: { second: [stat(child, 'Z', 1, group, '?')] },
    corrupt: { second: [zombie.replace(' 0 ', ' ? ')] },
    joined: { second: both },
    moved: { second: [stat(child, 'Z', 1, other)] },
    reused: { second: [stat(child, 'Z', 1, group, 124)] },
    windows: { platform: 'win32' },
    retry: { busy: true },
    unconfirmed: { retryUnconfirmed: true },
    registry: { registry: true },
    outside: { tracked: true },
  })) assert.equal(observe(row), undefined, reason);
});
