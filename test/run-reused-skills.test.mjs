// A run whose release reuses the person's own skill copies is checked against those copies: a copy that still matches
// passes, one that changed or went missing blocks the run with one line for it, and the baseline ledger must still
// record every reused key and path the release allows.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { verifyRun } from '../src/archon.mjs';
import { install, verify, verifyReused } from '../src/project.mjs';
import { treeHash, writeFile, writeJson } from '../src/util.mjs';
import { guideText } from './guide-text.mjs';

const R = 'reuse-1.0.0';
const SKILL = { 'my-skill': 'my-skill\n', shared: 'shared skill\n' };
const tool = { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } };
const done = { nodeId: 'done', state: 'completed', execution: { binding: { provider: 'claude', model: { requested: 'opus' } } } };
const sh = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
let base;
let baseline;
let n = 0;

// my-skill is reused on codex alone; shared is reused on claude and codex.
function makeRelease() {
  const dir = path.join(TEST_TMP, 'src', R);
  const files = {
    'claude/hb-x/SKILL.md': 'hb-x\n',
    'archon/hornbook/flow.yaml': 'flow\n',
    'bin/task.mjs': 'task\n',
    'rules/r/rule.md': 'rule\n',
    'skills/my-skill/SKILL.md': SKILL['my-skill'],
    'skills/shared/SKILL.md': SKILL.shared,
  };
  for (const [f, text] of Object.entries(files)) writeFile(path.join(dir, f), text);
  writeJson(path.join(dir, 'release.json'), {
    id: R, content: treeHash(dir), agents: ['claude'], tools: { archon: tool },
    skills: { 'my-skill': { surfaces: ['codex'], reuse: true }, shared: { surfaces: ['claude', 'codex'], reuse: true } },
    gates: { gated: ['done'] }, archon: { models: { gated: { done: { provider: 'claude', model: 'opus' } } } },
  });
  return dir;
}

// The person's own copies, each matching the release; a test changes or removes one after this.
function userCopies() {
  for (const d of ['.agents/skills', '.claude/skills']) fs.rmSync(path.join(process.env.HB_HOME, d), { recursive: true, force: true });
  for (const [d, name] of [['.agents/skills', 'my-skill'], ['.agents/skills', 'shared'], ['.claude/skills', 'shared']]) {
    writeFile(path.join(process.env.HB_HOME, d, name, 'SKILL.md'), SKILL[name]);
  }
}

before(() => {
  // The user's own copies live under HB_HOME here; a Claude config folder in the environment would be read instead.
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.HB_CLAUDE_CONFIG_DIR;
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  const bin = path.join(process.env.HB_HOME, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  try { fs.linkSync(process.execPath, bin); } catch { fs.copyFileSync(process.execPath, bin); }
  const src = makeRelease();
  userCopies();
  base = path.join(TEST_TMP, 'base');
  fs.mkdirSync(base, { recursive: true });
  sh(base, 'init', '-q', '-b', 'main');
  install(base, src);
  sh(base, 'add', '-A');
  sh(base, 'commit', '-qm', 'activate reuse');
  baseline = sh(base, 'rev-parse', 'HEAD');
});

// A copy of the base project, a run worktree at the baseline and a fake Archon, as run-release.test.mjs builds them.
function world() {
  const root = path.join(TEST_TMP, `w${++n}`);
  const p = path.join(root, 'project');
  fs.cpSync(base, p, { recursive: true });
  userCopies();
  const wt = path.join(root, 'wt');
  sh(p, 'worktree', 'add', '-q', '--detach', wt, baseline);
  const runId = `run-${n}`;
  const artifacts = path.join(root, 'artifacts/runs', runId);
  fs.mkdirSync(artifacts, { recursive: true });
  writeJson(path.join(artifacts, 'provenance.json'), { release: R });
  const detailFile = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon.cjs');
  writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detailFile)}, 'utf8')); process.exit(0);`);
  const detail = {
    working_path: wt, transcript_path: path.join(root, 'logs/run.jsonl'), checkout_baseline: { commit: baseline },
    status: 'completed', completed_at: 'now', nodes: [done],
  };
  const run = (change = {}) => {
    writeJson(detailFile, { ...detail, ...change });
    const previous = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
    try { return verifyRun(p, runId, 'gated'); } finally {
      if (previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = previous;
    }
  };
  return { p, wt, run };
}

// Commits a copy of the baseline ledger, edited by `edit`, and returns the new commit.
function ledgerAt(p, edit) {
  const ledger = JSON.parse(sh(p, 'show', `${baseline}:.hornbook/ledger.json`));
  edit(ledger);
  writeJson(path.join(p, '.hornbook/ledger.json'), ledger);
  sh(p, 'add', '-A');
  sh(p, 'commit', '-qm', 'baseline');
  return sh(p, 'rev-parse', 'HEAD');
}

const copyLine = (folder) => `reused skill ${folder}: your own copy changed or is missing; run hb apply`;

test('reused copies that still match pass the run check, on codex alone and on claude and codex', () => {
  const w = world();
  const ledger = JSON.parse(sh(w.p, 'show', `${baseline}:.hornbook/ledger.json`));
  assert.deepEqual(Object.keys(ledger.reused).sort(), ['claude:shared', 'codex:my-skill', 'codex:shared']);
  const r = w.run();
  assert.deepEqual(r.problems, []);
  assert.equal(r.verdict, 'passed');
});

test('a reused copy that changed or went missing blocks the run with one line for that copy', () => {
  const w = world();
  writeFile(path.join(process.env.HB_HOME, '.agents/skills/my-skill/SKILL.md'), 'edited\n');
  fs.rmSync(path.join(process.env.HB_HOME, '.claude/skills/shared'), { recursive: true, force: true });
  const lines = [copyLine('.agents/skills/my-skill'), copyLine('.claude/skills/shared')];
  const r = w.run();
  assert.deepEqual(r.problems.toSorted(), lines.toSorted());
  assert.equal(r.verdict, 'blocked');
  // hb doctor's drift report reads the same check.
  for (const line of lines) assert.ok(verify(w.p).includes(line), line);
});

test('a skill the release reuses but the baseline does not record as reused is still reported by its path', () => {
  const w = world();
  const holds = ledgerAt(w.p, (l) => { delete l.reused['codex:my-skill']; });
  const r = w.run({ checkout_baseline: { commit: holds } });
  assert.ok(r.problems.includes(`the run's baseline ledger does not match release ${R}: .agents/skills/my-skill/SKILL.md`), r.problems.join('\n'));
  assert.equal(r.verdict, 'blocked');
});

test('a reused key the release no longer allows blocks the run with the baseline-mismatch line', () => {
  const w = world();
  const holds = ledgerAt(w.p, (l) => { l.reused['claude:my-skill'] = l.reused['codex:my-skill']; });
  const r = w.run({ checkout_baseline: { commit: holds } });
  assert.ok(r.problems.includes(`the run's baseline ledger does not match release ${R}: claude:my-skill`), r.problems.join('\n'));
  assert.equal(r.verdict, 'blocked');
});

test('a project file changed in the run is still reported as a surface change', () => {
  const w = world();
  writeFile(path.join(w.wt, '.hornbook/rules/r/rule.md'), 'tampered\n');
  const r = w.run();
  assert.deepEqual(r.problems, ['surface changed in run: .hornbook/rules/r/rule.md']);
  assert.equal(r.verdict, 'blocked');
});

test('README, the guide and the workflows page name the reused copy and say to run hb apply', () => {
  // The line the check prints for a copy that is missing, with its folder as the docs write it.
  const line = verifyReused({ reused: { 'codex:doc-skill': 'expected' } })[0];
  assert.equal(line, copyLine('.agents/skills/doc-skill'));
  const text = (file) => fs.readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');
  const docLine = line.replace('.agents/skills/doc-skill', '<folder>');
  for (const file of ['docs/readme-reference.md', 'docs/guide.md', 'docs/workflows.md']) assert.ok((file === 'docs/guide.md' ? guideText() : text(file)).includes(docLine), file);
  assert.match(text('docs/workflows.md'), /^\| Blocked: reused copy \|.*Run hb apply, commit what it writes and run again\. \|$/m);
});
