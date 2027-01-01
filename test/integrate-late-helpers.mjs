// What the integrate-late-*.test.mjs files share: a landing hb was stopped in, whose run goes on, ends without a record or
// is gone from every Archon home. Each file holds one situation and runs alone.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './backlog-helpers.mjs';
import { COORD, archon as archonBin, fixture, hb, integrate, journal, journalDir, useArchon, verifies } from './integrate-helpers.mjs';
import { engineHome } from '../src/archon-home.mjs';

export const said = (r) => `${r.stdout}${r.stderr}`;
export const bases = (p) => git(p.project, 'branch', '--list', 'hb/integrate-base/*', '--format=%(refname:short)').split('\n').filter(Boolean);
export const closing = (run) => `hb run --check ${run} --close --as ${COORD}`;

// A landing inside this process whose run goes on without hb, with its temp folder in memory where hb gives one (Linux).
// `adrift` runs the landing; `seen` is what is left of it, `finish` lets the run end and checks it with hb.
export function adrift(t) {
  const p = fixture();
  const archon = useArchon(p, 'adrift');
  const at = (name) => path.join(archon.state, name);
  fs.mkdirSync(at('shm'));
  const env = { HB_TEST_MEMORY_TMP_ROOT: at('shm'), HB_TEST_DISK_FREE_BYTES: String(8e9) };
  Object.assign(process.env, env);
  t.after(() => { for (const name of Object.keys(env)) delete process.env[name]; });
  // The run's process is one that lives through the test and is not hb's own.
  fs.writeFileSync(at('owner.json'), JSON.stringify({ pid: process.ppid }));
  const owners = () => fs.readdirSync(at('shm'), { recursive: true }).filter((f) => path.basename(f) === 'owner.json')
    .map((f) => JSON.parse(fs.readFileSync(path.join(at('shm'), f), 'utf8')).pid);
  return {
    p, archon, at,
    silence: (on) => (on ? fs.writeFileSync(at('silent'), '') : fs.rmSync(at('silent'), { force: true })),
    seen: (run) => ({ phase: journal(p, run).phase, bases: bases(p), owners: owners() }),
    lands(run) {
      const checked = hb(p, ['run', '--check', run, '--as', COORD]);
      assert.equal(checked.status, 0, said(checked));
      assert.equal(verifies(p).length, 1);
      assert.deepEqual(bases(p), []);
    },
  };
}

// DH-3159: a landing hb was stopped in, whose run ends without provenance.json or is gone from every Archon home.
export async function cutOff(t) {
  const a = adrift(t);
  const signals = new EventEmitter();
  const { run } = await integrate(a.p, COORD, { signals, onNamed: () => setImmediate(() => signals.emit('SIGTERM')) });
  // The home a real engine makes for the run it starts.
  fs.mkdirSync(engineHome(path.basename(path.dirname(archonBin))), { recursive: true });
  const file = path.join(journalDir(a.p), `${run}.json`);
  const read = () => fs.readFileSync(file, 'utf8');
  const saved = read(), { base } = journal(a.p, run);
  assert.deepEqual([JSON.parse(saved).phase, bases(a.p)], ['running', [base]]);
  return {
    ...a, run, base, file,
    // What Archon says of the run from now on: a status, or null once it no longer holds it. The next run gets its own id.
    engine(status) {
      const db = JSON.parse(fs.readFileSync(a.at('db.json'), 'utf8'));
      const { [run]: detail = db.kept, ...details } = db.details;
      fs.writeFileSync(a.at('db.json'), JSON.stringify({ n: 1, kept: detail, runs: status ? [{ ...db.runs[0], status }] : [], details: status ? { ...details, [run]: { ...detail, status } } : details }));
    },
    say: (...args) => hb(a.p, ['run', ...args]),
    // The run's own record, as the stand-in writes it or, with `cut`, as a stopped write leaves it.
    record(cut = false) {
      const { release, lockFingerprint, builder } = JSON.parse(fs.readFileSync(path.join(a.p.project, '.harness/active.json'), 'utf8'));
      const { message, target } = JSON.parse(saved), dir = a.at(`arch/artifacts/runs/${run}`);
      const text = JSON.stringify({ run, workflow: 'hornbook-integrate', task: message, release, lockFingerprint, builder, baseline: target });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'provenance.json'), cut ? text.slice(0, 40) : text);
    },
    // The journal as another moment left it, with its base branch.
    journalAt(change) {
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), ...change }));
      if (!bases(a.p).length) git(a.p.project, 'branch', base, JSON.parse(saved).target);
      return read();
    },
    unchanged(before, why) { assert.equal(read(), before, why); assert.deepEqual(bases(a.p), [base], why); },
    // The task is free: a new landing starts and lands.
    async landsAnew() {
      assert.deepEqual(bases(a.p), []);
      a.archon.mode('merge');
      assert.equal((await integrate(a.p)).verdict, 'passed');
      assert.equal(verifies(a.p).length, 1);
    },
  };
}
