// DH-965: a workflow step run by Claude Code or Codex reads the personal instruction files of whoever starts the run, and hb
// does not stop it. This file keeps the documentation of that gap true: the capabilities row, the guide paragraph and the
// readme-reference pointer say what is read, why hb does not isolate and what was not probed; the Codex fact is checked
// against the real Codex CLI (no model call, no sign-in); and no shipped workflow may set `settingSources`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n'); // CRLF checkouts
const TEST_FILE = 'test/dh-965-personal-instructions.test.mjs';

// ---- Criterion 4: the Codex fact, against the real CLI.
const PERSONAL = 'DH965-PERSONAL-MARKER';
const PROJECT = 'DH965-PROJECT-MARKER';
const TIMEOUT_MS = 60_000;

// null when `codex debug prompt-input` can run here, else the reason the test is skipped.
function codexSkipReason() {
  if (process.platform === 'win32') return 'Windows: codex is a .cmd shim there, which spawnSync cannot start without a shell';
  const help = spawnSync('codex', ['debug', 'prompt-input', '--help'], { encoding: 'utf8', windowsHide: true, timeout: TIMEOUT_MS });
  if (help.error?.code === 'ENOENT') return 'codex is not on PATH';
  if (help.error) return `codex could not be run (${help.error.code})`;
  return help.status === 0 ? null : 'this codex has no `debug prompt-input` command';
}

test('Codex reads the AGENTS.md of CODEX_HOME beside the project AGENTS.md, and only the project one when CODEX_HOME is empty', { skip: codexSkipReason() ?? false }, (t) => {
  const scratch = fs.mkdtempSync(path.join(TEST_TMP, 'codex-'));
  const home = path.join(scratch, 'home');
  const repo = path.join(scratch, 'repo');
  const withPersonal = path.join(scratch, 'codex-home-with-agents');
  const empty = path.join(scratch, 'codex-home-empty');
  for (const d of [home, repo, withPersonal, empty]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(withPersonal, 'AGENTS.md'), `${PERSONAL}\n`);
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), `${PROJECT}\n`);
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo, windowsHide: true }).status, 0, 'git init of the scratch repository');
  // Scratch HOME and USERPROFILE too: Codex reads skills under $HOME/.agents whatever CODEX_HOME is, and the person's own must stay unread.
  const input = (codexHome) => {
    const r = spawnSync('codex', ['debug', 'prompt-input'], {
      cwd: repo, encoding: 'utf8', windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: codexHome },
    });
    return r.error?.code === 'ETIMEDOUT' ? null : r;
  };
  const withAgents = input(withPersonal);
  const without = input(empty);
  if (!withAgents || !without) return t.skip(`codex debug prompt-input did not answer within ${TIMEOUT_MS / 1000} seconds`);
  // Failure messages carry the exit status and the markers' presence, never the raw prompt input.
  assert.equal(withAgents.status, 0, `codex debug prompt-input exited ${withAgents.status} with an AGENTS.md in CODEX_HOME`);
  assert.equal(without.status, 0, `codex debug prompt-input exited ${without.status} with an empty CODEX_HOME`);
  assert.equal(withAgents.stdout.includes(PERSONAL), true, 'the AGENTS.md of CODEX_HOME reaches the model-visible input');
  assert.equal(withAgents.stdout.includes(PROJECT), true, 'the project AGENTS.md reaches the model-visible input beside it');
  assert.equal(without.stdout.includes(PERSONAL), false, 'an empty CODEX_HOME drops the personal marker');
  assert.equal(without.stdout.includes(PROJECT), true, 'an empty CODEX_HOME keeps the project marker');
});

// ---- Criterion 5: no shipped workflow sets settingSources, with or without the #hb-claude marker.
// The shipped workflows write Claude-only node keys as `#hb-claude key: value` lines that `hb build` renders for Claude.
const SETTING_SOURCES = /^[ \t]*(?:#hb-claude[ \t]+)?settingSources[ \t]*:/m;

function yamlFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return yamlFiles(p);
    return /\.ya?ml$/.test(e.name) ? [p] : [];
  });
}

test('the settingSources pattern matches a plain key and a #hb-claude key, and nothing else', () => {
  assert.match('    settingSources: [project]\n', SETTING_SOURCES, 'a plain key');
  assert.match('    #hb-claude settingSources: [project]\n', SETTING_SOURCES, 'a key behind the #hb-claude marker');
  assert.match('settingSources:\n  - project\n', SETTING_SOURCES, 'a key with its value on the next lines');
  assert.doesNotMatch('    # settingSources: [project]\n', SETTING_SOURCES, 'an ordinary comment');
  assert.doesNotMatch('    prompt: |\n      the settingSources key is documented\n', SETTING_SOURCES, 'a mention in a prompt');
  assert.doesNotMatch('    #hb-claude skills: [hb-guide]\n', SETTING_SOURCES, 'another #hb-claude key');
});

test('no shipped workflow under components/workflows sets settingSources', () => {
  const files = yamlFiles(path.join(ROOT, 'components/workflows'));
  assert.ok(files.length > 0, 'the scan found no workflow YAML: it is not reading components/workflows');
  const hits = files.filter((f) => SETTING_SOURCES.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f).split(path.sep).join('/'));
  assert.deepEqual(hits, [], `${hits.join(', ')} sets settingSources. docs/capabilities.md (the row "Personal instruction files in workflow steps") and the "Personal instruction files" paragraph of docs/guide/models.md say hb sets none and why; update both with the change.`);
});

// ---- Criteria 1 to 3: the documentation.
const sentence = (text, from) => text.slice(text.indexOf(from));
const paragraphs = (file) => read(file).split(/\n{2,}/);

// The statements of criterion 3, which the row's Mechanism cell and the guide paragraph both carry.
const LIMITS = [
  ['HB_CLAUDE_CONFIG_DIR is ignored for a DeepSeek release and for runs started from hb serve', /`HB_CLAUDE_CONFIG_DIR` is ignored for a DeepSeek release and for runs started from `hb serve`/],
  ['CODEX_HOME leaves the skills under ~/.agents/skills in place', /`CODEX_HOME` leaves (?:the person's|your) skills under `~\/\.agents\/skills` in place/],
];
const NOT_PROBED = [
  ['an ambient CODEX_HOME in a live Codex step', 'an ambient `CODEX_HOME` in a live Codex step'],
  ['a provider-wide Archon settingSources for loop steps', 'a provider-wide Archon `settingSources` for loop steps'],
  ['a CLAUDE.md in a parent folder of the worktree', 'a `CLAUDE.md` in a parent folder of the worktree'],
];
function assertLimits(where, text) {
  for (const [name, re] of LIMITS) assert.match(text, re, `${where} says ${name}`);
  assert.match(text, /Not probed:/, `${where} has a "Not probed:" sentence`);
  const tail = sentence(text, 'Not probed:'); // the last sentence of both texts
  for (const [name, phrase] of NOT_PROBED) assert.ok(tail.includes(phrase), `${where} lists as not probed: ${name}`);
}

const behaviorRows = () => {
  const text = read('docs/capabilities.md');
  const rows = text.slice(text.indexOf('## Behavior map')).split('\n').filter((l) => l.startsWith('| '));
  return rows.map((l) => l.replace(/^\| /, '').replace(/ \|$/, '').split(' | '));
};

test('docs/capabilities.md has exactly one Gap row for personal instruction files that names the files and the routes', () => {
  const rows = behaviorRows().filter(([behavior]) => /personal instruction files/i.test(behavior));
  assert.equal(rows.length, 1, 'exactly one behavior-map row is about personal instruction files');
  const [behavior, state, mechanism, verification, ...rest] = rows[0];
  assert.deepEqual(rest, [], 'the row has four cells');
  assert.equal(behavior, 'Personal instruction files in workflow steps');
  assert.equal(state, 'Gap');
  assert.match(mechanism, /`CLAUDE\.md` of the run's Claude config folder/);
  assert.match(mechanism, /instruction files of `CODEX_HOME` \(`AGENTS\.md` or `AGENTS\.override\.md`; default `~\/\.codex`\)/);
  assert.match(mechanism, /To avoid it, `HB_CLAUDE_CONFIG_DIR`.*?and `CODEX_HOME`/, 'the row names HB_CLAUDE_CONFIG_DIR and CODEX_HOME as the ways to avoid it');
  assert.ok(verification.includes(TEST_FILE), 'the Verification cell names this test');
  assert.match(verification, /no live Claude or Codex step was run/);
  assertLimits('the capabilities row', mechanism);
});

const guideParagraph = () => {
  const all = paragraphs('docs/guide/models.md');
  const at = all.findIndex((p) => p.startsWith('**Personal instruction files.**'));
  return { all, at, text: all[at] };
};

test('the guide paragraph on personal instruction files follows the Claude config folder paragraph and gives the three reasons', () => {
  const { all, at, text } = guideParagraph();
  assert.notEqual(at, -1, 'docs/guide/models.md has a **Personal instruction files.** paragraph');
  assert.equal(all.filter((p) => p.startsWith('**Personal instruction files.**')).length, 1, 'there is one such paragraph');
  assert.ok(all[at - 1].startsWith('**Claude config folder.**'), 'it directly follows the Claude config folder paragraph');
  for (const name of ['CLAUDE.md', 'AGENTS.md', 'AGENTS.override.md', 'HB_CLAUDE_CONFIG_DIR', 'CODEX_HOME']) assert.ok(text.includes(name), `the paragraph names ${name}`);
  assert.match(text, /Archon ignores a per-node `settingSources` on loop steps such as `implement`/, 'reason 1');
  assert.match(text, /Codex has no switch that drops the personal instruction files and keeps the project's/, 'reason 2');
  assert.match(text, /a fresh `CODEX_HOME` holds no sign-in/, 'reason 3');
  assertLimits('the guide paragraph', text);
});

test('docs/readme-reference.md points to the guide paragraph in one sentence after its HB_CLAUDE_CONFIG_DIR paragraph', () => {
  const all = paragraphs('docs/readme-reference.md');
  const at = all.findIndex((p) => p.startsWith('`HB_CLAUDE_CONFIG_DIR` runs hb\'s AI steps'));
  assert.notEqual(at, -1, 'readme-reference.md has the HB_CLAUDE_CONFIG_DIR paragraph');
  const pointer = all[at + 1];
  assert.match(pointer, /personal instruction files/i, 'the next paragraph is about personal instruction files');
  assert.match(pointer, /\]\(guide\/models\.md#[a-z-]+\)/, 'it links the guide');
  assert.equal(pointer.split(/(?<=\.)\s+(?=[A-Z`])/).length, 1, 'it is one sentence');
});
