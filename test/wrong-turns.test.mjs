// DH-3065: a mistyped word, a missing or lower-case task id, a subfolder or an unknown component gets a short answer that
// names the right command, before anything is written.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, setup } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { statePath, stateRel, workflowFile } from '../src/names.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const { project } = setup(1);
const sub = path.join(project, 'docs', 'deep');
fs.mkdirSync(sub, { recursive: true });
writeJson(path.join(project, 'hornbook.json'), { name: 'shop', version: '1.0.0', agents: ['claude'], checks: { ok: 'node -e 0' }, components: Object.fromEntries(['core', 'mine'].map((id) => [id, { kind: 'skills', source: { type: 'local', path: './own' } }])) });
writeFile(workflowFile(project, 'hornbook-task', 'installed'), 'name: hornbook-task\n');
// The record of what the release installed, so hb trusts the task script and answers through it.
const installed = [...walk(statePath(project, 'bin')).map((f) => `${stateRel(project, 'bin')}/${f}`), path.relative(project, workflowFile(project, 'hornbook-task', 'installed')).split(path.sep).join('/')];
writeJson(statePath(project, 'ledger.json'), { release: 'test', files: Object.fromEntries(installed.map((f) => [f, hashFile(path.join(project, f))])), preexisting: {}, reused: {} });
const env = { ...process.env, HB_HOME: path.join(TEST_TMP, 'home') };

// Every file of the project and its refs: an answer to a wrong turn writes none of them.
const contents = () => fs.readdirSync(project, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.includes(`${path.sep}.git`))
  .map((e) => path.join(e.parentPath, e.name)).sort().map((f) => `${f} ${fs.readFileSync(f, 'base64')}`)
  .concat(git(project, 'for-each-ref', '--format=%(refname) %(objectname)'));

const ROOT = new RegExp(`--project ["']?${fs.realpathSync(project).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}["']?`);
const TURNS = [
  [['taks'], /\bhb task\b|did you mean task\?/],
  [['run'], /\bhb run hornbook-task --task <id>/],
  [['run', 'hornbok-task'], /\bhb run hornbook-task\b/],
  [['activate'], /\bhb activate <release-id>/],
  [['guide', 'landng'], /\bhb guide landing\b/],
  [['deliver'], /\bhb deliver <id> --as <host>:<name>/],
  [['deliver', 'dh-1'], /\bhb deliver DH-1 --as <host>:<name>/],
  [['task'], /\bhb task list\b.*\bhb task help\b/],
  [['task', 'shwo', 'DH-1'], /\bhb task show DH-1\b/],
  [['task', 'show'], /\bhb task show <id>/],
  [['task', 'show', 'dh-1'], /\bhb task show DH-1\b/],
  [['lane', 'prp'], /\bhb lane prep\b/],
  [['component', 'enable'], /\bhb component enable <id>/],
  [['component', 'set'], /\bhb component set <id> <key> <json>/],
  // `core` is two letters from `nope`: hb names no component to switch off or remove, only the ones there are.
  [['component', 'disable', 'nope'], /'nope'.*its components: core, mine; run hb component disable <id>$/],
  [['component', 'remove', 'nope'], /'nope'.*its components: core, mine; run hb component remove <id>$/],
  [['init'], ROOT, sub],
  [['doctor'], ROOT, sub],
  [['brief'], ROOT, sub],
  [['task', 'list'], ROOT, sub],
];

test('each wrong turn is answered in at most two lines with the right command, and the project stays as it was', () => {
  const wrong = [];
  for (const [args, names, cwd = project] of TURNS) {
    const before = contents();
    const r = spawnSync(process.execPath, [HB, ...args], { cwd, encoding: 'utf8', env, windowsHide: true });
    const said = (r.stdout + r.stderr).trimEnd(), lines = said.split(/\r?\n/), where = `hb ${args.join(' ')}${cwd === sub ? ' in a subfolder' : ''}`;
    if (r.status === 0) wrong.push(`${where}: exits 0`);
    if (lines.length > 2) wrong.push(`${where}: ${lines.length} lines`);
    if (/undefined/.test(said)) wrong.push(`${where}: says undefined`);
    if (!names.test(said)) wrong.push(`${where}: does not name ${names}: ${lines.slice(0, 2).join(' / ').slice(0, 300)}`);
    if (contents().join('\n') !== before.join('\n')) wrong.push(`${where}: changed the project`);
  }
  assert.deepEqual(wrong, []);
});

test('a project named with --project, and a folder of its own Git checkout, are no subfolder', () => {
  const own = path.join(project, 'vendor');
  fs.mkdirSync(own);
  git(own, 'init', '-q', '-b', 'main');
  for (const [cwd, args] of [[own, ['brief', '--no-fetch']], [sub, ['brief', '--no-fetch', '--project', sub]]]) {
    const r = spawnSync(process.execPath, [HB, ...args], { cwd, encoding: 'utf8', env, windowsHide: true });
    assert.match(r.stdout, /no harness yet/, r.stderr);
  }
});
