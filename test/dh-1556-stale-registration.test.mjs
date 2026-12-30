// DH-1556: a checkout whose remote Archon has registered at another folder. hb doctor names that registration with the
// exact relocation command in place of the leftover advice. Only the older engine needs a provider.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { doctor, relocationCommand } from '../src/doctor.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

// The checkout doctor runs in, with the issue's SSH-form origin, and one linked worktree of it.
const CHECKOUT = path.join(TEST_TMP, "demo's checkout");
const LINKED = path.join(TEST_TMP, 'linked');
fs.mkdirSync(CHECKOUT);
git(CHECKOUT, 'init', '-q');
git(CHECKOUT, 'commit', '-q', '--allow-empty', '-m', 'start');
git(CHECKOUT, 'remote', 'add', 'origin', 'git@github.com:Example/Demo');
git(CHECKOUT, 'worktree', 'add', '-q', '--detach', LINKED);

const GONE = path.join(TEST_TMP, 'gone-clone');
const PRESENT = path.join(TEST_TMP, 'old-clone');
fs.mkdirSync(PRESENT);
const REMOTE = 'https://github.com/example/demo.git';
const PARTS = { bin: '/opt/archon/archon', home: '/srv/archon-home', provider: 'codex' };
const UPDATE = `/update-project "demo" "${path.resolve(CHECKOUT)}"`;
const COMMAND = process.platform === 'win32'
  ? `$env:ARCHON_HOME='${PARTS.home}'; $env:DEFAULT_AI_ASSISTANT='codex'; & '${PARTS.bin}' chat '${UPDATE.replaceAll("'", "''")}'`
  : `ARCHON_HOME=${PARTS.home} DEFAULT_AI_ASSISTANT=codex ${PARTS.bin} chat '${UPDATE.replaceAll("'", "'\\''")}'`;
const LEFTOVER = ': remove it in the Archon Web UI';
// Every relocation line says whose registration it is about.
const MARK = "for this checkout's remote";

const probe = {
  platform: 'linux-x64',
  onPath: () => false,
  cli: () => ({ state: 'absent' }),
  origin: () => ({}),
  auth: () => ({ claude: false, codex: false }),
  plugins: () => [],
  claude: () => ({}),
  codexTrusted: () => false,
  claudeHook: () => null,
  local: () => ({ entries: [], skipped: [] }),
  toolInstalled: () => false,
  jevLauncher: () => null,
};

function report(projects, { relocation = () => PARTS, project = CHECKOUT } = {}) {
  const calls = [];
  const external = {
    spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }),
    projects: () => projects,
    ...(relocation && { relocation: () => { calls.push(1); return relocation(); } }),
  };
  const r = doctor(project, { probe, external, env: process.env });
  return { r, calls, archon: r.warnings.filter((w) => w.includes('Archon project')) };
}

// A selected engine with no provider receipt. Only the listing is supplied, so doctor must find the installed tool.
const version = '0.21.2';
const main = path.join(TEST_TMP, "team's new checkout");
const worktree = path.join(TEST_TMP, 'team worktree');
git(TEST_TMP, 'clone', '-q', '--shared', CHECKOUT, main);
git(main, 'remote', 'remove', 'origin');
git(main, 'worktree', 'add', '-q', '--detach', worktree);
const old = path.join(TEST_TMP, 'old');
const second = path.join(TEST_TMP, 'second');
for (const alias of [old, second]) fs.symlinkSync(main, alias, 'junction');
const exe = process.platform === 'win32' ? 'archon.exe' : 'archon';
process.env.HB_HOME = path.join(TEST_TMP, "team's tools");
process.env.ARCHON_HOME = path.join(TEST_TMP, "team's base");
const bin = path.join(process.env.HB_HOME, '.hornbook/tools/archon', version, exe);
const home = path.join(process.env.ARCHON_HOME, 'hornbook-engines', version);
writeFile(bin, '');
const platform = process.platform + '-' + process.arch;
for (const dir of [main, worktree]) {
  writeJson(path.join(dir, '.harness/active.json'), { release: 'demo' });
  writeJson(path.join(dir, '.harness/releases/demo/release.json'), {
    id: 'demo', components: {}, plugins: [], skills: {},
    tools: { archon: { version, bin: { [platform]: exe }, assets: { [platform]: { name: exe } } } },
  });
}
const row = (folder, id = 'p1') => ({ id, name: 'demo', kind: 'git', key: 'demo', path: folder, baseBranch: 'main', default_cwd: folder, default_branch: 'main' });
function selected(rows, project = main) {
  const { r, archon } = report(rows, { project, relocation: null });
  assert.equal(r.archonProjects, undefined);
  return archon;
}

test('moved main checkout gets one provider-free move by ID through the old junction', () => {
  const lines = selected([row(old)]);
  assert.equal(lines.length, 1, lines.join('\n'));
  const [line] = lines;
  assert.ok(line.includes('demo') && line.includes('p1') && line.includes(old) && line.includes(main), line);
  assert.doesNotMatch(line, /remove it|chat|DEFAULT_AI_ASSISTANT/);
  const sh = s => "'" + s.replaceAll("'", "'\\''") + "'";
  const ps = s => "'" + s.replaceAll("'", "''") + "'";
  const unix = `ARCHON_HOME=${sh(home)} ${sh(bin)} project move --project p1 --path ${sh(main)}`;
  const windows = `$env:ARCHON_HOME=${ps(home)}; & ${ps(bin)} project move --project 'p1' --path ${ps(main)}`;
  assert.ok(line.endsWith(process.platform === 'win32' ? windows : unix), line);
  assert.equal(relocationCommand({ bin, home, version }, 'p1', main, 'win32'), windows);
  assert.equal(relocationCommand({ bin, home, version }, 'p1', main, 'linux'), unix);
});

test('a gone registration of this remote gets one line with the exact relocation command and no leftover line', () => {
  const { r, archon } = report([{ name: 'demo', repository_url: REMOTE, default_cwd: GONE }]);
  assert.equal(archon.length, 1, archon.join('\n'));
  const [line] = archon;
  assert.ok(line.includes(MARK), line);
  assert.match(line, /Archon project demo /);
  assert.ok(line.includes(`${GONE}, which is gone`), line);
  assert.ok(line.endsWith(`: ${COMMAND}`), line);
  assert.equal(line.includes(LEFTOVER), false, line);
  assert.equal(r.archonProjects, undefined);
});

test('a present registration says to relocate only when this checkout replaces it, else its own ARCHON_HOME or a worktree', () => {
  const { archon } = report([{ name: 'demo', repository_url: REMOTE, default_cwd: PRESENT }]);
  assert.equal(archon.length, 1, archon.join('\n'));
  const [line] = archon;
  assert.ok(line.includes(MARK), line);
  assert.ok(line.includes(`${PRESENT}, which still exists`), line);
  assert.match(line, /relocate it only if this checkout replaces that clone/);
  assert.match(line, /its own ARCHON_HOME/);
  assert.match(line, /worktree/);
  assert.ok(line.includes(`: ${COMMAND}; otherwise `), line);
  // The clone lies under the test temporary root, which doctor otherwise names as a leftover.
  assert.equal(line.includes('is in a temporary folder'), false, line);
});

test('a relocation command that cannot be built gives the line with the reason and no command', () => {
  const relocation = () => { throw new Error('the Archon home /srv/archon-home holds no provider receipt'); };
  const { r, archon } = report([{ name: 'demo', repository_url: REMOTE, default_cwd: GONE }], { relocation });
  assert.equal(archon.length, 1, archon.join('\n'));
  const [line] = archon;
  assert.ok(line.includes(MARK), line);
  assert.match(line, /Archon project demo /);
  assert.ok(line.includes(GONE), line);
  assert.match(line, /holds no provider receipt/);
  assert.equal(line.includes('/update-project'), false, line);
  assert.equal(r.archonProjects, undefined);
});

test('no relocation line for a project registered here, in the registered clone\'s own worktree, or on another host', () => {
  const here = report([
    { name: 'demo', repository_url: REMOTE, default_cwd: CHECKOUT },
    { name: 'other', repository_url: REMOTE, default_cwd: GONE },
  ]);
  assert.deepEqual(here.archon.filter((w) => w.includes(MARK)), []);
  // A project no relocation line names keeps today's leftover line.
  assert.ok(here.archon.includes(`Archon project other at ${GONE} has no folder${LEFTOVER}; agents: find the probe or scratch run that registered it and give it its own ARCHON_HOME`), here.archon.join('\n'));
  assert.equal(here.calls.length, 0);
  const linked = report([{ name: 'demo', repository_url: REMOTE, default_cwd: CHECKOUT }], { project: LINKED });
  assert.deepEqual(linked.archon.filter((w) => w.includes(MARK)), []);
  const host = report([{ name: 'demo', repository_url: 'https://gitlab.com/example/demo.git', default_cwd: GONE }]);
  assert.deepEqual(host.archon.filter((w) => w.includes(MARK)), []);
  assert.equal(host.calls.length, 0);
  const linkedAlias = path.join(TEST_TMP, 'linked alias');
  fs.symlinkSync(worktree, linkedAlias, 'junction');
  assert.deepEqual(selected([row(old), row(main, 'p2')]), []);
  assert.deepEqual(selected([row(main)]), []);
  assert.deepEqual(selected([row(linkedAlias), row(old, 'p2')], worktree), []);
  assert.doesNotMatch(selected([row(old, '')]).join('\n'), /project move|update-project|remove it/);
  for (const folder of [CHECKOUT, GONE, null])
    assert.doesNotMatch(selected([row(folder)]).join('\n'), /project move|update-project/);
});

test('two registrations of this remote give one line naming both folders and no command', () => {
  const { archon, calls } = report([
    { name: 'demo', repository_url: REMOTE, default_cwd: GONE },
    { name: 'demo-2', repository_url: 'ssh://git@github.com/example/demo/', default_cwd: PRESENT },
  ]);
  assert.equal(archon.length, 1, archon.join('\n'));
  const [line] = archon;
  assert.ok(line.includes(MARK), line);
  assert.ok(line.includes(GONE) && line.includes(PRESENT), line);
  assert.equal(line.includes('/update-project'), false, line);
  assert.equal(line.includes(LEFTOVER), false, line);
  assert.equal(calls.length, 0);
  const aliases = selected([row(old), row(second, 'p2')]);
  assert.equal(aliases.length, 1, aliases.join('\n'));
  assert.ok(aliases[0].includes(old) && aliases[0].includes(second), aliases[0]);
  assert.doesNotMatch(aliases[0], /project move|update-project|remove it/);
});
