// Deterministic gate for Archon bash nodes. Runs inside the run's worktree; uses Node built-ins only.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SHARED = '.archon/workflows/harness/.shared';
const sha256 = (d) => createHash('sha256').update(d).digest('hex');
const hashFile = (f) => sha256(fs.readFileSync(f).toString('latin1').replace(/\r\n/g, '\n'));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const die = (msg) => { console.error(`GATE FAILED: ${msg}`); process.exit(1); };

function walk(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    return e.isDirectory() ? walk(path.join(dir, e.name), rel) : [rel];
  });
}

function coreDigest() {
  const plugins = (fs.existsSync('.claude/skills') ? fs.readdirSync('.claude/skills', { withFileTypes: true }) : []).filter((e) => e.isDirectory() && e.name.startsWith('hb-'));
  const paths = [
    ...plugins.flatMap((e) => walk(`.claude/skills/${e.name}`).map((f) => `.claude/skills/${e.name}/${f}`)),
    ...['.harness/bin', '.harness/rules'].flatMap((r) => walk(r).map((f) => `${r}/${f}`)),
    ...walk(SHARED).map((f) => `${SHARED}/${f}`),
  ].sort();
  return sha256(paths.map((p) => `${p}\0${hashFile(p)}\n`).join(''));
}

function verify(release, digest) {
  if (!fs.existsSync('.harness/ledger.json')) die('no .harness/ledger.json; activation is not committed and pushed');
  const ledger = readJson('.harness/ledger.json');
  if (ledger.release !== release) die(`worktree holds ${ledger.release}, workflow expects ${release}; activation not pushed`);
  const drift = Object.entries({ ...ledger.files, ...ledger.preexisting }).filter(([f, h]) => !fs.existsSync(f) || hashFile(f) !== h).map(([f]) => f);
  const roots = ['.archon/workflows/harness', '.harness/bin', ...(fs.existsSync('.harness/rules') ? fs.readdirSync('.harness/rules').map((d) => `.harness/rules/${d}`) : []), ...(fs.existsSync('.claude/skills') ? fs.readdirSync('.claude/skills', { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('hb-')).map((e) => `.claude/skills/${e.name}`) : [])];
  roots.push(...new Set(Object.keys({ ...ledger.files, ...ledger.preexisting }).map((f) => f.match(/^(\.(?:agents|claude)\/skills\/[^/]+)\//)?.[1]).filter(Boolean)));
  for (const root of roots) for (const f of walk(root)) { const rel = `${root}/${f}`; if (!ledger.files[rel] && !ledger.preexisting?.[rel]) drift.push(rel); }
  if (drift.length) die(`harness surfaces drifted: ${drift.join(', ')}`);
  if (coreDigest() !== digest) die('core digest differs from the digest built into this workflow');
  console.log(`harness ${release} verified`);
}

function checks(outDir) {
  const list = Object.entries(readJson(`${SHARED}/checks.json`));
  const results = [];
  for (const [name, command] of list) {
    const res = spawnSync(command, { shell: true, encoding: 'utf8', maxBuffer: 1 << 28 });
    const log = path.join(outDir, `check-${name}.log`);
    fs.writeFileSync(log, `${res.stdout ?? ''}${res.stderr ?? ''}`);
    results.push({ name, command, exitCode: res.status, log });
    console.log(`${res.status === 0 ? 'pass' : 'FAIL'} ${name} (${command})`);
    if (res.status !== 0) console.log(fs.readFileSync(log, 'utf8').slice(-2000));
  }
  fs.writeFileSync(path.join(outDir, 'checks.json'), JSON.stringify(results, null, 2));
  if (!list.length) die('set checks in harness.json');
  if (results.some((r) => r.exitCode !== 0)) process.exit(1);
}

function commits(base) {
  const res = spawnSync('git', ['rev-list', '--count', `${base}..HEAD`], { encoding: 'utf8' });
  if (res.status !== 0) die(`cannot compare with ${base}: ${res.stderr.trim()}`);
  if (Number(res.stdout) === 0) die(`no commits on this branch since ${base}`);
  console.log(`${res.stdout.trim()} commit(s) since ${base}`);
}

function provenance(outDir, runId, workflow, task) {
  const git = (...a) => spawnSync('git', a, { encoding: 'utf8' }).stdout.trim();
  const identity = readJson(`${SHARED}/identity.json`);
  const active = readJson('.harness/active.json');
  if (active.release !== identity.release || active.lockFingerprint !== identity.lockFingerprint) die('active release does not match workflow identity');
  const record = {
    run: runId, workflow, task, baseline: git('rev-parse', 'HEAD'), branch: git('branch', '--show-current'),
    release: identity.release, lockFingerprint: identity.lockFingerprint, builder: active.builder,
    workflowDigest: hashFile(path.join('.archon/workflows/harness', workflow, `${workflow}.yaml`)),
    provider: identity.provider, requestedModel: identity.model, effort: identity.effort,
    node: process.version, startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDir, 'provenance.json'), JSON.stringify(record, null, 2));
  console.log(JSON.stringify({ release: record.release, baseline: record.baseline }));
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'verify') verify(...args);
else if (cmd === 'checks') checks(...args);
else if (cmd === 'commits') commits(...args);
else if (cmd === 'provenance') provenance(...args);
else die(`unknown command ${cmd}`);
