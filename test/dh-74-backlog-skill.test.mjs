import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { writeJson } from '../src/util.mjs';
import { runSync } from '../components/backlog/task.mjs';
import {
  NORMATIVE_FIELDS, NORMATIVE_SECTIONS, SECTIONS, markerGaps, parseTask, proposalProblems, renderTask, taskVersion,
} from '../components/backlog/lib/format.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const read = (file) => readFileSync(path.join(repo, file), 'utf8');
const SKILL = 'components/delivery/skills/hb-delivery/SKILL.md';
const BACKLOG = 'components/delivery/skills/hb-delivery/backlog.md';
const BOARD = 'components/delivery/skills/hb-delivery/board.md';
const PLAYBOOK = 'components/delivery/skills/hb-delivery/coordinator-playbook.md';
const EXAMPLES = 'components/delivery/skills/hb-delivery/receipt-examples.md';
const NEW_REFERENCES = [BACKLOG, BOARD];

// The one complete task file the backlog reference teaches; captured without its closing fence.
function completeExample() {
  const text = read(BACKLOG);
  const at = text.indexOf('### Complete example');
  assert.ok(at >= 0, 'backlog.md holds the complete example');
  const fence = text.slice(at).match(/```markdown\n([\s\S]*?)\n```/);
  assert.ok(fence, 'the example is a markdown fence');
  return `${fence[1]}\n`;
}

test('AC1: one hb-delivery skill covers delivery and backlog work and links every reference', () => {
  const skill = read(SKILL);
  const description = skill.match(/^description: (.*)$/m)?.[1] ?? '';
  for (const term of ['backlog', 'creating', 'editing', 'splitting', 'groom', 'board']) {
    assert.match(description, new RegExp(term, 'i'), `description names ${term}`);
  }
  assert.match(skill, /\[Managing the backlog\]\(backlog\.md\)/);
  assert.match(skill, /\[Viewing the backlog on a scratch board\]\(board\.md\)/);
  assert.match(skill, /\[coordinator playbook\]\(coordinator-playbook\.md\)/);
  const plugin = JSON.parse(read('components/delivery/.claude-plugin/plugin.json'));
  assert.equal(plugin.name, 'hb-delivery');
  assert.match(plugin.description, /backlog/i);
  assert.match(plugin.description, /board/i);
  // The backlog material is part of hb-delivery, not a second skill.
  for (const entry of readdirSync(path.join(repo, 'components/delivery/skills'))) {
    assert.doesNotMatch(entry, /backlog|board/i, `no separate ${entry} skill`);
  }
  assert.match(read(PLAYBOOK), /\[receipt examples\]\(receipt-examples\.md\)/);
});

test('AC1: both hosts ship hb-delivery with every reference unchanged', async () => {
  const dir = mkdtempSync(path.join(TEST_TMP, 'hb-dh74-'));
  const component = (name) => path.resolve(repo, 'components', name);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: component('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: component('policy') } },
      delivery: { kind: 'plugin', source: { type: 'local', path: component('delivery') }, codexSkills: ['hb-delivery'] },
    },
  });
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const names = ['SKILL.md', 'backlog.md', 'board.md', 'coordinator-playbook.md', 'receipt-examples.md'];
  for (const surface of ['claude/hb-delivery/skills/hb-delivery', 'skills/hb-delivery']) {
    for (const name of names) {
      const shipped = readFileSync(path.join(built.dir, surface, name), 'utf8');
      assert.equal(shipped, read(`components/delivery/skills/hb-delivery/${name}`), `${surface}/${name}`);
    }
  }
  const guide = read('docs/guide.md');
  for (const [projectPath, releasePath] of [
    ['.agents/skills/hb-delivery/board.md', 'skills/hb-delivery/board.md'],
    ['.claude/skills/hb-delivery/skills/hb-delivery/board.md', 'claude/hb-delivery/skills/hb-delivery/board.md'],
  ]) {
    assert.ok(guide.includes(projectPath), `guide documents ${projectPath}`);
    assert.equal(readFileSync(path.join(built.dir, releasePath), 'utf8'), read(BOARD));
  }
  for (const surface of ['claude', 'skills']) {
    for (const entry of readdirSync(path.join(built.dir, surface), { withFileTypes: true })) {
      if (entry.isDirectory()) assert.doesNotMatch(entry.name, /backlog|board/i, `${surface} ships one backlog skill`);
    }
  }
});

test('AC2: the documented example parses whole and round-trips byte for byte', () => {
  const raw = completeExample();
  assert.deepEqual(proposalProblems(raw), []);
  assert.deepEqual(markerGaps(raw), []);
  const parsed = parseTask(raw);
  assert.equal(renderTask(parsed.meta, parsed.sections), raw);
  assert.equal(taskVersion(parseTask(renderTask(parsed.meta, parsed.sections))), taskVersion(parsed));
  for (const field of NORMATIVE_FIELDS) {
    const value = parsed.meta[field];
    assert.ok(value !== undefined && value !== '' && (!Array.isArray(value) || value.length), `example sets ${field}`);
  }
  for (const section of NORMATIVE_SECTIONS) assert.ok(parsed.sections[section].length, `example fills ${section}`);
  assert.match(raw, /^milestone: /m);
  assert.match(raw, /^priority: /m);
});

test('AC2: the format table and the example match the parser headings and markers', () => {
  const text = read(BACKLOG);
  const table = [...text.matchAll(/^\| ([^|]+?) \| `([^`]+)` \|/gm)].map(([, title, marker]) => [title.trim(), marker]);
  assert.deepEqual(table, Object.values(SECTIONS).map((s) => [s.title, s.marker]));
  const raw = completeExample();
  for (const section of Object.values(SECTIONS)) {
    if (section.marker === 'SECTION:FINAL_SUMMARY') continue;
    assert.ok(raw.includes(`## ${section.title}`), `example heading ${section.title}`);
    assert.ok(raw.includes(`<!-- ${section.marker}:BEGIN -->`), `example opens ${section.marker}`);
    assert.ok(raw.includes(`<!-- ${section.marker}:END -->`), `example closes ${section.marker}`);
  }
});

test('AC2: the backlog reference follows the parser, the configured target and the supported commands', () => {
  const backlog = read(BACKLOG);
  for (const field of NORMATIVE_FIELDS) assert.ok(backlog.includes(field), field);
  for (const text of [
    'APP-1', 'human:pat', 'claude:coord', 'delegations', 'configured target', 'rather than assuming `main`',
    'do not assume a universal mandatory procedure', 'not an exhaustive file or method restriction',
    'hb task path-ownership', 'BOM', 'status` line is a copy', 'parent_task_id', '40,000', 'maxRunChars',
    '--decline', 'hb task groom', 'hb run harness-groom', 'milestone', 'priority', 'dependencies',
  ]) assert.ok(backlog.includes(text), `backlog.md explains ${text}`);
  for (const file of NEW_REFERENCES) assert.doesNotMatch(read(file), /\bDH-\d+\b/, `${file} carries no repository task ids`);

  const help = runSync([], { project: repo, cwd: repo, env: { ...process.env, HB_FETCH_WINDOW: '0' } }).stdout;
  assert.match(help, /usage: task\.mjs <command>/);
  const supported = new Set(help.match(/[a-z][a-z-]*/g));
  const docs = [SKILL, BACKLOG, BOARD].map(read).join('\n');
  const commands = new Set([...docs.matchAll(/\bhb task ([a-z][a-z-]*)/g)].map((m) => m[1]));
  assert.ok(commands.size >= 10, `found ${commands.size} hb task commands`);
  for (const command of commands) assert.ok(supported.has(command), `hb task ${command} is in the task script help`);
  for (const flag of ['--source-task', '--priority', '--decline', '--channel', '--regrill', '--dry-run']) {
    assert.ok(help.includes(flag), `${flag} is supported`);
  }
});

test('AC3: the board reference documents the view-only scratch route, refresh, export, search and stop', () => {
  const board = read(BOARD);
  for (const text of [
    'Windows Git Bash', 'git archive origin/hb/backlog tasks config.yml',
    'npx -y -p backlog.md@1.55.3 backlog browser --port 6420 --no-open', 'http://127.0.0.1:6420',
    'board export', 'search', 'Ctrl+C',
    'hb task save', 'hb task status', 'hb task show', 'backlog mcp',
  ]) assert.ok(board.includes(text), `board.md documents ${text}`);
  assert.match(board, /nothing done on the board can change the ledger/);
  assert.match(board, /installs nothing in the project or globally/);
  assert.match(board, /never from the `backlog\/` checkout|never run the board on the project's `backlog\/` checkout/);

  const blocks = [...board.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).join('\n');
  const invoked = [...blocks.matchAll(/backlog\.md@1\.55\.3 backlog ([^\n]*)/g)].map((m) => m[1].trim());
  assert.ok(invoked.length >= 5, `found ${invoked.length} Backlog.md commands`);
  const allowed = /^(browser\b|board export\b|search\b|task (list|view)\b)/;
  for (const command of invoked) assert.match(command, allowed, `view-only command: ${command}`);
  assert.doesNotMatch(blocks, /backlog\.md@1\.55\.3 backlog (task (create|edit|archive|delete|restore)|doc|decision|mcp)\b/);
  assert.doesNotMatch(board, /\bnpm (install|i)\b/);
});


test('AC3: documented scratch snapshots refresh without retaining deleted tasks or touching the project', () => {
  const board = read(BOARD);
  const blocks = [...board.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(blocks.length >= 2);
  for (const block of blocks) {
    const parsed = spawnSync('bash', ['-n'], { input: block, encoding: 'utf8', windowsHide: true });
    assert.equal(parsed.status, 0, parsed.stderr);
    assert.doesNotMatch(block, /\brm\s+-rf\b|taskkill/i);
  }
  const setup = blocks.find((block) => block.includes('git archive origin/hb/backlog tasks config.yml') && !block.includes('npx'));
  assert.ok(setup, 'Linux snapshot commands are present');
  const root = mkdtempSync(path.join(TEST_TMP, 'hb-board-refresh-'));
  try {
    const origin = path.join(root, 'origin.git');
    const project = path.join(root, 'project');
    const temp = path.join(root, 'temp');
    mkdirSync(project); mkdirSync(temp);
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
    git(root, 'init', '--bare', '-q', origin);
    git(project, 'init', '-q');
    git(project, 'config', 'user.email', 'test@example.invalid');
    git(project, 'config', 'user.name', 'Test');
    git(project, 'remote', 'add', 'origin', origin);
    mkdirSync(path.join(project, 'tasks'));
    writeFileSync(path.join(project, 'tasks', 'stale.md'), 'old task');
    writeFileSync(path.join(project, 'config.yml'), 'project: fixture\n');
    git(project, 'add', 'tasks', 'config.yml');
    git(project, 'commit', '-qm', 'initial ledger');
    git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    const sentinel = path.join(project, 'untouched.txt');
    writeFileSync(sentinel, 'project stays');
    const run = () => {
      const beforeStatus = git(project, 'status', '--porcelain');
      const beforeLedger = git(root, '--git-dir', origin, 'rev-parse', 'refs/heads/hb/backlog').trim();
      const result = spawnSync('bash', ['-c', setup], { cwd: project, env: { ...process.env, TMPDIR: temp }, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(project, 'status', '--porcelain'), beforeStatus, 'snapshot does not change project files');
      assert.equal(git(root, '--git-dir', origin, 'rev-parse', 'refs/heads/hb/backlog').trim(), beforeLedger, 'snapshot does not change ledger');
      const scratch = result.stdout.match(/^scratch: (.+)$/m)?.[1];
      assert.ok(scratch && scratch.startsWith(temp + path.sep));
      return scratch;
    };
    const failure = spawnSync('bash', ['-c', `mktemp() { return 1; }; mkdir() { echo unexpected-mkdir; return 1; }; ${setup}`], { cwd: project, env: { ...process.env, TMPDIR: temp }, encoding: 'utf8', windowsHide: true });
    assert.doesNotMatch(failure.stdout, /unexpected-mkdir/);
    assert.match(failure.stderr, /Could not create the scratch board snapshot/);
    const archiveFailure = spawnSync('bash', ['-c', `git() { [ "$1" = fetch ]; }; tar() { return 0; }; ${setup}`], { cwd: project, env: { ...process.env, TMPDIR: temp }, encoding: 'utf8', windowsHide: true });
    assert.doesNotMatch(archiveFailure.stdout, /^scratch:/m);
    assert.match(archiveFailure.stderr, /Could not create the scratch board snapshot/);
    const first = run();
    assert.equal(readFileSync(path.join(first, 'backlog/tasks/stale.md'), 'utf8'), 'old task');
    git(project, 'rm', '-q', 'tasks/stale.md');
    mkdirSync(path.join(project, 'tasks'), { recursive: true });
    writeFileSync(path.join(project, 'tasks', 'new.md'), 'new task');
    git(project, 'add', 'tasks/new.md');
    git(project, 'commit', '-qm', 'replace task');
    git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    const refreshed = run();
    assert.notEqual(refreshed, first);
    assert.equal(existsSync(path.join(refreshed, 'backlog/tasks/stale.md')), false);
    assert.equal(readFileSync(path.join(refreshed, 'backlog/tasks/new.md'), 'utf8'), 'new task');
    assert.equal(readFileSync(sentinel, 'utf8'), 'project stays');
    assert.equal(readFileSync(path.join(first, 'backlog/tasks/stale.md'), 'utf8'), 'old task');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC4: the playbook and receipt examples are kept intact and their entry points still work', () => {
  const playbook = read(PLAYBOOK);
  const examples = read(EXAMPLES);
  for (const text of ['hb deliver APP-1 --as', 'acceptance-required', 'ancestor', 'harness-integrate', 'hb run --cancel', 'scope-change', 'independent']) {
    assert.ok(playbook.includes(text), text);
  }
  for (const text of ['## Grill', '## Review', '## Code recheck', '## Task recheck', '## Verify', '## Adjudication confirmation', '--digest']) {
    assert.ok(examples.includes(text), text);
  }
});

test('AC4: README and guide point to the usable scratch board route', () => {
  const readme = read('docs/readme-reference.md');
  const guide = read('docs/guide.md');
  const section = guide.match(/### Viewing the backlog on a scratch board\n([\s\S]*?)(?=\n### )/)?.[1];
  assert.ok(section, 'guide includes the scratch board section');
  for (const [file, text] of [['docs/readme-reference.md', readme], ['docs/guide.md', section]]) {
    assert.match(text, /hb-delivery/, `${file} names the skill`);
    assert.match(text, /Windows Git Bash/, `${file} names the Windows route`);
    for (const command of ['hb task save', 'hb task status', 'hb task show']) assert.ok(text.includes(command), `${file} names ${command}`);
    assert.match(text, /Ctrl\+C/, `${file} says how to stop the server`);
    assert.match(text, /export/, `${file} names export`);
    assert.match(text, /search/, `${file} names search`);
  }
  assert.ok(readme.includes('creating, editing'));
  assert.ok(readme.includes('npx -y -p backlog.md@1.55.3 backlog browser'));
  assert.ok(readme.includes('git archive origin/hb/backlog tasks config.yml'));
  assert.doesNotMatch(section, /rm\s+-rf|taskkill|scratch=<|mkdir -p "\$scratch\/backlog"/i, 'guide must not duplicate unsafe shell steps');
  const sourceLink = section.match(/\[board reference\]\(([^)]+)\)/)?.[1];
  assert.ok(sourceLink, 'source guide links the canonical board reference');
  assert.equal(path.resolve(repo, 'docs', sourceLink), path.resolve(repo, BOARD));
  assert.ok(existsSync(path.resolve(repo, 'docs', sourceLink)));
  assert.ok(section.includes('.agents/skills/hb-delivery/board.md'));
  assert.ok(section.includes('.claude/skills/hb-delivery/skills/hb-delivery/board.md'));
});
