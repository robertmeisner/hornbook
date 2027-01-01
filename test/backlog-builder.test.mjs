import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import { bashQuote } from '../components/backlog/lib/git-objects.mjs';
import { runSync } from '../components/backlog/task.mjs';
import { buildRelease, builderRoot, checkGateRules, checkSessionRules, expandRounds } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { install, rollback, uninstall, verify } from '../src/project.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';
import { advance, importCommits, link, makeReady, refine, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { preloadArgs } from './runtime-fakes.cjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { statePath } from '../src/names.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();

// A local component must sit inside the project that declares it, so a function extra may make one there.
function builder(extra = {}, version = '1.0.0') {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-bb-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version, agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: components('backlog') } },
      ...(typeof extra === 'function' ? extra(dir) : extra),
    },
  });
  return dir;
}

function gitProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-bp-'));
  git(root, 'init', '-q', '--bare', '-b', 'main', path.join(root, 'remote.git'));
  git(root, 'clone', '-q', path.join(root, 'remote.git'), 'p');
  const p = path.join(root, 'p');
  git(p, 'config', 'user.name', 't');
  git(p, 'config', 'user.email', 't@t');
  writeFile(path.join(p, 'AGENTS.md'), 'user agents\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'user');
  git(p, 'push', '-q', 'origin', 'main');
  return p;
}

const snapshot = (dir) => Object.fromEntries(walk(dir, new Set(['.git'])).map((f) => [f, hashFile(path.join(dir, f))]));

test('the backlog component installs as owned .hornbook/bin and rules, and records its script hash', async () => {
  const b = builder((dir) => {
    const rulesDir = path.join(dir, 'rules');
    writeFile(path.join(rulesDir, 'label.mjs'), "export default { id: 'needs-label', check: () => [] };\n");
    return { 'my-rules': { kind: 'backlog-rules', source: { type: 'local', path: rulesDir } } };
  });
  const built = await buildRelease(b, { outDir: path.join(b, 'out') });
  const release = JSON.parse(fs.readFileSync(path.join(built.dir, 'release.json'), 'utf8'));
  assert.ok(JSON.parse(fs.readFileSync(path.join(built.dir, 'model-guidance.json'), 'utf8')).entries.length);
  assert.match(release.backlog.scriptHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(release.backlog.rules, ['my-rules']);
  const p = gitProject();
  install(p, built.dir);
  assert.ok(fs.existsSync(statePath(p, 'bin/task.mjs')));
  assert.ok(fs.existsSync(statePath(p, 'rules/my-rules/label.mjs')));
  const active = JSON.parse(fs.readFileSync(statePath(p, 'active.json'), 'utf8'));
  assert.equal(active.history.at(-1).scriptHash, release.backlog.scriptHash);
  fs.appendFileSync(statePath(p, 'bin/task.mjs'), '\n// edited\n');
  assert.ok(verify(p).some((x) => x === 'modified: .hornbook/bin/task.mjs'));
  const res = uninstall(p);
  assert.ok(res.kept.includes('.hornbook/bin/task.mjs'));
  assert.ok(fs.existsSync(statePath(p, 'bin/task.mjs')), 'an edited owned file is kept');
  assert.ok(!fs.existsSync(statePath(p, 'ledger.json')));
});

// DH-3186: a project with one task and a release of skills, workflows and rules, and the hb the release was built by; both tests
// below use it, the second one last, since it changes the files.
let typed;
const typedProject = () => (typed ??= (async () => {
  const b = builder((dir) => {
    for (const name of ['changed', 'missing']) writeFile(path.join(dir, 'rules', `${name}.mjs`), `export default { id: 'needs-${name}', check: () => [] };\n`);
    return {
      'my-rules': { kind: 'backlog-rules', source: { type: 'local', path: path.join(dir, 'rules') } },
      skills: skillsComponent(path.join(dir, 'skills')),
      workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'hornbook-selftest'] },
    };
  });
  const built = await buildRelease(b, { outDir: path.join(b, 'out') });
  const p = gitProject();
  install(p, built.dir);
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'release');
  git(p, 'push', '-q', 'origin', 'main');
  run(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  run(p, ['new', 'Read once'], { as: 'claude:coord' });
  // The commands that run a release's own copy of hb go on in the copy that built it.
  const home = tmp();
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', HB_SESSION: '', HB_READONLY: '', NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: tmp() };
  importHost(builderRoot, JSON.parse(fs.readFileSync(statePath(p, 'active.json'), 'utf8')).builder, env);
  const hb = (args, { preload = [], log } = {}) => spawnSync(process.execPath, [...preload, path.join(builderRoot, 'bin/hb.mjs'), ...args, '--project', p], { cwd: p, encoding: 'utf8', env: { ...env, HB_TEST_READ_LOG: log ?? '' }, windowsHide: true });
  return { p, hb };
})());

test('hb task reads no installed skill or workflow file before it runs the task script', async () => {
  const { p, hb } = await typedProject();
  const counter = path.join(tmp(), 'reads.cjs');
  writeFile(counter, `const fs = require('node:fs');
const { syncBuiltins } = require(${JSON.stringify(path.join(import.meta.dirname, 'runtime-fakes.cjs'))});
const real = fs.appendFileSync;
for (const name of ['readFileSync', 'openSync']) {
  const own = fs[name];
  fs[name] = function (file, ...rest) { if (typeof file === 'string') real(process.env.HB_TEST_READ_LOG, file + '\\n'); return own.call(this, file, ...rest); };
}
syncBuiltins();
`);
  const log = path.join(tmp(), 'reads.log');
  const read = hb(['task', 'status', 'DH-1'], { preload: preloadArgs(counter), log });
  assert.equal(read.status, 0, read.stderr);
  const files = fs.readFileSync(log, 'utf8').split('\n').map((f) => path.relative(p, f).split(path.sep).join('/'));
  assert.ok(files.includes('.hornbook/bin/task.mjs'), 'the counter saw the check of the task script');
  assert.deepEqual([...new Set(files.filter((f) => /^(?:\.claude|\.agents|\.archon)\//.test(f)))], []);
});

test('a changed, missing or added script or rule is refused by every command that runs the task script, a changed skill by none', async () => {
  const { p, hb } = await typedProject();
  const callers = [
    ['task', 'status', 'DH-1'], ['deliver', 'DH-1', '--as', 'claude:coord'], ['lane', 'prep', 'DH-1', '--as', 'claude:coord'], ['pump', '--once', '--builds', '0', '--grooms', '0', '--as', 'claude:coord'],
  ];
  const skill = path.join(p, '.claude/skills/hb-testing/SKILL.md');
  fs.appendFileSync(skill, '\nedited\n');
  const differs = /the task script differs from the active release/;
  for (const args of callers) {
    const res = hb(args);
    assert.doesNotMatch(res.stdout + res.stderr, differs, `hb ${args[0]}: a changed skill file is no reason to refuse`);
  }
  const doctor = hb(['doctor']);
  assert.match(doctor.stdout, /^drift modified: \.claude\/skills\/hb-testing\/SKILL\.md$/m, doctor.stderr);

  fs.appendFileSync(statePath(p, 'bin/task.mjs'), '\n// edited\n');
  fs.rmSync(statePath(p, 'bin/lib/nearest.mjs'));
  writeFile(statePath(p, 'bin/lib/added.mjs'), '// added\n');
  fs.appendFileSync(statePath(p, 'rules/my-rules/changed.mjs'), '// edited\n');
  fs.rmSync(statePath(p, 'rules/my-rules/missing.mjs'));
  writeFile(statePath(p, 'rules/my-rules/added.mjs'), '// added\n');
  const drift = ['missing: .hornbook/bin/lib/nearest.mjs', 'modified: .hornbook/bin/task.mjs', 'modified: .hornbook/rules/my-rules/changed.mjs', 'missing: .hornbook/rules/my-rules/missing.mjs',
    'unowned: .hornbook/bin/lib/added.mjs', 'unowned: .hornbook/rules/my-rules/added.mjs'];
  assert.equal(hb(callers[0]).stderr, `hb: the task script differs from the active release:\n  ${drift.join('\n  ')}\n`);
  for (const args of callers.slice(1)) {
    const res = hb(args);
    assert.equal(res.status, 1, `hb ${args[0]}: ${res.stdout}${res.stderr}`);
    assert.ok((res.stdout + res.stderr).includes(`the task script differs from the active release: ${drift.join(', ')}`), `hb ${args[0]}: ${res.stdout}${res.stderr}`);
  }
});

test('builds refuse duplicate grooming rule ids and a second component writing the same workflow', async () => {
  await assert.rejects(buildRelease(builder((dir) => {
    const rulesDir = path.join(dir, 'rules');
    writeFile(path.join(rulesDir, 'stale.mjs'), "export default { id: 'stale', check: () => [] };\n");
    return { r: { kind: 'backlog-rules', source: { type: 'local', path: rulesDir } } };
  }), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) }), /grooming rule stale/);
  const wf = { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'hornbook-selftest'] };
  await assert.rejects(buildRelease(builder({ workflows: wf, again: wf }), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) }), /already provided by another workflows component/);
  await assert.rejects(buildRelease(builder({ workflows: wf, again: wf }), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) }), /again: \.shared[\\/][^:]+ is already provided by another workflows component; choose another path for the new component/);
});

test('a built release ships hornbook-adjudicate with its gates', async () => {
  const wf = { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'hornbook-adjudicate'] };
  const built = await buildRelease(builder({ workflows: wf }), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) });
  const release = JSON.parse(fs.readFileSync(path.join(built.dir, 'release.json'), 'utf8'));
  assert.deepEqual(release.gates['hornbook-adjudicate'], ['provenance', 'final-gate']);
  const yaml = fs.readFileSync(path.join(built.dir, 'archon/hornbook/hornbook-adjudicate/hornbook-adjudicate.yaml'), 'utf8');
  assert.match(yaml, /gate.mjs save-adjudication/);
  assert.doesNotMatch(yaml, /\{\{\w+\}\}/, 'every token is rendered');
  assert.ok(fs.existsSync(path.join(built.dir, 'bin/lib/adjudicate.mjs')), 'the task script ships its adjudication check');
});

test('built hornbook-groom and hornbook-task pass each gate call its round number, and the drafter is told not to run the scripts', async () => {
  const b = builder((dir) => ({ skills: skillsComponent(path.join(dir, 'skills')), workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'hornbook-groom', 'hornbook-task'] } }));
  const m = JSON.parse(fs.readFileSync(path.join(b, 'harness.json'), 'utf8'));
  m.archon.workflowSkills = ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'];
  m.testBudget = { fileSeconds: 60 };
  writeJson(path.join(b, 'harness.json'), m);
  const built = await buildRelease(b, { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) });
  const release = JSON.parse(fs.readFileSync(path.join(built.dir, 'release.json'), 'utf8'));
  assert.ok(release.gates['hornbook-groom'].length && release.gates['hornbook-task'].length, 'both pass the build\'s gate validation');
  const shared = (f) => path.join(built.dir, 'archon/hornbook/.shared', f);
  assert.deepEqual(JSON.parse(fs.readFileSync(shared('test-budget.json'), 'utf8')), { fileSeconds: 60 });
  assert.deepEqual(JSON.parse(fs.readFileSync(shared('checks.json'), 'utf8')), m.checks);
  assert.ok(fs.existsSync(shared('file-times.mjs')), 'the verify step ships its per-file reporter');
  assert.ok(fs.existsSync(shared('test-writes.cjs')), 'the checks gate ships its per-file write preload');
  const read = (w) => fs.readFileSync(path.join(built.dir, `archon/hornbook/${w}/${w}.yaml`), 'utf8');
  const groom = read('hornbook-groom');
  const task = read('hornbook-task');
  const node = (yaml, id) => yaml.match(new RegExp(`^  - id: ${id}(?: #.*)?\\n[^]*?(?=^  - id: |^  # )`, 'm'))?.[0] ?? '';
  for (const r of [1, 2, 3]) {
    assert.match(node(groom, `check-proposal-r${r}`), new RegExp(`gate\\.mjs proposal "\\$ARTIFACTS_DIR" ${r} 2>"\\$ARTIFACTS_DIR/proposal-refusal.txt"`));
    assert.match(node(groom, `save-grills-r${r}`), new RegExp(`save-grill "\\$ARTIFACTS_DIR" grill-structure ${r}\\n[^]*save-grill "\\$ARTIFACTS_DIR" grill-risk ${r}\\n`));
    assert.match(node(groom, `save-synthesis-r${r}`), new RegExp(`save-synthesis "\\$ARTIFACTS_DIR" ${r}\\n`));
    assert.match(node(task, `fix-check-r${r}`), new RegExp(`gate\\.mjs fixed "\\$ARTIFACTS_DIR" ${r}\\n[^]*gate\\.mjs post-fix "\\$ARTIFACTS_DIR" ${r} 3\\n`));
    assert.match(node(task, `save-review-r${r}`), new RegExp(`gate\\.mjs save-review "\\$ARTIFACTS_DIR" ${r} defects-only-v1 >&2\\n[^]*gate\\.mjs fix-route "\\$ARTIFACTS_DIR" ${r}\\n`));
  }
  assert.match(node(groom, 'split-state'), /gate\.mjs split-state "\$ARTIFACTS_DIR"\n/);
  assert.match(node(groom, 'draft-r1'), /Do not run the scripts in \.archon\/workflows\/hornbook\/\.shared\//);
  // DH-971: every rendered draft round writes the task as if its recommended answer were accepted, keeps the question, the alternative and
  // the decision for the PO, and never treats the recommendation as an answer, an approval or authority.
  for (const r of [1, 2, 3]) {
    const draft = node(groom, `draft-r${r}`).replace(/\s+/g, ' ');
    const has = (re, what) => assert.match(draft, re, `draft-r${r}: ${what}`);
    has(/write the affected normative sections and fields .* as if that recommended answer were accepted/, 'writes the normative text as if the recommendation were accepted');
    has(/The recommendation is proposed text, never a decision, an approval or a permission/, 'a recommendation is not a decision');
    has(/Stay within every binding restriction .* and within existing authority, and assume no missing fact, authority or approval: where the recommended answer would need new authority, draft the safe authorized baseline/, 'binding restrictions and authority stay');
    has(/Open Questions line, as task-fields\.md describes, to state the recommendation, an alternative and what choosing that alternative changes/, 'each question line states the recommendation, an alternative and its consequence');
    has(/An unanswered material question stays open and blocks READY until the PO or owner decides it explicitly, with the authority the task already records: never tick it, write an answer on it or treat your recommendation as that decision/, 'an unanswered material question stays open');
    has(/already on the task in task\.json stays exactly as it is, open or answered: do not reword it or add a second line for it/, 'an existing question is neither reworded nor repeated');
    assert.doesNotMatch(draft, /do not guess an answer/, `draft-r${r}: the old no-guess wording is replaced`);
  }
  // Sessions: the groom drafter, both reviewers and the synthesis continue their own previous round, and so do the
  // build's re-reviews; fixes continue the implementer, fresh again when the model mapping differs. Round 1 of each
  // groom loop node starts fresh.
  const context = (yaml, id) => node(yaml, id).match(/^    context: (.*)$/m)?.[1];
  const contexts = (yaml, ids) => Object.fromEntries(ids.map((id) => [id, context(yaml, id)]));
  const ownPrevious = (id) => ({ [`${id}-r1`]: 'fresh', [`${id}-r2`]: `{ resume: ${id}-r1 }`, [`${id}-r3`]: `{ resume: ${id}-r2 }` });
  const groomContexts = Object.assign(ownPrevious('draft'), ...['grill-structure', 'grill-risk', 'synthesize'].map(ownPrevious));
  // From round 2 each reviewer and the synthesis also has a fresh twin, which the route picks after a refused or fresh round (DH-744).
  const twins = Object.fromEntries(['grill-structure', 'grill-risk', 'synthesize'].flatMap((id) => [2, 3].map((r) => [`${id}-fresh-r${r}`, 'fresh'])));
  assert.deepEqual(contexts(groom, [...Object.keys(groomContexts), ...Object.keys(twins)]), { ...groomContexts, ...twins });
  assert.equal([...groom.matchAll(/^    context:/gm)].length, Object.keys(groomContexts).length + Object.keys(twins).length, 'no other groom node declares a context');
  // The built reviewer and synthesis prompts carry the continuation and recheck wording.
  assert.match(node(groom, 'grill-structure-r2'), /a later round continues its own previous round/);
  assert.match(node(groom, 'grill-risk-r2'), /In every round, read \$ARTIFACTS_DIR\/round\/open\.json\./);
  assert.match(node(groom, 'synthesize-r2'), /Merge only this round's two files/);
  assert.deepEqual(contexts(task, ['implement', 'review-r1', 'review-r2', 'review-r3', 'fix-r1', 'fix-r2', 'fix-r3']), {
    implement: undefined, 'review-r1': 'fresh', 'review-r2': '{ resume: review-r1 }', 'review-r3': '{ resume: review-r2 }',
    'fix-r1': '{ resume: implement }', 'fix-r2': '{ resume: implement }', 'fix-r3': '{ resume: implement }',
  });
  for (const r of [1, 2, 3]) assert.doesNotMatch(node(task, `fix-r${r}`), /systemPrompt/, `fix-r${r} shares the implementer's cache prefix`);
  for (const yaml of [groom, task]) assert.doesNotMatch(yaml, /hb_(resume|fresh_twin|from_round)/);
  assert.doesNotMatch(node(task, 'review-r1'), /You have no earlier context/);
  // release.json records every declared context, and the record matches the built YAML.
  for (const [w, yaml] of [['hornbook-groom', groom], ['hornbook-task', task]]) {
    const declared = Object.fromEntries([...yaml.matchAll(/^  - id: ([\w-]+)/gm)].map((m) => [m[1], context(yaml, m[1])]).filter(([, c]) => c)
      .map(([id, c]) => [id, c === 'fresh' ? 'fresh' : { resume: c.match(/resume: ([\w-]+)/)[1] }]));
    assert.ok(Object.keys(declared).length > 5, w);
    assert.deepEqual(release.sessions[w], declared, w);
  }
  assert.deepEqual(release.sessionFallbacks, {});
  for (const yaml of [groom, task]) assert.doesNotMatch(yaml, /\{\{\w+\}\}/, 'every token is rendered');
  // The Language rule reaches the policy files and, through systemPrompt, each node.
  const language = /^- Language: write task text, findings, receipts, commit messages, code comments and documents in the language of the task and repository you work in/m;
  assert.match(fs.readFileSync(path.join(built.dir, 'policy.md'), 'utf8'), language);
  assert.match(fs.readFileSync(shared('policy.md'), 'utf8'), language);
  for (const [yaml, id] of [[task, 'review-r1'], [groom, 'draft-r1']]) assert.ok(node(yaml, id).includes('in the language of the task and repository you work in'), `${id} carries the Language rule`);
  // The nodes that write or check tests point to the testing rules in their own prompt, for each provider.
  m.archon.provider = 'claude';
  writeJson(path.join(b, 'harness.json'), m);
  const claude = await buildRelease(b, { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) });
  const claudeTask = fs.readFileSync(path.join(claude.dir, 'archon/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
  const block = (yaml, id) => yaml.slice(yaml.indexOf(`- id: ${id}\n`)).split(/\n *- id: /)[0];
  for (const yaml of [task, claudeTask]) {
    for (const id of ['implement', 'fix-r1', 'review-r1']) {
      assert.match(block(yaml, id), /(follow|against) the testing rules below/, `${id} points to the testing rules`);
      assert.doesNotMatch(block(yaml, id), /\$hb-testing|the hb-testing skill/, `${id} names no skill to load`);
      assert.ok(!block(yaml, id).includes('{{skill:'), `${id} renders every skill token`);
    }
  }
});

test('a build fails on {{round}} outside an hb_rounds block', async () => {
  const b = builder((dir) => {
    const bad = path.join(dir, 'bad');
    writeFile(path.join(bad, 'bad/bad.yaml'), 'name: bad\nnodes:\n  - id: only # hb:gate\n    bash: echo {{round}}\n');
    return { workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'hornbook-selftest'] }, bad: { kind: 'workflows', source: { type: 'local', path: bad } } };
  });
  await assert.rejects(buildRelease(b, { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) }), /unknown token \{\{round\}\}/);
});

test('install, a new release, rollback and uninstall leave the backlog checkout and ledger untouched', async () => {
  const b = builder();
  const v1 = await buildRelease(b, { outDir: path.join(b, 'out') });
  const p = gitProject();
  install(p, v1.dir);
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'harness');
  git(p, 'push', '-q', 'origin', 'main');
  task(p, ['init', '--prefix', 'T'], { as: 'claude:coord' });
  task(p, ['new', 'Keep me'], { as: 'claude:coord' });
  const tipBefore = git(p, 'rev-parse', 'origin/hb/backlog');
  const before = snapshot(path.join(p, 'backlog'));
  writeJson(path.join(b, 'harness.json'), { ...JSON.parse(fs.readFileSync(path.join(b, 'harness.json'), 'utf8')), version: '1.1.0' });
  const v2 = await buildRelease(b, { outDir: path.join(b, 'out') });
  install(p, v2.dir);
  rollback(p);
  uninstall(p);
  assert.deepEqual(snapshot(path.join(p, 'backlog')), before);
  assert.equal(git(p, 'ls-remote', 'origin', 'refs/heads/hb/backlog').split(/\s/)[0], tipBefore);
  assert.equal(fs.readFileSync(path.join(p, 'AGENTS.md'), 'utf8'), 'user agents\n');
});

test('hb_rounds unrolls into visible rounds with checks and a failing limit node', () => {
  const src = `name: w
nodes:
  - id: start # hb:gate
    bash: echo s
  - id: cycle
    depends_on: [start]
    hb_rounds:
      max: 2
      until_bash: test -f "$ARTIFACTS_DIR/ok"
      nodes:
        - id: review
          prompt: review round {{round}}
        - id: fix
          depends_on: [review]
          when: "$review.output.verdict == 'changes'"
          prompt: "fix $review.output.findings"
  - id: final # hb:gate
    depends_on: [cycle]
    trigger_rule: all_done
    bash: echo done
`;
  const out = expandRounds(src, 'w.yaml');
  const ids = [...out.matchAll(/^  - id: ([\w-]+)/gm)].map((m) => m[1]);
  assert.deepEqual(ids, ['start', 'review-r1', 'fix-r1', 'cycle-check-r1', 'review-r2', 'fix-r2', 'cycle-check-r2', 'cycle', 'final']);
  assert.match(out, /- id: review-r1\n    depends_on: \[start\]\n    prompt: review round 1\n/);
  assert.match(out, /- id: review-r2\n[^]*?prompt: review round 2\n/);
  assert.doesNotMatch(out, /\{\{round\}\}/, 'every {{round}} inside the loop is its round number');
  assert.match(out, /- id: review-r2\n    depends_on: \[cycle-check-r1, start\]\n    when: "\$cycle-check-r1\.output == 'open'"/);
  assert.match(out, /- id: fix-r2\n    depends_on: \[review-r2\]\n/);
  assert.match(out, /- id: cycle-check-r2\n    depends_on: \[fix-r2, cycle-check-r1\]\n/);
  assert.match(out, /when: "\$review-r2\.output\.verdict == 'changes'"/);
  assert.match(out, /prompt: "fix \$review-r2\.output\.findings"/);
  assert.match(out, /- id: cycle\n    depends_on: \[cycle-check-r2\]\n    trigger_rule: all_done/);
  assert.match(out, /reached its limit of 2 rounds without settling"; exit 1/);
  assert.doesNotMatch(out, /hb_rounds/);
  assert.deepEqual(checkGateRules('w.yaml', out), ['start', 'final']);
  assert.throws(() => expandRounds(src.replace('max: 2', 'max: 0'), 'w.yaml'), /needs max, until_bash and nodes/);
  assert.throws(() => expandRounds(src.replace('depends_on: [review]', 'depends_on:\n            - review'), 'w.yaml'), /inline/);
});

test('hb_rounds: later rounds also wait on the loop dependencies, so a failure before the loop skips every round', () => {
  const loop = (deps) => `name: w
nodes:
  - id: a # hb:gate
    bash: echo a
  - id: b
    bash: echo b
  - id: cycle
${deps}    hb_rounds:
      max: 3
      until_bash: test -f ok
      nodes:
        - id: left
          prompt: l
        - id: right
          prompt: r
        - id: join
          depends_on: [left, right]
          prompt: j
  - id: final # hb:gate
    depends_on: [cycle]
    trigger_rule: all_done
    bash: echo done
`;
  const deps = (out, id) => out.match(new RegExp(`^  - id: ${id}(?: #.*)?\\n    depends_on: \\[(.*)\\]`, 'm'))?.[1];
  const several = expandRounds(loop('    depends_on: [a, b]\n'), 'w.yaml');
  for (const root of ['left', 'right']) {
    assert.equal(deps(several, `${root}-r1`), 'a, b');
    assert.doesNotMatch(several, new RegExp(`- id: ${root}-r1\\n.*\\n    when:`));
    for (const r of [2, 3]) {
      assert.equal(deps(several, `${root}-r${r}`), `cycle-check-r${r - 1}, a, b`);
      assert.match(several, new RegExp(`- id: ${root}-r${r}\\n.*\\n    when: "\\$cycle-check-r${r - 1}\\.output == 'open'"\\n    prompt`));
    }
  }
  for (const r of [1, 2, 3]) assert.equal(deps(several, `join-r${r}`), `left-r${r}, right-r${r}`);
  assert.equal(deps(several, 'cycle-check-r1'), 'join-r1');
  assert.equal(deps(several, 'cycle-check-r3'), 'join-r3, cycle-check-r2');
  assert.deepEqual(checkGateRules('w.yaml', several), ['a', 'final']);
  const none = expandRounds(loop(''), 'w.yaml');
  assert.match(none, /- id: left-r1\n    prompt: l\n/);
  assert.equal(deps(none, 'left-r2'), 'cycle-check-r1');
  assert.equal(deps(none, 'right-r3'), 'cycle-check-r2');
});

test('hb_rounds guard_bash and continue_after add the guard and the previous round dependency', () => {
  const src = `name: w
nodes:
  - id: a # hb:gate
    bash: echo a
  - id: cycle
    hb_rounds:
      max: 2
      until_bash: test -f ok
      guard_bash: test -f guard
      continue_after: cont
      nodes:
        - id: left
          prompt: l
        - id: cont
          depends_on: [left]
          prompt: c
  - id: final # hb:gate
    depends_on: [cycle]
    trigger_rule: all_done
    bash: echo done
`;
  const out = expandRounds(src, 'w.yaml');
  const deps = (id) => out.match(new RegExp(`^  - id: ${id}\\n    depends_on: \\[(.*)\\]`, 'm'))?.[1];
  assert.equal(deps('left-r2'), 'cycle-check-r1, cont-r1');
  assert.equal(deps('cycle-check-r1'), 'cont-r1');
  assert.equal(deps('cycle-check-r2'), 'cont-r2, cycle-check-r1');
  assert.match(out, /- id: cycle-check-r1\n    depends_on: \[cont-r1\]\n    trigger_rule: all_done\n    bash: \|\n      if ! test -f guard; then echo failed; exit 1; fi\n      if test -f ok; then echo settled; else echo open; fi\n/);
  // After round 1 each check runs only when the previous check printed open, so a failed or settled round skips the rest.
  assert.doesNotMatch(out, /- id: cycle-check-r1\n    depends_on: \[cont-r1\]\n    trigger_rule: all_done\n    when:/);
  assert.match(out, /- id: cycle-check-r2\n    depends_on: \[cont-r2, cycle-check-r1\]\n    trigger_rule: all_done\n    when: "\$cycle-check-r1\.output == 'open'"\n    bash: \|/);
  assert.match(out, /- id: cycle\n[^]*?    bash: \|\n      if ! test -f guard; then echo "cycle stopped: a round failed"; exit 1; fi\n      if test -f ok; then echo "cycle settled"; else echo "cycle reached its limit of 2 rounds without settling"; exit 1; fi\n/);
  assert.throws(() => expandRounds(src.replace(/^      guard_bash: .*\n/m, ''), 'w.yaml'), /^Error: w\.yaml: cycle: hb_rounds needs both guard_bash and continue_after$/);
  assert.throws(() => expandRounds(src.replace(/^      continue_after: .*\n/m, ''), 'w.yaml'), /^Error: w\.yaml: cycle: hb_rounds needs both guard_bash and continue_after$/);
  assert.throws(() => expandRounds(src.replace('continue_after: cont', 'continue_after: nope'), 'w.yaml'), /^Error: w\.yaml: cycle: continue_after names no inner node: nope$/);
});

test('hb_rounds: the real task and groom workflows chain later rounds to the loop dependency', () => {
  const expand = (w) => expandRounds(fs.readFileSync(path.join(components('workflows'), w, `${w}.yaml`), 'utf8').replace(/\r\n/g, '\n'), `${w}.yaml`);
  const deps = (out, id) => out.match(new RegExp(`^  - id: ${id}(?: #.*)?\\n(?: *#.*\\n)*    depends_on: \\[(.*)\\]`, 'm'))?.[1];
  const task = expand('hornbook-task');
  assert.equal(deps(task, 'review-head-r1'), 'verify');
  assert.equal(deps(task, 'review-head-r2'), 'review-cycle-check-r1, fix-check-r1, verify');
  assert.equal(deps(task, 'review-head-r3'), 'review-cycle-check-r2, fix-check-r2, verify');
  const block = (id) => {
    const lines = task.split('\n');
    const i = lines.findIndex((l) => l === `  - id: ${id}` || l.startsWith(`  - id: ${id} `));
    if (i < 0) return '';
    let j = i + 1;
    while (j < lines.length && !/^  - id: /.test(lines[j])) j++;
    return lines.slice(i, j).join('\n');
  };
  for (const r of [1, 2, 3]) {
    assert.match(block(`review-cycle-check-r${r}`), /rounds-ok "\$ARTIFACTS_DIR"; then echo failed; exit 1; fi\n      if node .archon\/workflows\/hornbook\/\.shared\/gate\.mjs approved "\$ARTIFACTS_DIR"; then echo settled; else echo open; fi/);
  }
  assert.match(block('review-cycle'), /rounds-ok "\$ARTIFACTS_DIR"; then echo "review-cycle stopped: a round failed"; exit 1; fi\n      if node .archon\/workflows\/hornbook\/\.shared\/gate\.mjs approved "\$ARTIFACTS_DIR"; then echo "review-cycle settled"; else echo "review-cycle reached its limit of 3 rounds without settling"; exit 1; fi/);
  assert.match(block('final-gate'), /commits "\$ARTIFACTS_DIR"\n[^]*rounds-ok "\$ARTIFACTS_DIR"\n[^]*checks "\$ARTIFACTS_DIR" final-gate/);
  assert.deepEqual(checkGateRules('hornbook-task.yaml', task), ['provenance', 'verify', 'final-gate']);
  const groom = expand('hornbook-groom');
  assert.equal(deps(groom, 'split-state'), 'load');
  assert.equal(deps(groom, 'check-proposal-r1'), 'draft-r1, baseline-check');
  assert.equal(deps(groom, 'context-pack'), 'split-state');
  assert.equal(deps(groom, 'draft-r1'), 'context-pack');
  assert.equal(deps(groom, 'draft-r2'), 'refine-cycle-check-r1, context-pack, baseline-check');
  assert.equal(deps(groom, 'draft-r3'), 'refine-cycle-check-r2, context-pack, baseline-check');
  assert.deepEqual(checkGateRules('hornbook-groom.yaml', groom), ['provenance', 'baseline-check', 'split-state', 'integrity', 'final-gate']);
  // Session keys change no depends_on or when line.
  const graph = (text) => text.split('\n').filter((l) => /^(  - id: |    depends_on: |    when: )/.test(l));
  for (const w of ['hornbook-groom', 'hornbook-task']) {
    const src = fs.readFileSync(path.join(components('workflows'), w, `${w}.yaml`), 'utf8').replace(/\r\n/g, '\n');
    assert.match(src, /hb_resume: previous|resume: implement/, w);
    // A node with a fresh twin (DH-744) is the one case where the session key shapes the graph; test/groom-settle.test.mjs covers it.
    if (!/hb_fresh_twin/.test(src)) assert.deepEqual(graph(expand(w)), graph(expandRounds(src.replace(/^ +(hb_resume|context):.*\n/gm, ''), w)), w);
  }
});

const sessionLoop = (inner, outside = '') => `name: w
nodes:
  - id: start # hb:gate
    bash: echo s
${outside}  - id: cycle
    depends_on: [start]
    hb_rounds:
      max: 3
      until_bash: test -f ok
      nodes:
        - id: review
${inner}          mutates_checkout: false
          prompt: review
  - id: final # hb:gate
    depends_on: [cycle]
    trigger_rule: all_done
    bash: echo done
`;

test('hb_resume: previous starts round 1 fresh and continues the previous round after it', () => {
  const out = expandRounds(sessionLoop('          hb_resume: previous\n'), 'w.yaml');
  assert.match(out, /- id: review-r1\n    depends_on: \[start\]\n    context: fresh\n/);
  assert.match(out, /- id: review-r2\n.*\n.*\n    context: \{ resume: review-r1 \}\n/);
  assert.match(out, /- id: review-r3\n.*\n.*\n    context: \{ resume: review-r2 \}\n/);
  assert.doesNotMatch(out, /hb_resume/);
  assert.deepEqual(checkSessionRules('w.yaml', out), { 'review-r1': 'fresh', 'review-r2': { resume: 'review-r1' }, 'review-r3': { resume: 'review-r2' } });
});

test('hb_later_after: a round\'s first node also waits for the named outer nodes from round 2 on, and only there', () => {
  const out = expandRounds(sessionLoop('          context: fresh\n          hb_later_after: [gate]\n', '  - id: gate\n    depends_on: [start]\n    bash: echo ok\n'), 'w.yaml');
  assert.match(out, /- id: review-r1\n    depends_on: \[start\]\n/);
  assert.match(out, /- id: review-r2\n    depends_on: \[cycle-check-r1, start, gate\]\n/);
  assert.doesNotMatch(out, /hb_later_after/);
  const expand = (inner) => expandRounds(sessionLoop(inner), 'w.yaml');
  assert.throws(() => expand('          hb_later_after: [review]\n'), /^Error: w\.yaml: cycle\.review: hb_later_after is an inline list of outer nodes on the first node of a round$/);
  assert.throws(() => expand('          hb_later_after: gate\n'), /hb_later_after is an inline list/);
});

test('session rules: each broken case fails the build, naming the workflow and the node', async () => {
  const expand = (inner, outside) => expandRounds(sessionLoop(inner, outside), 'w.yaml');
  assert.throws(() => expand('          hb_resume: next\n'), /^Error: w\.yaml: cycle\.review: hb_resume must be "previous"$/);
  assert.throws(() => expand('          hb_resume: previous\n          context: fresh\n'), /^Error: w\.yaml: cycle\.review: set either hb_resume or context, not both$/);
  assert.throws(() => expand('          context: fresh\n', '  - id: lone\n    hb_resume: previous\n    prompt: p\n'), /^Error: w\.yaml: hb_resume is only allowed inside hb_rounds$/);
  const rules = (inner, outside) => checkSessionRules('w.yaml', expand(inner, outside));
  assert.throws(() => rules(''), /^Error: w\.yaml: review-r1: a prompt node must declare context$/);
  assert.throws(() => rules('          context: { resume: author }\n', '  - id: author\n    depends_on: [start]\n    context: fresh\n    prompt: a\n'), /^Error: w\.yaml: review-r1: a read-only node must be fresh or resume its own previous round$/);
  assert.throws(() => rules('          context: maybe\n'), /^Error: w\.yaml: review-r1: context must be fresh or \{ resume: <node> \}$/);
  // The build applies the rules to every workflow it renders.
  const b = builder((dir) => {
    const bad = path.join(dir, 'bad');
    writeFile(path.join(bad, 'w/w.yaml'), sessionLoop(''));
    return { workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'hornbook-selftest'] }, bad: { kind: 'workflows', source: { type: 'local', path: bad } } };
  });
  await assert.rejects(buildRelease(b, { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) }), /w[\\/]w\.yaml: review-r1: a prompt node must declare context/);
});

test('run recording: groom rounds become drafts, a Grill and rechecks; review files must match Archon nodes', async () => {
  const { buildBatch } = await import('../src/verdict-recording.mjs');
  const { reviewProblems } = await import('../src/run-verify.mjs');
  const art = fs.mkdtempSync(path.join(TEST_TMP, 'hb-art-'));
  const task = '---\nid: DH-9\ntitle: x\nstatus: REFINING\npo: human:robert\nowner: human:robert\n---\n';
  const v = (n) => String(n).repeat(64);
  writeJson(path.join(art, 'task.json'), { id: 'DH-9', version: v(0), meta: { po: 'human:robert' } });
  writeFile(path.join(art, 'provenance.json'), JSON.stringify({ run: 'run1', task: 'DH-9' }));
  const hash32 = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 32);
  const nodes = {};
  const outputs = {};
  for (const n of [1, 2]) {
    writeJson(path.join(art, `rounds/${n}/round.json`), { n, version: v(n) });
    writeFile(path.join(art, `rounds/${n}/proposal.md`), task.replace('title: x', `title: round ${n}`));
    for (const g of ['grill-structure', 'grill-risk']) writeJson(path.join(art, `rounds/${n}/${g}.json`), { node: g, round: n, version: v(n), findings: n === 1 ? [{ id: 'S1', severity: 'should', text: 't' }] : [], observations: [{ criterion: `#${n} it works`, intent: 'change', result: 'fail', evidence: `${g} ran the check` }], rechecked: n === 2 ? ['run:run1:grill-structure-r1#S1'] : [] });
    for (const id of ['draft', 'check-proposal', 'grill-structure', 'grill-risk', 'save-grills']) nodes[`${id}-r${n}`] = 'completed';
    outputs[`check-proposal-r${n}`] = `round ${n}: proposal version ${v(n)} sha256 ${hash32(path.join(art, `rounds/${n}/proposal.md`))}`;
    outputs[`save-grills-r${n}`] = ['grill-structure', 'grill-risk'].map((g) => `${g} round ${n} sha256 ${hash32(path.join(art, `rounds/${n}/${g}.json`))}`).join('\n');
    writeJson(path.join(art, `rounds/${n}/synthesis.json`), { round: n, version: v(n), findings: [] });
    writeJson(path.join(art, `rounds/${n}/questions.json`), { round: n, questions: [] });
    outputs[`save-synthesis-r${n}`] = `save-synthesis round ${n} sha256 ${hash32(path.join(art, `rounds/${n}/synthesis.json`))}`;
  }
  writeFile(path.join(art, 'proposal.md'), task.replace('title: x', 'title: round 2'));
  outputs.load = `DH-9 version ${v(0).slice(0, 12)} at ledger ${v(1).slice(0, 12)}`;
  const record = { run: 'run1', workflow: 'hornbook-groom', status: 'completed', nodes, outputs, provenance: { task: 'DH-9', provider: 'codex', requestedModel: 'm' } };
  const { id, batch } = buildBatch(record, { actor: 'claude:coord', artifacts: art, status: {} });
  assert.equal(id, 'DH-9');
  assert.deepEqual(batch.receipts.map((r) => `${r.type}:${r.node}:${r.taskVersion}`), [
    `draft:draft-r1:${v(1)}`, `grill:grill-structure-r1:${v(1)}`, `grill:grill-risk-r1:${v(1)}`,
    `draft:draft-r2:${v(2)}`, `recheck:grill-structure-r2:${v(2)}`, `recheck:grill-risk-r2:${v(2)}`]);
  assert.ok(batch.receipts.every((r) => r.actor.id === `archon:run1:${r.node}`));
  // Each Grill and recheck receipt carries its round's observations beside an unchanged findings list.
  for (const r of batch.receipts.filter((x) => x.type !== 'draft')) {
    assert.deepEqual(r.observations, [{ criterion: `#${r.round} it works`, intent: 'change', result: 'fail', evidence: `${r.node.replace(/-r\d$/, '')} ran the check` }]);
    assert.deepEqual(r.findings, r.round === 1 ? [{ id: 'S1', severity: 'should', text: 't' }] : []);
    assert.deepEqual(r.rechecked, r.round === 2 ? ['run:run1:grill-structure-r1#S1'] : [], 'the references a reviewer named as resolved');
  }
  assert.ok(batch.receipts.filter((r) => r.type === 'draft').every((r) => r.observations === undefined));
  assert.ok(!batch.receipts.some((r) => r.type === 'po-decision'), 'a run never records a PO decision');
  assert.equal(batch.snapshots.length, 2);
  assert.equal(batch.proposal.expectVersion, v(0));
  assert.equal(buildBatch({ ...record, status: 'failed' }, { actor: 'claude:coord', artifacts: art, status: {} }).batch.proposal, undefined, 'a run that did not settle keeps the evidence but changes no task');
  const reviewNodes = [{ nodeId: 'review-r1', state: 'completed', execution: { attempt: { id: 'review-r1' } } }, { nodeId: 'review-r2', state: 'completed', execution: { attempt: { id: 'review-r2' } } }];
  const events = reviewNodes.map((n, i) => ({ workflow_run_id: 'run1', event_type: 'node_completed', step_name: n.nodeId, data: { attempt: { id: n.nodeId }, node_output: JSON.stringify({ findings: 'x'.repeat(300), verdict: i ? 'approve' : 'changes' }) } }));
  const starts = reviewNodes.map((n) => ({ workflow_run_id: 'run1', event_type: 'node_started', step_name: n.nodeId, data: { attempt: { id: n.nodeId } } }));
  const check = (nodes, reviews, events, run) => reviewProblems(nodes, reviews, Array.isArray(events) ? [...events, ...starts] : events, run);
  const reviews = [{ n: 1, verdict: 'changes' }, { n: 2, verdict: 'approve' }];
  assert.deepEqual(check(reviewNodes, reviews, events, 'run1'), []);
  assert.deepEqual(check(reviewNodes.map((n) => ({ ...n, attempt: { id: 'stale' } })), reviews, events, 'run1'), [], 'only the execution attempt identifies the completed node');
  assert.match(check(reviewNodes.map((n) => ({ ...n, attempt: n.execution.attempt, execution: {} })), reviews, events, 'run1').join(), /review unconfirmed/, 'a top-level attempt cannot establish identity');
  const withOutput = (output) => [{ ...events[0], data: { ...events[0].data, node_output: output } }, events[1]];
  assert.match(check(reviewNodes, reviews, [{ ...events[0], data: { ...events[0].data, attempt: { id: 'old' } } }, events[1]], 'run1').join(), /review unconfirmed/);
  assert.match(check(reviewNodes, reviews, [{ ...events[0], data: { node_output: events[0].data.node_output } }, events[1]], 'run1').join(), /review unconfirmed/);
  assert.match(check([{ ...reviewNodes[0], execution: { attempt: { id: 'new' } } }, reviewNodes[1]], reviews, events, 'run1').join(), /review unconfirmed/);
  assert.match(check([{ ...reviewNodes[0], execution: {} }, reviewNodes[1]], reviews, events, 'run1').join(), /review unconfirmed/);
  const valid = JSON.stringify({ findings: [{ text: 'quoted "verdict": example', 'file\\name': 'a' }], verdict: 'changes' });
  assert.deepEqual(check(reviewNodes, reviews, withOutput(valid), 'run1'), []);
  assert.match(check(reviewNodes, reviews, withOutput('{"verdict":"changes","ver\\u0064ict":"approve"}'), 'run1').join(), /review unconfirmed/);
  assert.match(check(reviewNodes, reviews, { events }, 'run1').join(), /review unconfirmed/);
  assert.match(check(reviewNodes.map((n) => ({ ...n, outputPreview: '{"verdict":"approve"}' })), reviews, undefined, 'run1').join(), /review unconfirmed/);
  assert.match(check(reviewNodes, reviews, [...events, null], 'run1').join(), /review unconfirmed/);
  assert.match(check(reviewNodes, reviews, events.map(({ workflow_run_id, ...e }) => e), undefined).join(), /review unconfirmed/);
  assert.match(check(reviewNodes, reviews, [...events, { workflow_run_id: 'run1', event_type: 'node_failed' }], 'run1').join(), /review unconfirmed/);
  assert.match(check(reviewNodes, reviews, [...events, { workflow_run_id: 'run1', event_type: 'node_started', step_name: 'review-r1' }, { workflow_run_id: 'run1', event_type: 'node_started', step_name: 'review-r1' }], 'run1').join(), /review unconfirmed/);
  assert.match(check(reviewNodes, reviews, [{ ...events[0], data: { ...events[0].data, node_output_spill_path: '/spill' } }, events[1]], 'run1').join(), /review unconfirmed/);
  assert.match(check(reviewNodes, reviews, withOutput(JSON.stringify({ findings: 'x'.repeat(32768), verdict: 'changes' })), 'run1').join(), /review unconfirmed/);

  assert.match(check(reviewNodes, [...reviews, { n: 3, verdict: 'approve' }], events, 'run1').join(), /3 review file\(s\) for 2/);
  assert.match(check(reviewNodes, [null, reviews[1]], events, 'run1').join(), /review mismatch/);
  writeJson(path.join(art, 'reviews/1.json'), null);
  const blocked = { run: 'run1', workflow: 'hornbook-task', provenance: { task: 'DH-9' }, problems: ['review mismatch: invalid review file'] };
  assert.deepEqual(buildBatch(blocked, { actor: 'claude:coord', artifacts: art, status: {} }).batch.receipts.map((r) => r.type), ['run']);
  assert.match(check(reviewNodes, [{ n: 1, verdict: 'approve' }, reviews[1]], events, 'run1').join(), /did not output/);
  for (const invalid of [undefined, [], [...events, events[0]], [{ ...events[0], data: { ...events[0].data, node_output: '{' } }, events[1]], [{ ...events[0], data: { ...events[0].data, node_output_truncated: true } }, events[1]]]) {
    assert.match(check(reviewNodes, reviews, invalid, 'run1').join(), /review unconfirmed/);
  }
});

test('hb upgrade: up to date, a failed validation activates nothing, a passing one activates and keeps rollback', async () => {
  const { upgrade } = await import('../src/upgrade.mjs');
  const { readActive, rollback } = await import('../src/project.mjs');
  const b = builder();
  const p = gitProject();
  // Upgrade works on the project's own manifest, so the project is also the builder fixture here.
  fs.copyFileSync(path.join(b, 'harness.json'), path.join(p, 'harness.json'));
  const first = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(first.activated, true);
  assert.equal(readActive(p).release, first.release);
  assert.equal((await upgrade(p, { validate: () => { throw new Error('must not validate'); } })).upToDate, true);
  // A changed local component makes a candidate; failing validation leaves the active release alone.
  const extra = path.join(p, 'extra-src');
  writeFile(path.join(extra, 'x/SKILL.md'), '---\nname: x\ndescription: x\n---\nx\n');
  const m = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  m.components.extra = { kind: 'skills', source: { type: 'local', path: extra } };
  writeJson(path.join(p, 'harness.json'), m);
  const failed = await upgrade(p, { validate: () => ({ ok: false, results: [{ name: 'claude session', ok: false, detail: 'hook exited 1' }] }) });
  assert.equal(failed.activated, false);
  assert.equal(failed.failed.length, 1);
  assert.equal(readActive(p).release, first.release);
  const passed = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(passed.activated, true);
  assert.equal(passed.previous, first.release);
  assert.equal(rollback(p).id, first.release);
});

test('hb upgrade sees harness.json edits and restores the files after a failed validation', async () => {
  const { upgrade } = await import('../src/upgrade.mjs');
  const { readActive } = await import('../src/project.mjs');
  const p = gitProject();
  fs.copyFileSync(path.join(builder(), 'harness.json'), path.join(p, 'harness.json'));
  const first = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(first.activated, true);
  const m = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  m.policy = { append: ['Migrations need a rollback script.'] };
  writeJson(path.join(p, 'harness.json'), m);
  const manifestBefore = fs.readFileSync(path.join(p, 'harness.json'), 'utf8');
  const lockBefore = fs.readFileSync(path.join(p, 'harness.lock.json'), 'utf8');
  const failed = await upgrade(p, { validate: () => ({ ok: false, results: [{ name: 'x', ok: false, detail: 'y' }] }) });
  assert.equal(failed.activated, false, 'a policy edit is a change, not "nothing newer"');
  assert.equal(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'), manifestBefore, 'the version bump is undone');
  assert.equal(fs.readFileSync(path.join(p, 'harness.lock.json'), 'utf8'), lockBefore, 'the lock is restored');
  assert.equal(readActive(p).release, first.release);
  const passed = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(passed.activated, true);
  assert.equal((await upgrade(p, { validate: () => { throw new Error('must not validate'); } })).upToDate, true);
});

// A backlog reader for which every task is DONE.
const allDone = (s) => s.replace('export function deriveTask(', 'function originalDeriveTask(') + "\nexport function deriveTask(...args) { return { ...originalDeriveTask(...args), stage: 'DONE' }; }\n";

test('upgrade checks an existing ledger with both release readers and restores files on refusal', async () => {
  const { upgrade } = await import('../src/upgrade.mjs');
  const { readActive } = await import('../src/project.mjs');
  const p = gitProject();
  fs.copyFileSync(path.join(builder(), 'harness.json'), path.join(p, 'harness.json'));
  const first = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'A task'], { as: 'claude:coord' });
  refine(p, 'DH-1', 'claude:coord');
  makeReady(p, 'DH-1');
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(p, 'DH-1', 'REVIEW');
  assert.equal(task(p, ['status', 'DH-1', '--json']).stage, 'REVIEW');
  const { batchBaseline: base } = task(p, ['status', 'DH-1', '--json']);
  const { receipt } = task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head: git(p, 'rev-parse', 'origin/hb/task/DH-1'), verdict: 'request changes', findings: ['B1', 'B2'].map((id) => ({ id, severity: 'blocker', text: 'breaks' })) }), '--json'], { as: 'claude:reviewer' });
  // B1 is decided and waits for its repair, B2 for its decision: both keep the task at REVIEW.
  task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'code', dispositions: [{ receipt, finding: 'B1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  const m = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  m.policy = { append: ['A changed policy.'] };
  writeJson(path.join(p, 'harness.json'), m);
  const second = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(second.activated, true);
  assert.equal(second.previous, first.release);
  const changed = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  changed.policy.append.push('Another change.');
  // The next candidate reads the tasks differently, so each upgrade below meets a refusal of its own.
  const reader = path.join(p, 'reader-stage');
  fs.cpSync(components('backlog'), reader, { recursive: true });
  const readerState = path.join(reader, 'lib/state.mjs');
  // It also counts no code finding as open, as a release that turns blocking findings into advice does.
  fs.writeFileSync(readerState, allDone(fs.readFileSync(readerState, 'utf8')).replace("stage: 'DONE' }", "stage: 'DONE', open: { task: [], code: [], owed: [] } }"));
  changed.components.backlog.source.path = reader;
  writeJson(path.join(p, 'harness.json'), changed);
  const before = fs.readFileSync(path.join(p, 'harness.json'));
  const lock = fs.readFileSync(path.join(p, 'harness.lock.json'));
  const activeFile = statePath(p, 'active.json');
  const active = readActive(p);
  // Every task that would change stage is named, with its claim, in the text and as data bound to what was compared.
  task(p, ['new', 'Another task'], { as: 'claude:coord' });
  task(p, ['pause', 'DH-2', '--reason', 'waiting'], { as: 'human:robert' });
  await assert.rejects(upgrade(p, { validate: () => ({ ok: true, results: [] }), actor: 'claude:coord', accept: { fingerprint: 'a'.repeat(64), reason: 'whatever' } }), (e) => {
    assert.match(e.message, /^backlog task DH-1: active stage REVIEW, candidate stage DONE; claimed by codex:w1; findings that would no longer block: receipts\/DH-1\/\S+#B2, receipts\/DH-1\/\S+#B1\nbacklog task DH-2: active stage REFINING, candidate stage DONE; paused: a person must resume it before a decision on it counts\n.*nothing was activated.*\nThis cannot be accepted: DH-1, DH-2 would finish or open again/);
    assert.doesNotMatch(e.message, /--accept/);
    assert.equal(e.fingerprint, null);
    const { ledger, active: from, candidate, tasks } = e.stageChanges;
    assert.match(ledger, /^[0-9a-f]{40}$/);
    assert.equal(from, second.release);
    assert.notEqual(candidate, second.release);
    assert.deepEqual(tasks, [
      { id: 'DH-1', active: 'REVIEW', candidate: 'DONE', claimant: 'codex:w1', paused: false, noLongerBlocking: [`${receipt}#B2`, `${receipt}#B1`] },
      { id: 'DH-2', active: 'REFINING', candidate: 'DONE', claimant: null, paused: true, noLongerBlocking: [] },
    ]);
    return true;
  });
  assert.equal(readActive(p).release, second.release, 'the active release stays');
  assert.deepEqual(fs.readFileSync(path.join(p, 'harness.json')), before, 'the manifest is restored');
  assert.deepEqual(fs.readFileSync(path.join(p, 'harness.lock.json')), lock, 'the lock is restored');
  writeJson(activeFile, { ...active, release: null });
  await assert.rejects(upgrade(p, { validate: () => ({ ok: true, results: [] }) }), /existing backlog has no active reader/);
  assert.equal(readActive(p).release, null);
  assert.deepEqual(fs.readFileSync(path.join(p, 'harness.json')), before);
  assert.deepEqual(fs.readFileSync(path.join(p, 'harness.lock.json')), lock);
  writeJson(activeFile, active);
  fs.rmSync(statePath(p, 'releases', second.release, 'bin/lib/state.mjs'));
  await assert.rejects(upgrade(p, { validate: () => ({ ok: true, results: [] }) }), /active backlog reader unavailable.*missing/);
  assert.equal(readActive(p).release, second.release);
  assert.deepEqual(fs.readFileSync(path.join(p, 'harness.json')), before);
  assert.deepEqual(fs.readFileSync(path.join(p, 'harness.lock.json')), lock);
});

// DH-3062. A copy of the backlog component whose reader sees the stage `stage` (an expression over the derived task `d`)
// and lists no finding of a task it moves; `edit` changes its files first.
function movingReader(p, name, stage, edit = () => {}) {
  const dir = path.join(p, name);
  fs.cpSync(components('backlog'), dir, { recursive: true });
  edit(dir);
  const file = path.join(dir, 'lib/state.mjs');
  fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8').replace('export function deriveTask(', 'function originalDeriveTask(')}
export function deriveTask(...args) { const d = originalDeriveTask(...args), stage = ${stage}; return stage === d.stage ? d : { ...d, stage, open: { task: [], code: [], owed: [] } }; }\n`);
  return dir;
}
// The release before this kind of record: it knows neither the receipt nor the command that writes it.
const beforeRecord = (dir) => {
  for (const file of ['lib/state.mjs', 'commands/delivery.mjs']) {
    const f = path.join(dir, file);
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(", 'upgrade-accepted']);", ']);').replace("'accept-upgrade'(opts)", "'not-yet'(opts)"));
  }
};
const useReader = (p, dir) => {
  const m = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  m.components.backlog.source.path = dir;
  writeJson(path.join(p, 'harness.json'), m);
};
const outcome = async (promise) => { try { return { result: await promise, message: '' }; } catch (error) { return { error, message: error.message }; } };

test('an accepted change of stage activates the release and leaves a record; anything else the person did not read is refused', async () => {
  const { upgrade } = await import('../src/upgrade.mjs');
  const { readActive } = await import('../src/project.mjs');
  const p = gitProject(), remote = path.join(path.dirname(p), 'remote.git');
  fs.copyFileSync(path.join(builder(), 'harness.json'), path.join(p, 'harness.json'));
  useReader(p, movingReader(p, 'reader-old', 'd.stage', beforeRecord));
  // stageSetup: a staged setup would go into the first commit on a task branch and leave with it.
  const options = { validate: () => ({ ok: true, results: [] }), replay: () => ({ ok: true, changes: [], fingerprint: null }), bump: 'patch', stageSetup: false };
  const first = await upgrade(p, options);
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  for (const id of ['DH-1', 'DH-2', 'DH-3']) {
    task(p, ['new', `Task ${id}`], { as: 'claude:coord' });
    refine(p, id, 'claude:coord');
    makeReady(p, id);
    task(p, ['claim', id], { as: 'codex:w1' });
    advance(p, id, id === 'DH-3' ? 'IMPLEMENTING' : 'REVIEW');
  }
  const base = task(p, ['status', 'DH-1', '--json']).batchBaseline;
  const review = (finding) => task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head: git(p, 'rev-parse', 'origin/hb/task/DH-1'), verdict: 'request changes', findings: [{ id: finding, severity: 'blocker', text: 'breaks' }] })], { as: 'claude:reviewer' });
  review('B1');
  task(p, ['pause', 'DH-2', '--reason', 'waiting'], { as: 'human:robert' });
  const candidate = movingReader(p, 'reader-new', "d.stage === 'REVIEW' ? 'VERIFY' : d.stage");
  useReader(p, candidate);
  const tip = () => git(remote, 'rev-parse', 'hb/backlog');
  // Every refusal below leaves the ledger and the active release as they were.
  const refused = async (extra) => {
    const before = tip();
    const { message, error } = await outcome(upgrade(p, { ...options, ...extra }));
    assert.equal(readActive(p).release, first.release, message);
    assert.equal(tip(), before, message);
    return { message, fingerprint: error?.fingerprint, stageChanges: error?.stageChanges };
  };
  const accept = (fingerprint, actor = 'claude:coord') => ({ actor, accept: { fingerprint, reason: 'findings are advice now' } });

  // A changed stage and a changed replay, started as hb release does: one refusal, one fingerprint, one command.
  const replay = () => ({ release: null, limit: 20, replayed: ['r1'], skipped: [], ok: false, fingerprint: 'f'.repeat(64), changes: [{ run: 'r1', workflow: 'hornbook-task', kind: 'verdict', recorded: 'passed', derived: 'blocked' }] });
  const both = await refused({ locked: true, replay });
  assert.match(both.message, /^backlog task DH-1: active stage REVIEW, candidate stage VERIFY; claimed by codex:w1; findings that would no longer block: \S+#B1\nbacklog task DH-2: active stage REVIEW, candidate stage VERIFY; claimed by codex:w1; paused/);
  assert.match(both.message, /r1 hornbook-task verdict: passed -> blocked/);
  // This call does not stand in the project's folder, so the command names the project too.
  assert.match(both.message, /hb upgrade --locked --bump patch --project .+ --accept [0-9a-f]{64} --reason "<why>" --as <name>$/);
  assert.equal(both.message.match(/--project (.+) --accept /)[1], bashQuote(p));
  assert.equal(both.message.match(/--accept ([0-9a-f]{64})/)[1], both.fingerprint);
  assert.equal(new Set(both.message.match(/\b[0-9a-f]{64}\b/g)).size, 1, 'one fingerprint');
  assert.doesNotMatch(both.message, /--accept-replay/);
  const planned = await refused({ activateNow: false });
  assert.match(planned.message, /at another stage/);
  assert.doesNotMatch(planned.message, /--accept/);

  // The fingerprint names what was read: without the replay difference it is another one, and so it is with one more
  // finding or one more task. The replay's own fingerprint accepts no changed stage.
  const stage = await refused({});
  assert.notEqual(stage.fingerprint, both.fingerprint);
  for (const extra of [accept('a'.repeat(64)), accept(both.fingerprint)]) {
    const wrong = await refused(extra);
    assert.match(wrong.message, new RegExp(`the accepted fingerprint ${extra.accept.fingerprint} is not the current one.*--accept ${stage.fingerprint} `));
  }
  const old = await refused({ replay, acceptReplay: { fingerprint: 'f'.repeat(64), reason: 'intended' } });
  assert.match(old.message, new RegExp(`^backlog task DH-1[^]*--accept-replay accepts no changed stage.*--accept ${both.fingerprint} `));
  review('B2');
  const finding = await refused(accept(stage.fingerprint));
  assert.match(finding.message, /#B2/);
  advance(p, 'DH-3', 'REVIEW');
  const third = await refused(accept(finding.fingerprint));
  assert.match(third.message, new RegExp(`backlog task DH-3: active stage REVIEW[^]*--accept ${third.fingerprint} `));

  // Whoever accepts decides about every task that moves; a delegation changes none of the listed facts.
  assert.match((await refused(accept(third.fingerprint, 'claude:stand-in'))).message, /claude:stand-in may not accept the move of DH-1/);
  for (const id of ['DH-1', 'DH-2']) task(p, ['delegate', id, '--role', 'po', '--delegate', 'claude:stand-in', '--channel', 'chat: decide for me'], { as: 'human:robert' });
  assert.match((await refused(accept(third.fingerprint, 'claude:stand-in'))).message, /claude:stand-in may not accept the move of DH-3/);
  task(p, ['delegate', 'DH-3', '--role', 'po', '--delegate', 'claude:stand-in', '--channel', 'chat: decide for me'], { as: 'human:robert' });

  // A second clone that still has the old release.
  git(path.dirname(p), 'clone', '-q', remote, 'second');
  const other = path.join(path.dirname(p), 'second'), state = path.dirname(statePath(p, 'active.json'));
  const give = () => { fs.rmSync(path.join(other, path.basename(state)), { recursive: true, force: true }); fs.cpSync(state, path.join(other, path.basename(state)), { recursive: true }); };
  const there = (...args) => run(other, args, { cli: true, env: { HB_FETCH_WINDOW: '0' } });
  const stages = () => ['DH-1', 'DH-2', 'DH-3', 'DH-4'].map((id) => JSON.parse(there('status', id, '--json').stdout).stage);
  task(p, ['new', 'An idea'], { as: 'claude:coord' });
  give();
  const before = stages();
  assert.deepEqual(before, ['REVIEW', 'REVIEW', 'REVIEW', 'IDEA']);

  // What another clone wrote since is compared too, although this clone has not fetched it.
  const elsewhere = (...args) => { const r = there(...args); assert.equal(r.status, 0, r.stderr); };
  elsewhere('pause', 'DH-3', '--reason', 'look again', '--as', 'human:robert');
  const unread = await refused(accept(third.fingerprint, 'claude:stand-in'));
  assert.match(unread.message, /backlog task DH-3: [^\n]*; paused: [^]*the accepted fingerprint \S+ is not the current one/);

  // The command of the refusal with both differences, exactly as printed.
  const last = await refused({ locked: true, replay });
  const [, lock, bump, fingerprint] = last.message.match(/hb upgrade --(locked) --bump (\S+) --project .+ --accept (\S+) --reason/);
  const printed = { ...options, replay, locked: lock === 'locked', bump, ...accept(fingerprint, 'claude:stand-in') };

  // A write that lands after the comparison, while the runs are replayed: nothing is recorded on a backlog nobody compared.
  // It changes no listed fact, so the same command is taken below.
  let during;
  const raced = await outcome(upgrade(p, { ...printed, replay: () => { elsewhere('new', 'Another idea', '--as', 'claude:coord'); during = tip(); return replay(); } }));
  assert.match(raced.message, /the backlog changed while the upgrade compared it; nothing was recorded or activated\. Run the same command again/);
  assert.equal(tip(), during);
  assert.equal(readActive(p).release, first.release);

  // A ledger that refuses the record keeps the old release active.
  const hook = path.join(remote, 'hooks/pre-receive');
  writeFile(hook, '#!/bin/sh\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  assert.match((await refused(printed)).message, /accept-upgrade/);
  fs.rmSync(hook);

  // An activation that fails after the record keeps the old release, and the next try writes no second record.
  const foreign = statePath(p, 'bin/foreign.txt'), unrecorded = tip();
  fs.writeFileSync(foreign, 'not from a release\n');
  const stopped = await outcome(upgrade(p, printed));
  assert.match(stopped.message, /collision: \S+foreign\.txt/);
  assert.match(stopped.message, /no project file was written[^]*\nThe acceptance is already recorded in the backlog\..*run the same command again; it adds no second record/);
  assert.doesNotMatch(stopped.message, /nothing written/);
  assert.deepEqual(stopped.error.acceptance, { recorded: true, fingerprint });
  assert.equal(readActive(p).release, first.release);
  fs.rmSync(foreign);
  const recorded = tip();
  assert.equal(git(remote, 'rev-parse', `${recorded}^`), unrecorded, 'one record');

  const { result, message } = await outcome(upgrade(p, printed));
  assert.equal(result?.activated, true, message);
  assert.equal(readActive(p).release, result.release);
  assert.equal(tip(), recorded, 'no second record');
  const local = JSON.parse(fs.readFileSync(statePath(p, 'replay-accepted.jsonl'), 'utf8'));
  assert.deepEqual([local.fingerprint, local.reason, local.release], ['f'.repeat(64), 'findings are advice now', result.release]);
  const now = (id) => JSON.parse(run(p, ['status', id, '--json'], { cli: true }).stdout);
  assert.deepEqual(['DH-1', 'DH-2', 'DH-3', 'DH-4'].map((id) => now(id).stage), ['VERIFY', 'VERIFY', 'VERIFY', 'IDEA']);
  assert.equal(now('DH-1').claim.actor.id, 'codex:w1');
  assert.equal(now('DH-2').condition, 'PAUSED');

  // The old release reads the same stages and names the record and its commit only as warnings.
  assert.deepEqual(stages(), before);
  const about = (r) => `${r.stdout}${r.stderr}`.split('\n').filter((line) => line.includes('upgrade-accepted') || line.includes(recorded.slice(0, 12)));
  const warned = about(there('verify'));
  assert.equal(warned.length, 2, warned.join('\n'));
  for (const line of warned) assert.match(line, /^\s*warn /);
  give();
  assert.deepEqual(about(there('verify')), []);
  for (const [id, was] of [['DH-1', true], ['DH-2', true], ['DH-3', true], ['DH-4', false]]) {
    const lines = there('history', id).stdout.split('\n').filter((line) => line.includes('upgrade-accepted'));
    assert.equal(lines.length, was ? 1 : 0, id);
    if (was) for (const said of ['claude:stand-in', 'findings are advice now', 'REVIEW -> VERIFY', first.release, result.release]) assert.ok(lines[0].includes(said), `${said}: ${lines[0]}`);
    const row = JSON.parse(there('history', id, '--json').stdout).history.find((r) => r.type === 'upgrade-accepted');
    if (was) assert.deepEqual([row.actor.id, row.reason, row.from, row.to, row.moves.map((m) => m.id)], ['claude:stand-in', 'findings are advice now', first.release, result.release, ['DH-1', 'DH-2', 'DH-3']]);
  }

  // The same acceptance by the same person for the same reason is one record; another person or another reason is a new one.
  const { reason, from, to, moves } = JSON.parse(there('history', 'DH-1', '--json').stdout).history.find((r) => r.type === 'upgrade-accepted');
  const again = (as, extra) => { const was = tip(); task(p, ['accept-upgrade', '--file', writeJsonFile(tmp(), 'a.json', { ledger: was, fingerprint, reason, from, to, tasks: moves, ...extra })], { as }); return tip() !== was; };
  assert.deepEqual([again('claude:stand-in'), again('claude:coord'), again('claude:coord'), again('claude:coord', { reason: 'read by me too' })], [false, true, false, true]);

  // DH-4 names neither coordinator nor PO, so anyone may accept its move.
  useReader(p, movingReader(p, 'reader-idea', "d.stage === 'REVIEW' ? 'VERIFY' : d.stage === 'IDEA' ? 'REFINING' : d.stage"));
  const idea = await outcome(upgrade(p, options));
  assert.match(idea.message, /^backlog task DH-4: active stage IDEA, candidate stage REFINING\nbacklog task DH-5: /);
  const taken = await outcome(upgrade(p, { ...options, ...accept(idea.error.fingerprint, 'claude:anyone') }));
  assert.equal(taken.result?.activated, true, taken.message);

  // Nothing differs any more: an acceptance from before lets the upgrade go on and records nothing.
  const m = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  m.policy = { append: ['A changed policy.'] };
  writeJson(path.join(p, 'harness.json'), m);
  const settled = tip();
  const clean = await outcome(upgrade(p, { ...options, ...accept(idea.error.fingerprint) }));
  assert.equal(clean.result?.activated, true, clean.message);
  assert.equal(tip(), settled);
});

// The rule before DH-3111, as 0.12.873 has it: a dependency that is sent back or closed holds a landed task back too.
const beforeLanded = (dir) => {
  const file = path.join(dir, 'lib/state.mjs'), text = fs.readFileSync(file, 'utf8');
  const old = text.replace('const holdingBack = (first) => {', '$& return dependencyReasons(first);');
  assert.notEqual(old, text);
  fs.writeFileSync(file, old);
  beforeRecord(dir);
};

test('an update goes through although finished tasks wait for a repair, and their cards show it (DH-3136)', async () => {
  const { checkLedger, upgrade } = await import('../src/upgrade.mjs');
  const { formatImpact } = await import('../src/upgrade-impact.mjs');
  const { readActive } = await import('../src/project.mjs');
  const p = gitProject(), remote = path.join(path.dirname(p), 'remote.git');
  fs.copyFileSync(path.join(builder(), 'harness.json'), path.join(p, 'harness.json'));
  useReader(p, movingReader(p, 'reader-873', 'd.stage', beforeLanded));
  const options = { validate: () => ({ ok: true, results: [] }), replay: () => ({ ok: true, changes: [], fingerprint: null }), bump: 'patch', stageSetup: false };
  const first = await upgrade(p, options);
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const make = (id, fields) => { task(p, ['new', 'Task ' + id], { as: 'claude:coord' }); refine(p, id, 'claude:coord', fields); };
  // Delivered outside the workflows, which needs no claim and no run: its record then names the dependency.
  const direct = (id) => {
    git(p, 'checkout', '-q', 'main');
    git(p, 'pull', '-q', 'origin', 'main');
    const base = git(p, 'rev-parse', 'HEAD');
    writeFile(path.join(p, 'work', id + '.txt'), 'done\n');
    git(p, 'add', 'work');
    git(p, 'commit', '-qm', 'work on ' + id);
    git(p, 'push', '-q', 'origin', 'main');
    const head = git(p, 'rev-parse', 'HEAD'), dir = tmp();
    task(p, ['record', id, 'review', '--file', writeJsonFile(dir, 'r.json', { base, head, verdict: 'approve', findings: [] })], { as: 'claude:reviewer' });
    const { status, stderr } = runSync(['direct', id, '--range', base + '..' + head, '--implementer', 'claude:builder', '--channel', 'chat: do it directly', '--checks', writeJsonFile(dir, 'c.json', { commit: head, checks: [{ name: 'test', command: 'npm test', exitCode: 0 }] }), '--as', 'human:robert'],
      { project: p, cwd: p, env: { ...process.env, HB_ACTOR: '', HB_SESSION: '' }, live: [] });
    assert.equal(status, 0, stderr);
  };
  const accepted = (id) => task(p, ['accept', id, '--channel', 'chat: accepted'], { as: 'human:robert' });
  make('DH-1');
  direct('DH-1');
  for (const [id, stage] of [['DH-2', 'DONE'], ['DH-3', 'ACCEPTANCE']]) {
    make(id, { dependencies: '[DH-1]' });
    makeReady(p, id);
    task(p, ['claim', id], { as: 'codex:w1' });
    advance(p, id, stage);
  }
  // DH-4 waits for DH-1 only through DH-2; DH-6 is the only child of DH-7 and depends on DH-5, which is closed below.
  make('DH-4', { dependencies: '[DH-2]' });
  direct('DH-4');
  make('DH-5');
  direct('DH-5');
  make('DH-6', { dependencies: '[DH-5]' });
  direct('DH-6');
  accepted('DH-6');
  make('DH-7');
  assert.equal(link(p, 'DH-6', 'DH-7').status, 0);
  // The active release sends both back itself, so it is what moves the cards of the finished tasks.
  for (const id of ['DH-1', 'DH-5']) task(p, ['reject', id, '--to', 'REFINING', '--reason', 'broken', '--channel', 'chat: no'], { as: 'human:robert', cli: true });
  task(p, ['close', 'DH-5', '--kind', 'obsolete', '--reason', 'not needed'], { as: 'human:robert', cli: true });
  const cards = () => Object.fromEntries(git(remote, 'grep', '-h', '-E', '^(id|status):', 'hb/backlog', '--', 'tasks').replaceAll(/^\w+: /gm, '').split('\n').reduce((rows, v, i) => (i % 2 ? rows.at(-1).push(v) : rows.push([v]), rows), []));
  const old = cards();
  assert.deepEqual([old['DH-2'], old['DH-3']], ['READY', 'READY']);

  // A release that finishes DH-3 and DH-4 without the owner's acceptance: that is never accepted, and the refusal says how
  // the wait of each ends, for DH-4 at the task that depends on the repaired one directly.
  useReader(p, movingReader(p, 'reader-forced', "['DH-3', 'DH-4'].includes(args[1]) ? 'DONE' : d.stage"));
  // Another bump than below: one process would read a second release with the same number from the first one's modules.
  const { message, error } = await outcome(upgrade(p, { ...options, bump: 'minor' }));
  assert.equal(readActive(p).release, first.release);
  assert.equal(error.fingerprint, null);
  assert.doesNotMatch(message, /--accept/);
  const sentence = message.slice(message.indexOf('This cannot be accepted'));
  assert.equal(sentence, ['This cannot be accepted: DH-3, DH-4 would finish or open again, or cannot be read by one of the releases.',
    ...['DH-3', 'DH-2'].map((id) => id + ' waits for DH-1, which is REFINING. Settle that under the active release: hb task override ' + id + ' --dependency DH-1 --reason "<why>" --as <name>')].join('\n'));
  const preview = await checkLedger(p, readActive(p), statePath(p, 'build', error.stageChanges.candidate), { preview: true });
  assert.ok(formatImpact({ status: 'changes', ...preview }).includes(sentence), 'the preview says the same');

  // The release that keeps a landed task landed: the usual command accepts every finished task, and it works as printed.
  accepted('DH-4');
  useReader(p, components('backlog'));
  const waiting = await outcome(upgrade(p, options));
  assert.deepEqual(waiting.error.stageChanges.tasks.map((t) => [t.id, t.active, t.candidate]), [
    ['DH-2', 'READY', 'DONE'], ['DH-3', 'READY', 'ACCEPTANCE'], ['DH-4', 'REFINING', 'DONE'], ['DH-6', 'REFINING', 'DONE'], ['DH-7', 'REFINING', 'DONE']]);
  assert.doesNotMatch(waiting.message, /cannot be accepted/);
  const [, fingerprint] = waiting.message.match(/accept exactly these: hb upgrade .*--accept ([0-9a-f]{64}) --reason "<why>" --as <name>$/);
  const taken = await outcome(upgrade(p, { ...options, actor: 'claude:coord', accept: { fingerprint, reason: 'they had landed' } }));
  assert.equal(taken.result?.activated, true, taken.message);

  // The next write of any task shows them on the board, and does so again when a computer on the old release moved the cards back.
  const shown = { 'DH-2': 'DONE', 'DH-3': 'ACCEPTANCE', 'DH-4': 'DONE', 'DH-6': 'DONE', 'DH-7': 'DONE' };
  const read = () => { const now = cards(); return Object.fromEntries(Object.keys(shown).map((id) => [id, now[id]])); };
  task(p, ['new', 'Another task'], { as: 'claude:coord', cli: true });
  assert.deepEqual(read(), shown);
  const setBack = (ids) => {
    const files = git(remote, 'ls-tree', '-r', '--name-only', 'hb/backlog', '--', 'tasks').split('\n').filter((file) => ids.includes(/^tasks\/(dh-\d+) /.exec(file)?.[1].toUpperCase()));
    importCommits(remote, 'refs/heads/hb/backlog', [{ files: Object.fromEntries(files.map((file) => [file, git(remote, 'show', 'hb/backlog:' + file).replace(/^status: .*$/m, 'status: READY') + '\n'])), message: 'an old release writes' }]);
    for (const id of ids) assert.equal(cards()[id], 'READY');
  };
  // The parent alone too: it has no finishing receipt of its own.
  for (const ids of [['DH-2', 'DH-3'], ['DH-7']]) {
    setBack(ids);
    task(p, ['new', 'One more task'], { as: 'claude:coord', cli: true });
    assert.deepEqual(read(), shown, ids.join());
  }

  // DH-8 finished on top of DH-9, which was sent back and now depends on DH-8: a circle whose finished card is read first.
  refine(p, 'DH-9', 'claude:coord');
  direct('DH-9');
  refine(p, 'DH-8', 'claude:coord', { dependencies: '[DH-9]' });
  direct('DH-8');
  accepted('DH-8');
  task(p, ['reject', 'DH-9', '--to', 'REFINING', '--reason', 'broken', '--channel', 'chat: no'], { as: 'human:robert' });
  refine(p, 'DH-9', 'claude:coord', { dependencies: '[DH-8]' });
  makeReady(p, 'DH-9');
  task(p, ['claim', 'DH-9'], { as: 'codex:w1' });
  setBack(['DH-8']);
  const { status, stderr } = run(p, ['accept', 'DH-8', '--channel', 'chat'], { as: 'claude:coord' });
  assert.equal(status, 1);
  assert.match(stderr, /refused: this write would move DH-8 from DONE to ACCEPTANCE/);
  for (const stale of [['DH-8'], ['DH-8', 'DH-9']]) {
    setBack(stale);
    task(p, ['heartbeat', 'DH-9'], { as: 'codex:w1' });
    assert.deepEqual([cards()['DH-8'], cards()['DH-9']], ['DONE', 'IMPLEMENTING'], stale.join());
  }
});

test('an upgrade never opens a finished task again, whatever is accepted', async () => {
  const { upgrade } = await import('../src/upgrade.mjs');
  const { readActive } = await import('../src/project.mjs');
  const p = gitProject();
  fs.copyFileSync(path.join(builder(), 'harness.json'), path.join(p, 'harness.json'));
  useReader(p, movingReader(p, 'reader-done', "'DONE'"));
  const options = { validate: () => ({ ok: true, results: [] }), actor: 'claude:coord', accept: { fingerprint: 'a'.repeat(64), reason: 'whatever' } };
  const first = await upgrade(p, options);
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'A task'], { as: 'claude:coord' });
  useReader(p, components('backlog'));
  const { message, error } = await outcome(upgrade(p, options));
  assert.match(message, /^backlog task DH-1: active stage DONE, candidate stage IDEA\n[^]*\nThis cannot be accepted: DH-1 would finish or open again/);
  assert.doesNotMatch(message, /--accept/);
  assert.equal(error.fingerprint, null);
  assert.equal(readActive(p).release, first.release);
});

test('upgrade refuses candidate readers that lose tasks, cannot parse, change stages, or are unavailable', async () => {
  const { checkLedger, upgrade } = await import('../src/upgrade.mjs');
  const { readActive } = await import('../src/project.mjs');
  const variants = {
    dropped: [(s) => s.replace('return { tasks, receipts, ', 'tasks.clear(); return { tasks, receipts, '), 'candidate backlog reader: missing or duplicate task files'],
    unparseable: [(s) => s.replace('const task = parseTask(text);', "throw new Error('cannot parse task'); const task = parseTask(text);"), 'candidate backlog reader: tasks/dh-1 - A-task.md: cannot parse task'],
    stage: [allDone, /^backlog task DH-1: active stage IDEA, candidate stage DONE\n/],
    unavailable: [(s) => s.replace('export function buildModel(', 'function buildModel('), 'candidate backlog reader unavailable or incompatible: incompatible reader API'],
  };
  const p = gitProject();
  fs.copyFileSync(path.join(builder(), 'harness.json'), path.join(p, 'harness.json'));
  await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'A task'], { as: 'claude:coord' });
  for (const [variant, [modify, message]] of Object.entries(variants)) {
    // A folder of its own per variant: Node keeps an imported module by its path.
    const candidate = path.join(p, `candidate-${variant}`);
    fs.cpSync(components('backlog'), path.join(candidate, 'bin'), { recursive: true });
    const state = path.join(candidate, 'bin/lib/state.mjs');
    fs.writeFileSync(state, modify(fs.readFileSync(state, 'utf8')));
    await assert.rejects(checkLedger(p, readActive(p), candidate), { message }, variant);
  }
  // A task finding counts like a code finding, and a reader that names no findings says nothing about them.
  refine(p, 'DH-1', 'claude:coord');
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [{ id: 'G1', severity: 'blocker', text: 'wrong' }] })], { as: 'claude:reviewer' });
  // Nor does a stage before the present one: there the task waits, so nothing stops blocking it.
  for (const [variant, open, expected, stage = 'DONE'] of [['released', '{ task: [], code: [] }', [/#G1$/]], ['silent', 'undefined', null], ['earlier', '{ task: [], code: [] }', [], 'IDEA']]) {
    const candidate = path.join(p, `candidate-${variant}`);
    fs.cpSync(components('backlog'), path.join(candidate, 'bin'), { recursive: true });
    const state = path.join(candidate, 'bin/lib/state.mjs');
    fs.writeFileSync(state, allDone(fs.readFileSync(state, 'utf8')).replace("stage: 'DONE' }", `stage: '${stage}', open: ${open} }`));
    await assert.rejects(checkLedger(p, readActive(p), candidate), (e) => {
      const { noLongerBlocking: found } = e.stageChanges.tasks[0];
      if (expected) { assert.equal(found.length, expected.length, `${found}`); expected.forEach((re, i) => assert.match(found[i], re)); } else assert.equal(found, null);
      assert.equal(e.message.includes('no longer block'), !!expected?.length);
      return true;
    }, variant);
  }
  // Through hb itself the direct preflight answers in a project without Archon, whose runs a record has to read.
  const hb = (...args) => spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), 'task', 'direct', ...args, '--as', 'human:nobody', '--project', p], { cwd: p, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: path.join(p, 'no-tools') } });
  const asked = hb('--preflight', 'DH-1');
  assert.match(asked.stdout, /^DH-1: human:nobody may not record it/, asked.stderr);
  assert.match(hb('DH-1').stderr, /cannot read this project's runs from Archon/);
  // An installed script from before the option says so, and asks for nothing a record needs.
  const older = path.join(p, 'older-script');
  fs.cpSync(components('backlog'), older, { recursive: true });
  const list = path.join(older, 'lib/task-args.mjs');
  fs.writeFileSync(list, fs.readFileSync(list, 'utf8').replaceAll(/ preflight|, 'preflight'/g, ''));
  const pinned = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  pinned.components.backlog.source.path = older;
  writeJson(path.join(p, 'harness.json'), pinned);
  await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  const tip = git(p, 'rev-parse', 'origin/hb/backlog');
  const old = hb('--preflight', 'DH-1');
  assert.equal(old.status, 1);
  assert.match(old.stderr, /installed task script.*--preflight.*hb upgrade/);
  assert.doesNotMatch(old.stderr, /--range|--checks/);
  assert.equal(git(p, 'ls-remote', 'origin', 'refs/heads/hb/backlog').split(/\s/)[0], tip);
});

test('upgrade supplies both readers the complete snapshot even if the active ledger reader drops files', async () => {
  const { upgrade } = await import('../src/upgrade.mjs');
  const p = gitProject();
  fs.copyFileSync(path.join(builder(), 'harness.json'), path.join(p, 'harness.json'));
  const first = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'A task'], { as: 'claude:coord' });
  const ledger = statePath(p, 'releases', first.release, 'bin/lib/ledger.mjs');
  const text = fs.readFileSync(ledger, 'utf8');
  fs.writeFileSync(ledger, text.replace('export function readLedger(', 'function originalReadLedger(') + `\nexport function readLedger(...args) { const result = originalReadLedger(...args); return { ...result, files: result.files.filter(([name]) => !name.startsWith('tasks/')) }; }\n`);
  const state = statePath(p, 'releases', first.release, 'bin/lib/state.mjs');
  const stateText = fs.readFileSync(state, 'utf8');
  fs.writeFileSync(state, stateText.replace('export function buildModel(', 'function originalBuildModel(') + `\nexport function buildModel(files, order) { if (![...files.keys()].some((name) => name.startsWith('tasks/'))) throw new Error('missing task input'); return originalBuildModel(files, order); }\n`);
  const manifest = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  manifest.policy = { append: ['Changed policy.'] };
  writeJson(path.join(p, 'harness.json'), manifest);
  const upgraded = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(upgraded.activated, true);
});
