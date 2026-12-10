// DH-1658: hb ablate also lists and plans the skills a project declares as its own (`ablate.skills` in hornbook.json),
// refuses an `ablate.skills` that is not a list, and `report --arm <name>` reads only that arm's cards and never pairs
// cards of different graders. Fixture projects and fixture cards; no network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
let n = 0;
const tmp = () => fs.mkdtempSync(path.join(TEST_TMP, `ablate-own-${n++}-`));

function hb(args, project) {
  return spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'ablate', ...args, '--project', project], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_FETCH_WINDOW: '0' },
  });
}
const json = (res) => {
  assert.equal(res.status, 0, res.stderr + res.stdout);
  return JSON.parse(res.stdout);
};

function fixtureProject(skills = ['media-*']) {
  const project = tmp();
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
    fs.writeFileSync(path.join(project, rel), text);
  };
  put('hornbook.json', JSON.stringify({ ablate: { skills } }));
  put('AGENTS.md', '# Rules\n\n## Costs\n\nRegenerate costs.\n');
  put('.claude/skills/hb-alpha/SKILL.md', 'Alpha skill.\n');
  put('.claude/skills/media-review/SKILL.md', 'Review media.\n');
  put('.claude/skills/media-review/reference/style.md', 'House style.\n');
  put('.agents/skills/ponytail/SKILL.md', 'Not a project skill.\n');
  return project;
}

test('list: a skill matching ablate.skills is an item; an undeclared skill such as ponytail is not', () => {
  const { items } = json(hb(['list', '--json'], fixtureProject()));
  const ids = items.map((i) => i.id);
  assert.ok(ids.includes('skill:media-review'), ids.join(', '));
  assert.equal(items.find((i) => i.id === 'skill:media-review').kind, 'skill');
  assert.ok(!ids.includes('skill:ponytail'), ids.join(', '));
});

test('plan: the media-review variant removes its folder and every other variant keeps it', () => {
  const project = fixtureProject();
  const out = path.join(tmp(), 'variants');
  const plan = json(hb(['plan', '--out', out, '--json'], project));
  const media = plan.variants.find((v) => v.id === 'skill:media-review');
  assert.ok(media, plan.variants.map((v) => v.id).join(', '));
  const meta = JSON.parse(fs.readFileSync(path.join(out, media.folder, 'variant.json'), 'utf8'));
  assert.deepEqual(meta.removed, ['.claude/skills/media-review']);
  assert.equal(fs.existsSync(path.join(out, media.folder, 'files/.claude/skills/media-review')), false);
  const others = plan.variants.filter((v) => v !== media);
  assert.ok(others.length >= 2);
  for (const v of others) {
    const dir = path.join(out, v.folder, 'files/.claude/skills/media-review');
    assert.equal(fs.readFileSync(path.join(dir, 'reference/style.md'), 'utf8'), 'House style.\n', v.id);
  }
});

test('list and plan refuse an ablate.skills that is not a list, naming ablate.skills', () => {
  const project = fixtureProject('media-*');
  const list = hb(['list'], project);
  assert.notEqual(list.status, 0);
  assert.match(list.stderr, /ablate\.skills/);
  const plan = hb(['plan', '--out', path.join(tmp(), 'variants')], project);
  assert.notEqual(plan.status, 0);
  assert.match(plan.stderr, /ablate\.skills/);
});

// A card as `hb bench-replay run --arms` writes it: `arm` is the arm's name, `grader` the grader that judged it.
const card = (task, arm, grader) => ({
  task, arm, grader, sizeClass: 'M', kind: 'code', model: 'claude/m1', effort: 'high', solved: true, regressed: false, wallSeconds: 100, costUsd: 1, reviewRounds: 1,
});
function work(dir, cards, item) {
  fs.mkdirSync(path.join(dir, 'cards'), { recursive: true });
  for (const c of cards) fs.writeFileSync(path.join(dir, 'cards', `${c.task}-${c.arm}.json`), JSON.stringify(c));
  if (item) fs.writeFileSync(path.join(dir, 'variant.json'), JSON.stringify({ item, kind: 'skill' }));
}

test('report --arm derived reads only that arm and leaves out a task whose variant card names another grader', () => {
  const root = tmp();
  const tasks = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'];
  const both = (grader) => tasks.flatMap((t) => [card(t, 'base', grader(t)), card(t, 'derived', grader(t))]);
  work(path.join(root, 'full'), both(() => 'media-grader'));
  const variants = path.join(root, 'variants');
  work(path.join(variants, 'skill-media-review'), both((t) => (t === 'T6' ? 'tests' : 'media-grader')), 'skill:media-review');
  const r = json(hb(['report', '--full', path.join(root, 'full'), '--variants', variants, '--arm', 'derived', '--json'], fixtureProject()));
  assert.equal(r.items.find((i) => i.id === 'skill:media-review').rows[0].tasks, 5);
});
