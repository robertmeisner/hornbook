// DH-1427: hb ablate lists the removable instruction items (AGENTS.md `##` sections and hb-* skills), writes one variant
// per item with that item absent, and reads replay score cards (DH-1412's bench-replay cards) for the full set and each
// variant into per-item changes and a fixed verdict. Fixture projects and fixture cards; no network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
let n = 0;
const tmp = () => fs.mkdtempSync(path.join(TEST_TMP, `ablate-${n++}-`));

function hb(args, project) {
  return spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'ablate', ...args, '--project', project], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_FETCH_WINDOW: '0' },
  });
}
const json = (res) => {
  assert.equal(res.status, 0, res.stderr + res.stdout);
  return JSON.parse(res.stdout);
};

// Every file under dir with its bytes, to show a folder unchanged.
function snapshot(dir) {
  const out = {};
  const visit = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) visit(child);
      else out[child] = fs.readFileSync(path.join(dir, child)).toString('base64');
    }
  };
  visit('');
  return out;
}

const SECTIONS = {
  intro: '# Project rules\n\nRead this first.\n\n',
  one: '## Workflows are mandatory\n\nEvery change goes through a task.\n\n',
  two: '## Test files\n\nOnly *.test.mjs run.\n\n```md\n## not a heading inside a fence\n```\n\n',
  three: '## Costs\n\nRegenerate docs/costs.md after a batch.\n',
};
const AGENTS = SECTIONS.intro + SECTIONS.one + SECTIONS.two + SECTIONS.three;

function fixtureProject() {
  const project = tmp();
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
    fs.writeFileSync(path.join(project, rel), text);
  };
  put('AGENTS.md', AGENTS);
  put('.claude/skills/hb-alpha/SKILL.md', '---\nname: hb-alpha\n---\nAlpha skill.\n');
  put('.agents/skills/hb-alpha/SKILL.md', '---\nname: hb-alpha\n---\nAlpha skill.\n');
  put('.agents/skills/hb-beta/SKILL.md', '---\nname: hb-beta\n---\nBeta skill.\n');
  put('.agents/skills/hb-beta/reference/more.md', 'More beta text.\n');
  put('.agents/skills/ponytail/SKILL.md', 'Not an hb skill.\n');
  put('src/app.mjs', 'export const app = 1;\n');
  return project;
}

test('list: three AGENTS.md sections and two hb-* skills give five items with id, kind and size', () => {
  const project = fixtureProject();
  const { items } = json(hb(['list', '--json'], project));
  assert.deepEqual(items.map((i) => [i.id, i.kind, i.size]), [
    ['agents:workflows-are-mandatory', 'agents-section', SECTIONS.one.length],
    ['agents:test-files', 'agents-section', SECTIONS.two.length],
    ['agents:costs', 'agents-section', SECTIONS.three.length],
    ['skill:hb-alpha', 'skill', '---\nname: hb-alpha\n---\nAlpha skill.\n'.length],
    ['skill:hb-beta', 'skill', '---\nname: hb-beta\n---\nBeta skill.\n'.length + 'More beta text.\n'.length],
  ]);
});

test('plan: one variant per item with only that item absent; the project is unchanged; --out inside it is refused', () => {
  const project = fixtureProject();
  const before = snapshot(project);
  const out = path.join(tmp(), 'variants');
  const plan = json(hb(['plan', '--out', out, '--json'], project));
  assert.equal(plan.variants.length, 5);
  assert.deepEqual(snapshot(project), before);

  const instructionFiles = Object.keys(before).filter((f) => f === 'AGENTS.md' || /^\.(claude|agents)\/skills\/hb-/.test(f));
  assert.equal(instructionFiles.length, 5);
  for (const v of plan.variants) {
    const meta = JSON.parse(fs.readFileSync(path.join(out, v.folder, 'variant.json'), 'utf8'));
    assert.equal(meta.item, v.id);
    const files = snapshot(path.join(out, v.folder, 'files'));
    const skill = v.id.startsWith('skill:') && v.id.slice(6);
    const expected = {};
    for (const f of instructionFiles) {
      if (skill && f.split('/')[2] === skill) continue;
      expected[f] = before[f];
    }
    if (!skill) {
      assert.deepEqual(meta.removed, []);
      const section = { 'agents:workflows-are-mandatory': SECTIONS.one, 'agents:test-files': SECTIONS.two, 'agents:costs': SECTIONS.three }[v.id];
      expected['AGENTS.md'] = Buffer.from(AGENTS.replace(section, '')).toString('base64');
    } else {
      const removed = [...new Set(Object.keys(before).filter((f) => f.split('/')[2] === skill).map((f) => f.split('/').slice(0, 3).join('/')))];
      assert.deepEqual([...meta.removed].sort(), removed.sort());
    }
    assert.deepEqual(files, expected, v.id);
  }

  const inside = path.join(project, 'variants');
  const refused = hb(['plan', '--out', inside], project);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /--out .* is inside the project/);
  assert.equal(fs.existsSync(inside), false);
  const full = hb(['plan', '--out', out], project);
  assert.notEqual(full.status, 0);
  assert.match(full.stderr, /is not empty/);
  assert.deepEqual(snapshot(project), before);
});

// A card as the replay benchmark (DH-1412, bench-replay run) writes it.
const card = (task, kind, solved, reviewRounds, wallSeconds, costUsd, arm = 'harness') => ({
  task, arm, sizeClass: 'M', kind, model: 'claude/m1', effort: 'high', solved, regressed: false, wallSeconds, costUsd, reviewRounds,
});
function work(dir, cards, item) {
  fs.mkdirSync(path.join(dir, 'cards'), { recursive: true });
  for (const c of cards) fs.writeFileSync(path.join(dir, 'cards', `${c.task}-${c.arm}.json`), JSON.stringify(c));
  if (item) fs.writeFileSync(path.join(dir, 'variant.json'), JSON.stringify({ item, kind: item.split(':')[0] }));
}
// Six tasks: T1 to T3 code, T4 to T6 documentation; five of six solved, one review round each.
const FULL = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map((t, i) => card(t, i < 3 ? 'code' : 'docs', t !== 'T6', 1, 100, 1));

function cards() {
  const root = tmp();
  work(path.join(root, 'full'), [...FULL, card('T1', 'code', false, 0, 10, 0.1, 'direct')]);
  const variants = path.join(root, 'variants');
  // Removing the costs section: same passes and rounds, a bit slower and dearer.
  work(path.join(variants, 'agents-costs'), FULL.map((c) => ({ ...c, wallSeconds: 110, costUsd: 1.5 })), 'agents:costs');
  // Removing hb-alpha: T1 and T2 (code) fail and need an extra round.
  work(path.join(variants, 'skill-hb-alpha'), FULL.map((c) => (['T1', 'T2'].includes(c.task) ? { ...c, solved: false, reviewRounds: 2 } : c)), 'skill:hb-alpha');
  // Removing hb-beta: only four tasks replayed.
  work(path.join(variants, 'skill-hb-beta'), FULL.slice(0, 4), 'skill:hb-beta');
  return { root, full: path.join(root, 'full'), variants };
}

test('report: per item the change in pass rate, rounds, wall time and cost with the task count, overall and per kind; 4 tasks is not enough evidence; nothing written', () => {
  const project = fixtureProject();
  const { root, full, variants } = cards();
  const before = snapshot(root);
  const projectBefore = snapshot(project);
  const r = json(hb(['report', '--full', full, '--variants', variants, '--json'], project));
  assert.deepEqual(snapshot(root), before);
  assert.deepEqual(snapshot(project), projectBefore);

  const costs = r.items.find((i) => i.id === 'agents:costs');
  assert.deepEqual(costs.rows.map((row) => [row.workKind, row.tasks]), [[null, 6], ['code', 3], ['docs', 3]]);
  const overall = costs.rows[0];
  assert.deepEqual([overall.passRate.change, overall.reviewRounds.change, overall.wallSeconds.change, overall.costUsd.change], [0, 0, 10, 0.5]);
  assert.equal(costs.rows[1].verdict, 'not enough evidence');

  const alpha = r.items.find((i) => i.id === 'skill:hb-alpha');
  const code = alpha.rows.find((row) => row.workKind === 'code');
  assert.equal(code.passRate.full, 1);
  assert.equal(code.passRate.change, -0.666667);
  assert.equal(code.reviewRounds.change, 0.666667);
  assert.equal(alpha.rows.find((row) => row.workKind === 'docs').passRate.change, 0);

  const beta = r.items.find((i) => i.id === 'skill:hb-beta');
  assert.equal(beta.rows[0].tasks, 4);
  assert.equal(beta.rows[0].verdict, 'not enough evidence');
  assert.equal(beta.verdict, 'not enough evidence');

  const text = hb(['report', '--full', full, '--variants', variants], project);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /skill:hb-beta/);
});

test('verdict: over 6 tasks, removal that kept pass rate and rounds is no benefit; removal that lowered pass rate is keep', () => {
  const project = fixtureProject();
  const { full, variants } = cards();
  const r = json(hb(['report', '--full', full, '--variants', variants, '--json'], project));
  const verdict = (id) => r.items.find((i) => i.id === id);
  assert.equal(verdict('agents:costs').rows[0].tasks, 6);
  assert.equal(verdict('agents:costs').verdict, 'no benefit: propose removal or shortening');
  assert.equal(verdict('skill:hb-alpha').rows[0].tasks, 6);
  assert.equal(verdict('skill:hb-alpha').verdict, 'keep');
  assert.deepEqual(r.proposed, [{ item: 'agents:costs', workKind: null }]);
});
