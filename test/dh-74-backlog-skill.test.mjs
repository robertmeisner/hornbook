import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { install, readActive } from '../src/project.mjs';
import { upgrade } from '../src/upgrade.mjs';
import { buildRelease } from '../src/build.mjs';
import { writeJson } from '../src/util.mjs';
import { runSync } from '../components/backlog/task.mjs';
import {
  NORMATIVE_FIELDS, NORMATIVE_SECTIONS, SECTIONS, markerGaps, parseTask, proposalProblems, renderTask, taskVersion,
} from '../components/backlog/lib/format.mjs';
import { guideText } from './guide-text.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const read = (file) => readFileSync(path.join(repo, file), 'utf8');
const SKILL = 'components/delivery/skills/hb-delivery/SKILL.md';
const BACKLOG = 'components/delivery/skills/hb-delivery/backlog.md';
const BOARD = 'components/delivery/skills/hb-delivery/board.md';
const PLAYBOOK = 'components/delivery/skills/hb-delivery/coordinator-playbook.md';
const EXAMPLES = 'components/delivery/skills/hb-delivery/receipt-examples.md';
const COVERAGE = 'components/delivery/skills/hb-delivery/coverage-map.md';
const NEW_REFERENCES = [BACKLOG, BOARD, COVERAGE];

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
  assert.match(skill, /\]\(coordinator-playbook\.md#foreground-delivery\)/);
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
  const names = ['SKILL.md', 'backlog.md', 'board.md', 'coordinator-playbook.md', 'receipt-examples.md', 'coverage-map.md'];
  for (const surface of ['claude/hb-delivery/skills/hb-delivery', 'skills/hb-delivery']) {
    for (const name of names) {
      const shipped = readFileSync(path.join(built.dir, surface, name), 'utf8');
      assert.equal(shipped, read(`components/delivery/skills/hb-delivery/${name}`), `${surface}/${name}`);
    }
  }
  const guide = guideText();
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


// Walk actual installed references/fragments; a release-copy check alone misses adoption/upgrade drift.
function checkDeliveryLinks(root, visited = new Set()) {
  const entry = path.join(root, 'SKILL.md');
  const visit = (file) => {
    if (visited.has(file)) return;
    visited.add(file);
    const text = readFileSync(file, 'utf8');
    for (const [, target] of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:\/\//i.test(target)) continue;
      const [relative, fragment] = target.split('#');
      const next = relative ? path.resolve(path.dirname(file), relative) : file;
      assert.ok(next.startsWith(path.resolve(root) + path.sep) || next === entry, target);
      assert.ok(existsSync(next), file + ' -> ' + target);
      const body = readFileSync(next, 'utf8');
      if (fragment) {
        const headings = [...body.matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) =>
          heading.replace(/`/g, '').toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-'));
        assert.ok(headings.includes(fragment), file + ' -> missing #' + fragment);
      }
      if (next.endsWith('.md')) visit(next);
    }
  };
  visit(entry);
  assert.ok(Buffer.byteLength(readFileSync(entry, 'utf8')) <= 8000, 'complete installed entry UTF-8 cap');
  assert.ok(visited.has(path.join(root, 'coverage-map.md')), 'map is actually reachable');
}

test('router has an eager bounded-assignment guard, complete recovery routes and a full source coverage map', () => {
  const text = read(SKILL);
  assert.ok(Buffer.byteLength(text, 'utf8') <= 8000, 'complete entry including front matter is at most 8000 UTF-8 bytes');
  assert.ok(text.indexOf('**Bounded assignments first.**') < text.indexOf('`hb brief`'));
  for (const phrase of ['bounded subagent or reviewer', 'does not run coordinator startup',
    'nested delivery process or review panel', 'Current user scope', 'pauses win',
    'no spend', 'its own identity', 'exact integrated result', 'blocked or unknown/unavailable ownership']) {
    assert.ok(text.includes(phrase), phrase);
  }
  checkDeliveryLinks(path.join(repo, 'components/delivery/skills/hb-delivery'));
  const map = read(COVERAGE);
  assert.ok(map.includes('00b133639907c6143454f158c0ff3b424f030df0'));
  const spans = [...map.matchAll(/^\| ([\d,-]+) \|/gm)].flatMap(([, span]) => span.split(',').flatMap((part) => {
    const [start, end = start] = part.split('-').map(Number);
    return Array.from({ length: end - start + 1 }, (_, i) => start + i);
  }));
  for (const line of [8, 21, 23, 27, 29, 31, 35, 39, 43, 45, 49, 51, 55, 56, 57, 58, 59, 70, 71, 72,
    76, 78, 82, 84, 90, 91, 92, 94, 96, 99, 106, 108, 116, 118, 122, 124, 126, 127, 131, 132, 133,
    134, 135, 136, 137, 138, 140, 142, 144, 145, 146, 147, 148, 152, 154, 155, 156, 157, 158, 159,
    161, 163, 165, 169, 170, 171, 172, 173, 174, 175, 176, 177, 181, 185, 186, 187, 188, 190, 192,
    196, 198, 200, 201, 202, 203, 204, 206, 210, 212]) assert.ok(spans.includes(line), 'source line ' + line);
  const playbook = read(PLAYBOOK);
  for (const phrase of ['Untrusted folder', 'Integration lacks active release', 'Missing shell log',
    'Spend-stopped runs cannot resume/adopt', 'claim receipt/baseline/version', 'host launch proof',
    'ambiguous', 'the claim is for another version', 'finished work needs no claim',
    'never invent', 'hb task interpret']) assert.ok(playbook.toLowerCase().includes(phrase.toLowerCase()), phrase);
});

test('fresh adoption and upgrade install the router and reachable references on both actual surfaces', async () => {
  const scratch = mkdtempSync(path.join(TEST_TMP, 'hb-router-install-'));
  try {
    const source = path.join(scratch, 'source'), project = path.join(scratch, 'project'), fresh = path.join(scratch, 'fresh');
    mkdirSync(source); mkdirSync(project); mkdirSync(fresh);
    const legacyDelivery = path.join(project, 'legacy-delivery');
    cpSync(path.join(repo, 'components/delivery'), legacyDelivery, { recursive: true });
    const legacySkill = path.join(legacyDelivery, 'skills/hb-delivery');
    writeFileSync(path.join(legacySkill, 'SKILL.md'), '---\nname: hb-delivery\ndescription: Previous delivery layout\n---\n# Previous delivery entry\n');
    rmSync(path.join(legacySkill, 'coverage-map.md'));
    rmSync(path.join(legacySkill, 'dependency-review.md'), { force: true });
    writeFileSync(path.join(legacySkill, 'obsolete-layout.md'), 'Previous layout only\n');
    const manifest = (delivery, version) => ({
      name: 'router-fixture', version, agents: ['claude', 'codex'],
      archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
      checks: { ok: 'node -e 0' },
      components: {
        core: { kind: 'plugin', source: { type: 'local', path: path.join(repo, 'components/core') } },
        policy: { kind: 'policy', source: { type: 'local', path: path.join(repo, 'components/policy') } },
        delivery: { kind: 'plugin', source: { type: 'local', path: delivery }, codexSkills: ['hb-delivery'] },
      },
    });
    writeJson(path.join(source, 'harness.json'), manifest(path.join(repo, 'components/delivery'), '1.0.0'));
    const candidate = await buildRelease(source, { outDir: path.join(scratch, 'candidate') });
    install(fresh, candidate.dir);
    writeJson(path.join(project, 'harness.json'), manifest(legacyDelivery, '0.9.0'));
    const legacy = await buildRelease(project, { outDir: path.join(scratch, 'legacy') });
    install(project, legacy.dir);
    for (const surface of ['.agents/skills/hb-delivery', '.claude/skills/hb-delivery/skills/hb-delivery']) {
      assert.match(readFileSync(path.join(project, surface, 'SKILL.md'), 'utf8'), /Previous delivery entry/);
      assert.ok(!existsSync(path.join(project, surface, 'dependency-review.md')));
    }
    writeJson(path.join(project, 'harness.json'), manifest(path.join(repo, 'components/delivery'), '0.9.0'));
    // This packaging fixture has no executable Archon tool. Validate its actual reference graph
    // through upgrade's validator seam; no workflow/provider qualification is claimed here.
    const upgraded = await upgrade(project, { bump: 'patch', validate: (releaseDir) => {
      for (const surface of ['skills/hb-delivery', 'claude/hb-delivery/skills/hb-delivery']) {
        checkDeliveryLinks(path.join(releaseDir, surface));
      }
      return { ok: true, results: [{ name: 'installed guidance references', ok: true }] };
    } });
    assert.notEqual(readActive(project).release, legacy.id, JSON.stringify(upgraded));
    assert.ok(!upgraded.upToDate);
    for (const installed of [fresh, project]) {
      for (const surface of ['.agents/skills/hb-delivery', '.claude/skills/hb-delivery/skills/hb-delivery']) {
        const root = path.join(installed, surface);
        checkDeliveryLinks(root);
        assert.match(readFileSync(path.join(root, 'SKILL.md'), 'utf8'), /\[[^\]]+\]\(dependency-review\.md\)/, surface + ' missing dependency review route');
        for (const name of ['SKILL.md', 'backlog.md', 'board.md', 'coordinator-playbook.md', 'receipt-examples.md', 'coverage-map.md', 'dependency-review.md']) {
          assert.equal(readFileSync(path.join(root, name), 'utf8'), read('components/delivery/skills/hb-delivery/' + name), surface + '/' + name);
        }
        assert.ok(!existsSync(path.join(root, 'obsolete-layout.md')), 'obsolete owned guidance removed');
      }
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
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
    '--decline', 'hb task groom', 'hb run hornbook-groom', 'milestone', 'priority', 'dependencies',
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
  const windows = process.platform === 'win32';
  const bash = windows
    ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '../../..', 'bin/bash.exe')
    : 'bash';
  for (const block of blocks) {
    const parsed = spawnSync(bash, ['-n'], { input: block, encoding: 'utf8', windowsHide: true });
    assert.equal(parsed.status, 0, parsed.stderr);
    assert.doesNotMatch(block, /\brm\s+-rf\b|taskkill/i);
  }
  const recipe = windows
    ? board.split('## Windows Git Bash')[1].match(/```bash\n([\s\S]*?)```/)[1]
    : blocks.find((block) => block.includes('git archive origin/hb/backlog tasks config.yml') && !block.includes('npx'));
  assert.ok(recipe, 'snapshot commands are present');
  const browser = windows ? `npx() { [ "$*" = "-y -p backlog.md@1.55.3 backlog browser --port 6420 --no-open" ] && [ "$PWD" = "$scratch" ]; }; ` : '';
  const setup = browser + recipe;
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
    const cygpath = (flag, dir) => execFileSync(bash, ['-c', 'cygpath "$1" "$2"', 'bash', flag, dir], { encoding: 'utf8', windowsHide: true }).trim();
    const env = { ...process.env, TMPDIR: windows ? cygpath('-u', temp) : temp };
    const snapshot = (prefix = '') => spawnSync(bash, ['-c', prefix + setup], { cwd: project, env, encoding: 'utf8', windowsHide: true });
    const run = () => {
      const beforeStatus = git(project, 'status', '--porcelain');
      const beforeLedger = git(root, '--git-dir', origin, 'rev-parse', 'refs/heads/hb/backlog').trim();
      const result = snapshot();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(project, 'status', '--porcelain'), beforeStatus, 'snapshot does not change project files');
      assert.equal(git(root, '--git-dir', origin, 'rev-parse', 'refs/heads/hb/backlog').trim(), beforeLedger, 'snapshot does not change ledger');
      const printed = result.stdout.match(/^scratch: (.+)$/m)?.[1];
      assert.ok(printed, result.stderr);
      const scratch = realpathSync(windows ? cygpath('-w', printed) : printed);
      assert.equal(path.dirname(scratch), realpathSync(temp));
      return scratch;
    };
    const failure = snapshot(`mktemp() { return 1; }; mkdir() { echo unexpected-mkdir; return 1; }; `);
    assert.doesNotMatch(failure.stdout, /unexpected-mkdir/);
    assert.match(failure.stderr, /Could not create the scratch board snapshot/);
    const archiveFailure = snapshot(`git() { [ "$1" = fetch ]; }; tar() { return 0; }; `);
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
  for (const text of ['hb deliver APP-1 --as', 'acceptance-required', 'ancestor', 'hornbook-integrate', 'hb run --cancel', 'scope-change', 'independent']) {
    assert.ok(playbook.includes(text), text);
  }
  for (const text of ['## Grill', '## Review', '## Code recheck', '## Task recheck', '## Verify', '## Adjudication confirmation', '--digest']) {
    assert.ok(examples.includes(text), text);
  }
});

test('AC4: README and guide point to the usable scratch board route', () => {
  const readme = read('docs/readme-reference.md');
  const guide = guideText();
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
  assert.equal(path.resolve(repo, 'docs/guide', sourceLink), path.resolve(repo, BOARD));
  assert.ok(existsSync(path.resolve(repo, 'docs/guide', sourceLink)));
  assert.ok(section.includes('.agents/skills/hb-delivery/board.md'));
  assert.ok(section.includes('.claude/skills/hb-delivery/skills/hb-delivery/board.md'));
});
