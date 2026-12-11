// DH-1046: hb trust prints the exact Claude Code and Codex trust steps for each named project folder, from the source
// hb doctor uses, and performs none of them: no prompt, no setting, no file, no claude or codex process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { folderInForce } from '../src/claude-config.mjs';
import { claudeTrustStep, codexTrustStep } from '../src/doctor.mjs';
import { trustReport } from '../src/trust.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const HB = 'HB_CLAUDE_CONFIG_DIR';
const ROOT = fs.mkdtempSync(path.join(TEST_TMP, 'trust-'));
const HOME = path.join(ROOT, 'home');
const HB_HOME = path.join(ROOT, 'hb-home');
const WORK = path.join(ROOT, 'work');
const AMBIENT = path.join(ROOT, 'ambient');
const ONE = path.join(ROOT, 'one');
const TWO = path.join(ROOT, 'two');
const BACKLOG = path.join(ROOT, 'backlog-project');
const PLAIN = path.join(ROOT, 'plain');
const MISSING = path.join(ROOT, 'missing');
const BOTH = path.join(ROOT, 'both');
const A_FILE = path.join(ROOT, 'a-file');
for (const dir of [HOME, WORK, AMBIENT, ONE, TWO, PLAIN, BOTH, path.join(BACKLOG, '.harness/bin')]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(ONE, 'hornbook.json'), '{}');
fs.writeFileSync(path.join(TWO, 'hornbook.json'), '{}');
fs.writeFileSync(path.join(BOTH, 'hornbook.json'), '{}');
fs.writeFileSync(path.join(BOTH, 'harness.json'), '{}');
fs.writeFileSync(path.join(BACKLOG, '.harness/bin/task.mjs'), '');
fs.writeFileSync(A_FILE, '');

// A claude or codex command on PATH records that it was started: hb trust must start neither.
const LOG = path.join(ROOT, 'started.log');
const BIN = path.join(ROOT, 'bin');
fs.mkdirSync(BIN);
const STUB = path.join(BIN, 'stub.mjs');
fs.writeFileSync(STUB, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(LOG)}, process.argv[1] + '\\n');\n`);
for (const name of ['claude', 'codex']) {
  fs.writeFileSync(path.join(BIN, name), `#!/bin/sh\nexec "${process.execPath}" "${STUB}" ${name}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(BIN, `${name}.cmd`), `@"${process.execPath}" "${STUB}" ${name}\r\n`);
}
const started = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '');

// The environment of every hb call: an isolated home, and no Claude config variable unless the case sets one. Under Bun its
// transpiler cache is off, since Bun itself would write it under HOME/.bun, which these cases check hb leaves alone.
const env = (extra = {}) => {
  const out = { ...process.env, HOME, USERPROFILE: HOME, HB_HOME, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, HB_JEV_LAUNCHER: '', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
  for (const key of [HB, 'CLAUDE_CONFIG_DIR', 'HB_ACTOR']) delete out[key];
  return { ...out, ...extra };
};
const hb = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', env: env(), windowsHide: true });
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Everything under a folder, so a write anywhere shows: a changed file list, size or content.
const listing = (dir) => {
  if (!fs.existsSync(dir)) return ['(missing)'];
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(d, e.name);
      if (e.isDirectory()) { out.push(`${file}/`); walk(file); } else out.push(`${file} ${fs.statSync(file).size} ${fs.readFileSync(file, 'utf8')}`);
    }
  };
  walk(dir);
  return out;
};
// The stdout the named project folders produce, in the order given, under the config folder line. `named` is the folder
// doctor's Claude step names: none for the default folder, else the folder in force.
const blocks = (config, source, folders, named = null) => [`Claude config folder ${config} (from ${source})`,
  ...folders.map((folder) => `${folder}\nClaude Code: ${claudeTrustStep(named)}\nCodex: ${codexTrustStep}`)].join('\n\n');

test('AC 3: folderInForce is HB_CLAUDE_CONFIG_DIR, else CLAUDE_CONFIG_DIR, else the default, and refuses an unusable HB', () => {
  const fallback = path.join(os.homedir(), '.claude');
  assert.deepEqual(folderInForce({}), { dir: fallback, source: 'default' });
  assert.deepEqual(folderInForce({ CLAUDE_CONFIG_DIR: AMBIENT }), { dir: AMBIENT, source: 'CLAUDE_CONFIG_DIR' });
  assert.deepEqual(folderInForce({ CLAUDE_CONFIG_DIR: 'relative/missing' }), { dir: 'relative/missing', source: 'CLAUDE_CONFIG_DIR' }, 'the ambient folder is never validated');
  assert.deepEqual(folderInForce({ CLAUDE_CONFIG_DIR: AMBIENT, [HB]: WORK }), { dir: WORK, source: HB });
  for (const [value, why] of [['relative', 'which is not an absolute path'], [MISSING, 'which does not exist'], [A_FILE, 'which is not a folder']]) {
    assert.throws(() => folderInForce({ [HB]: value }), new RegExp(`${HB} is .*${why}`), value);
    assert.throws(() => folderInForce({ CLAUDE_CONFIG_DIR: AMBIENT, [HB]: value }), /set HB_CLAUDE_CONFIG_DIR to an existing absolute folder, or unset it to use CLAUDE_CONFIG_DIR or the default/, value);
  }
});

test('AC 1, 2 and 4: the text holds one block per project folder with doctor\'s two steps, and refuses the rest by resolved path', () => {
  const { text, refused } = trustReport([ONE, PLAIN, BACKLOG, TWO], {});
  const fallback = path.join(os.homedir(), '.claude');
  assert.equal(text, blocks(fallback, 'default', [ONE, BACKLOG, TWO]));
  assert.deepEqual(refused, [{ folder: PLAIN, reason: 'is not a project' }]);
  // A folder that does not exist and one whose two manifest names conflict are refused by resolved path too, and when no
  // named folder is a project nothing is printed.
  const none = trustReport([MISSING, A_FILE, BOTH], {});
  assert.equal(none.text, '');
  assert.deepEqual(none.refused.map((r) => r.folder), [MISSING, A_FILE, BOTH]);
  assert.match(none.refused[2].reason, new RegExp(`^cannot be read: both hornbook\\.json and harness\\.json exist in ${esc(BOTH)}`));
  // With HB_CLAUDE_CONFIG_DIR in force the header and the Claude step name it; the step stays doctor's text.
  const own = trustReport([ONE], { [HB]: WORK });
  assert.equal(own.text, blocks(WORK, HB, [ONE], WORK));
});

test('AC 1: hb trust prints the blocks, exits 0 and starts no process or writes nothing', () => {
  const before = [ONE, TWO, HOME, HB_HOME].map((dir) => [dir, listing(dir)]);
  const res = hb('trust', 'one', 'two');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.equal(res.stdout, `${blocks(path.join(HOME, '.claude'), 'default', [ONE, TWO])}\n`);
  assert.equal(started(), '', 'no claude or codex process was started');
  for (const [dir, files] of before) assert.deepEqual(listing(dir), files, `${dir} changed`);
});

test('AC 2: a folder that is not a project is refused on stderr by its resolved path, the others still print, and it exits 1', () => {
  const before = [ONE, TWO, PLAIN, HOME, HB_HOME].map((dir) => [dir, listing(dir)]);
  const res = hb('trust', 'one', 'plain', 'two');
  assert.equal(res.status, 1);
  assert.equal(res.stdout, `${blocks(path.join(HOME, '.claude'), 'default', [ONE, TWO])}\n`);
  assert.equal(res.stderr, `hb: ${PLAIN} is not a project\n`);
  assert.equal(started(), '', 'no claude or codex process was started');
  for (const [dir, files] of before) assert.deepEqual(listing(dir), files, `${dir} changed`);
});

test('AC 2: with no folder named hb trust prints its usage line and exits 2', () => {
  for (const args of [['trust'], ['trust', '--json']]) {
    const res = hb(...args);
    assert.equal(res.status, 2, res.stderr);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'hb: usage: hb trust <folder>...\n');
  }
});

test('AC 3: the output names the Claude config folder in force and its source, and an unusable HB refuses with doctor\'s message', () => {
  for (const [extra, dir, source] of [[{ CLAUDE_CONFIG_DIR: AMBIENT }, AMBIENT, 'CLAUDE_CONFIG_DIR'], [{ [HB]: WORK }, WORK, HB]]) {
    const res = spawnSync(process.execPath, [CLI, 'trust', 'one'], { cwd: ROOT, encoding: 'utf8', env: env(extra), windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, new RegExp(`^Claude config folder ${esc(dir)} \\(from ${source}\\)$`, 'm'));
    assert.ok(res.stdout.includes(`Claude Code: ${claudeTrustStep(dir)}`), res.stdout);
  }
  const bad = spawnSync(process.execPath, [CLI, 'trust', 'one'], { cwd: ROOT, encoding: 'utf8', env: env({ [HB]: 'relative' }), windowsHide: true });
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '', 'nothing is printed on stdout when no folder is valid');
  assert.equal(bad.stderr, `hb: ${HB} is relative, which is not an absolute path; set ${HB} to an existing absolute folder, or unset it to use CLAUDE_CONFIG_DIR or the default Claude config folder\n`);
});

test('Scope: hb --help lists trust, and hb help trust prints its usage and example', () => {
  const help = hb('--help');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^ {2}trust <folder>\.\.\./m);
  const own = hb('help', 'trust');
  assert.equal(own.status, 0, own.stderr);
  assert.match(own.stdout, /^usage: hb trust <folder>\.\.\.\n/);
  assert.match(own.stdout, /^example: hb trust \/path\/to\/shop \/path\/to\/lab$/m);
});
