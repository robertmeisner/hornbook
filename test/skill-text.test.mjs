import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, inlineSkillRules, skillBody } from '../src/build.mjs';
import { SETS_DIR, modelSets, parseNodes } from '../src/models.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

// Builds the real hornbook-task, hornbook-groom, hornbook-adjudicate and hornbook-selftest workflows once per shipped model set, from
// the pinned copies the repository tracks (the generated .claude/skills folders and the delivery component), so no network is
// needed. The checks read the skill bodies from the release that was built, the text the agents get.
const REPO = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(REPO, 'components', c);
const SKILLS = ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'];
const PINNED = {
  'hb-engineering': 'components/delivery/skills/hb-engineering/SKILL.md',
  ponytail: '.claude/skills/hb-ponytail/skills/ponytail/SKILL.md',
  'hb-testing': 'components/delivery/skills/hb-testing/SKILL.md',
  'hb-project-shape': 'components/delivery/skills/hb-project-shape/SKILL.md',
};
const pinnedText = (name) => fs.readFileSync(path.join(REPO, PINNED[name]), 'utf8');

// A project whose workflows are the given folder, or a function making one inside the project. The skills ship from local
// folders holding the pinned copies; the ponytail plugin holds its pinned SKILL.md, so every build reads the same text.
function project(workflows, models = 'default: codex/gpt-6.1-terra\n') {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'skill-text-'));
  const flows = typeof workflows === 'function' ? workflows(dir) : workflows;
  const src = path.join(dir, 'skill-src');
  const ponytail = path.join(dir, 'skill-plugin');
  writeJson(path.join(ponytail, '.claude-plugin/plugin.json'), { name: 'ponytail', version: '0.0.1' });
  writeFile(path.join(ponytail, 'skills/ponytail/SKILL.md'), pinnedText('ponytail'));
  for (const n of SKILLS.filter((x) => x !== 'hb-testing' && x !== 'ponytail')) writeFile(path.join(src, `${n}/SKILL.md`), pinnedText(n));
  const local = (p) => ({ type: 'local', path: p });
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex', 'pi'],
    archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: SKILLS },
    components: {
      core: { kind: 'plugin', source: local(components('core')) },
      policy: { kind: 'policy', source: local(components('policy')) },
      backlog: { kind: 'backlog', source: local(components('backlog')) },
      delivery: { kind: 'plugin', source: local(components('delivery')), codexSkills: ['hb-testing', 'hb-engineering', 'hb-project-shape'] },
      ponytail: { kind: 'plugin', source: local(ponytail), codexSkills: ['ponytail'] },
      workflows: { kind: 'workflows', source: local(flows), include: ['.shared', 'hornbook-adjudicate', 'hornbook-groom', 'hornbook-recheck', 'hornbook-selftest', 'hornbook-task'] },
    },
  });
  writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}

const SETS = modelSets();
const builds = {};
for (const set of SETS) {
  const models = fs.readFileSync(path.join(SETS_DIR, `${set}.yaml`), 'utf8');
  builds[set] = await buildRelease(project(components('workflows'), models), { outDir: fs.mkdtempSync(path.join(TEST_TMP, `skill-out-${set}-`)) });
}
const built = builds[SETS[0]];
// The bodies the agents get are the ones in the release being built; the pinned copies are checked against them below.
const bodies = Object.fromEntries(SKILLS.map((n) => [n, skillBody(fs.readFileSync(path.join(built.dir, 'skills', n, 'SKILL.md'), 'utf8'))]));
const WORKFLOWS = ['hornbook-adjudicate', 'hornbook-groom', 'hornbook-selftest', 'hornbook-task'];
const yamlOf = (dir, w) => fs.readFileSync(path.join(dir, `archon/hornbook/${w}/${w}.yaml`), 'utf8');
const workflows = Object.fromEntries(WORKFLOWS.map((w) => [w, yamlOf(built.dir, w)]));

// Each node's own text: from its id line to the next node's.
function nodesOf(yaml) {
  const { lines, nodes } = parseNodes(yaml);
  return Object.fromEntries(nodes.map((n, i) => [n.id, lines.slice(n.line, nodes[i + 1]?.line ?? lines.length).join('\n')]));
}
const normal = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
// The body's lines sit next to each other in the text, in order, so none was cut or reordered.
const contains = (text, body) => {
  const hay = normal(text);
  const needle = normal(body);
  return hay.some((_, i) => needle.every((l, j) => hay[i + j] === l));
};
const skillsLine = (text) => text.match(/^\s+skills: \[(.*)\]\s*$/m)?.[1].split(',').map((s) => s.trim()).filter(Boolean) ?? null;
const providerOf = (text) => text.match(/^\s+provider: (\w+)\s*$/m)?.[1] ?? null;
const mentions = (text) => new Set([...text.matchAll(/the ([\w-]+) skill|\$([\w-]+)/g)].map((m) => m[1] ?? m[2]).filter((n) => SKILLS.includes(n)));
const label = (name) => `The \`${name}\` skill follows, complete: do not load it again.`;
// The first line of at least 60 characters that appears in no other skill's body.
const uniqueSentence = (name) => normal(bodies[name]).find((l) => l.length >= 60 && SKILLS.every((o) => o === name || !bodies[o].includes(l)));

test('the release being built carries the pinned text of every skill, so the checks below read what the agents get', () => {
  for (const name of SKILLS) assert.equal(bodies[name], skillBody(pinnedText(name)), `${name} in the release is its pinned copy`);
});

test('AC 1: the implement and fix prompts carry the hb-testing rules, and review carries hb-testing and hb-engineering', () => {
  const nodes = nodesOf(workflows['hornbook-task']);
  for (const name of ['ponytail', 'hb-engineering', 'hb-testing']) {
    assert.ok(nodes.implement.includes(uniqueSentence(name)), `implement holds the ${name} sentence`);
    assert.ok(contains(nodes.implement, bodies[name]), `implement holds the whole ${name} body`);
  }
  for (const r of ['fix-r1', 'fix-r2', 'fix-r3']) {
    assert.ok(contains(nodes[r], bodies['hb-testing']), `${r} holds the whole hb-testing body`);
    assert.ok(nodes[r].includes(uniqueSentence('hb-testing')), `${r} holds the hb-testing sentence`);
  }
  for (const r of ['review-r1', 'review-r2', 'review-r3']) {
    for (const name of ['hb-testing', 'hb-engineering']) assert.ok(contains(nodes[r], bodies[name]), `${r} holds the whole ${name} body`);
    assert.ok(nodes[r].includes(uniqueSentence('hb-engineering')), `${r} holds the hb-engineering sentence`);
  }
  // Each sentence is found in its own skill's body only.
  for (const name of SKILLS) assert.ok(uniqueSentence(name), `${name} has a sentence no other skill has`);
});

// DH-779: review and fix get the lean-code rules the implement node holds; leanness in review is advice only.
test('DH-779: review carries the ponytail rules and the advice-only sentence, fix carries ponytail and hb-engineering, and no node names the plan-audit file, in every model set', () => {
  for (const [set, build] of Object.entries(builds)) {
    const nodes = nodesOf(yamlOf(build.dir, 'hornbook-task'));
    for (const r of ['review-r1', 'review-r2', 'review-r3']) {
      assert.ok(contains(nodes[r], bodies.ponytail), `${set} ${r} holds the whole ponytail body`);
      assert.ok(nodes[r].includes('Put leanness findings in advice only, never in blockers.'), `${set} ${r} holds the advice-only sentence`);
    }
    for (const r of ['fix-r1', 'fix-r2', 'fix-r3']) {
      for (const name of ['ponytail', 'hb-engineering']) assert.ok(contains(nodes[r], bodies[name]), `${set} ${r} holds the whole ${name} body`);
    }
    for (const [id, text] of Object.entries(nodes)) assert.ok(!text.includes('implementation_readiness'), `${set} ${id} names implementation_readiness`);
  }
});

// DH-984: round 3 of a review may block only on a defect of the latest fix commits or on irreversible data or security loss;
// the builder gives every round the same text, so each round names its own number and holds the same round-3 paragraph.
test('DH-984: every built review round names its round and holds the round-3 paragraph; the first-review and re-review sentences stay word for word', () => {
  const nodes = nodesOf(workflows['hornbook-task']);
  const flat = (r) => nodes[r].replace(/\s+/g, ' ');
  const paragraphOf = (text) => text.match(/Round-3 rule.*?judged exactly as before\./)?.[0] ?? '';
  const reReview = "If $ARTIFACTS_DIR/reviews/ holds an earlier round's review, this is a re-review: read the latest review file (its `head` and `findings`) and `git diff <its head> HEAD`, recheck each of its findings (and any reasons in $ARTIFACTS_DIR/declined/ for findings the fix declined) and review only the new commits for blocker defects they introduce. Do not raise new findings on code the earlier round already reviewed. Return unresolved earlier blockers in blockers; when they are resolved or validly declined and no new blockers exist, return an empty blockers array.";
  const firstPass = 'A first review lists every blocker in one pass: go through each acceptance criterion and each changed file before you answer, and hold nothing back for a later round. Every blocker found later costs a whole fix and review round.';
  const wholeChange = 'On a first review, or when this session does not already hold the change, review the whole change:';
  for (const [i, r] of ['review-r1', 'review-r2', 'review-r3'].entries()) {
    const text = flat(r);
    // AC 1: its own number out of 3, and the paragraph that applies only from round 3.
    assert.ok(text.includes(`This is review round ${i + 1} of 3.`), `${r} names round ${i + 1} of 3`);
    for (const other of [1, 2, 3].filter((n) => n !== i + 1)) assert.ok(!text.includes(`This is review round ${other} of 3.`), `${r} does not name round ${other}`);
    const rule = paragraphOf(text);
    assert.match(rule, /^Round-3 rule, which applies only from round 3: when the round number above is 3 or more, and never in rounds 1 and 2,/, `${r} holds the paragraph`);
    // AC 2: a new blocker is a defect of the fix commits after the latest review's head (also on a line they affect), or irreversible data or security loss reachable from an input.
    assert.match(rule, /a new blocker \(one that `\$ARTIFACTS_DIR\/findings-ledger\.json` does not hold\) is limited to two kinds/);
    assert.match(rule, /\(a\) A defect that this run's fix commits introduced and no earlier round has reviewed: the commits after the `head` recorded in the latest file of \$ARTIFACTS_DIR\/reviews\/, the base the re-review sentence above uses, including a defect on a line those commits did not edit but affect/);
    assert.match(rule, /\(b\) Irreversible data loss or security loss that an input can reach, in any code of the change, even code an earlier round reviewed; for \(b\) only, this overrides the sentence "Do not raise new findings on code the earlier round already reviewed"\./);
    // AC 3: everything else is advice, `task` suggestions stay within the channel's three, earlier blockers stay blockers.
    assert.match(rule, /Every other new finding, however real, goes in advice, the nonblocking list that has no severity and is the complete record, and never in blockers: it stays visible and nothing is dropped\./);
    assert.match(rule, /suggestions of kind `task` in the suggestions file the suggestion channel line names, within its limit of three\./);
    assert.match(rule, /Blockers still open from earlier rounds are returned as blockers, judged exactly as before\.$/);
    // AC 4: the first-review and re-review sentences are still there, word for word, and the paragraph repeats neither phrase.
    for (const sentence of [reReview, firstPass, wholeChange]) assert.ok(text.includes(sentence), `${r} still holds "${sentence.slice(0, 40)}..."`);
    assert.ok(!/this is a re-review|On a first review/.test(rule), `${r}: the paragraph repeats neither phrase`);
  }
  // The review schema is unchanged: advice carries id and text only, no severity.
  assert.match(workflows['hornbook-task'], /required: \[policy, blockers, advice, coverage, criteria\]/);
});

// DH-2825: a step sees which skills it holds already, so it does not try to load them.
test('DH-2825: the label with the skill name stands directly before each inlined skill of the build, review and draft steps', () => {
  const rounds = (id) => [1, 2, 3].map((r) => `${id}-r${r}`);
  for (const [set, build] of Object.entries(builds)) {
    for (const [workflow, ids, names] of [
      ['hornbook-task', ['implement', 'implement-continue', ...rounds('fix'), ...rounds('review')], SKILLS],
      ['hornbook-groom', rounds('draft'), ['hb-engineering', 'hb-project-shape', 'hb-testing']],
    ]) {
      const nodes = nodesOf(yamlOf(build.dir, workflow));
      for (const id of ids) {
        const text = nodes[id].split('\n').map((l) => l.trim()).join('\n');
        for (const name of names) {
          const body = bodies[name].split('\n').map((l) => l.trim()).join('\n');
          assert.equal(text.split(`\n${label(name)}\n${body}\n`).length, 2, `${set} ${id} holds the labelled ${name} skill once`);
        }
      }
    }
  }
});

test('AC 2: no built node on Claude names a rule skill as a skill that its skills line does not allow', () => {
  const refused = [];
  for (const [set, build] of Object.entries(builds)) {
    for (const w of WORKFLOWS) {
      for (const [id, text] of Object.entries(nodesOf(yamlOf(build.dir, w)))) {
        if (providerOf(text) !== 'claude') continue;
        // Holding the rules is not enough: a step told to use a skill it does not allow pays for a refused call.
        const declared = skillsLine(text) ?? [];
        for (const name of mentions(text)) if (!declared.includes(name)) refused.push(`${set} ${w} ${id}: ${name}`);
      }
    }
  }
  assert.deepEqual(refused, []);
  // The search finds a skill named in either form, so the empty list above is not a search that finds nothing.
  assert.deepEqual([...mentions('Use the ponytail skill and $hb-testing, then the hb-engineering rules below.')], ['ponytail', 'hb-testing']);
});

const allowedNames = [...JSON.parse(fs.readFileSync(path.join(REPO, 'profiles/default/hornbook.json'), 'utf8')).archon.workflowSkills, 'hb-guide'];
function missingSkills(workflow, id, text) {
  const allowed = skillsLine(text);
  if (!allowed) return [];
  // A step that holds the skill's whole body needs no skill call for it (DH-2365: the groom draft names the hb-testing rules it inlines).
  return allowedNames.filter((name) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text) && !allowed.includes(name) && !(bodies[name] && contains(text, bodies[name])))
    .map((name) => `${workflow} ${id} names ${name} without allowing it`);
}

test('skill lists allow every named workflow skill and the guide', () => {
  const missing = [];
  for (const [set, build] of Object.entries(builds)) {
    for (const workflow of WORKFLOWS) {
      for (const [id, text] of Object.entries(nodesOf(yamlOf(build.dir, workflow)))) {
        missing.push(...missingSkills(`${set} ${workflow}`, id, text));
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('skill list naming detects whole names in prompt forms', () => {
  for (const form of ['the hb-engineering skill', 'the `hb-engineering` skill', '$hb-engineering', 'use hb-engineering']) {
    assert.deepEqual(missingSkills('workflow', 'step', `  skills: [ponytail]\n  ${form}`), ['workflow step names hb-engineering without allowing it']);
    assert.deepEqual(missingSkills('workflow', 'step', `  skills: [hb-engineering]\n  ${form}`), []);
  }
  assert.deepEqual(missingSkills('workflow', 'step', '  skills: [ponytail]\n  use hb-engineeringer'), []);
  assert.deepEqual(missingSkills('workflow', 'step', `  skills: [ponytail]\n  the hb-engineering rules\n${bodies['hb-engineering']}`), [], 'a step holding the whole body');
});

// Archon loads a Claude step's skills only from the project's and the user's skill folders, never from inside a plugin, and
// `archon validate` refuses a node that names another one (DH-880). The release says which skills it installs for Claude.
test('a skills line on a Claude node names only skills the release installs for Claude as folders of their own', () => {
  const notInstalled = (text, installed) => (skillsLine(text) ?? []).filter((name) => !installed[name]?.surfaces?.includes('claude'));
  for (const [set, build] of Object.entries(builds)) {
    const installed = JSON.parse(fs.readFileSync(path.join(build.dir, 'release.json'), 'utf8')).skills;
    for (const w of WORKFLOWS) {
      for (const [id, text] of Object.entries(nodesOf(yamlOf(build.dir, w)))) {
        if (providerOf(text) !== 'claude') continue;
        assert.deepEqual(notInstalled(text, installed), [], `${set} ${w} ${id} names a skill the release does not install as a Claude skill folder`);
      }
    }
    // No shipped step has a skills line (DH-2825), so a made-up step proves the search.
    assert.deepEqual(notInstalled('  skills: [hb-guide, hb-engineering]\n', installed), ['hb-engineering'], `${set}: the guide is a folder of its own, a skill inside a plugin is not`);
  }
  // The draft still gets the engineering rules: they are in its prompt.
  const draft = nodesOf(yamlOf(builds['claude-only'].dir, 'hornbook-groom'))['draft-r1'];
  assert.ok(contains(draft, bodies['hb-engineering']), 'the draft prompt holds the hb-engineering rules');
});

test('AC 3: no draft or review step and no node mapped to Codex has a skills line', () => {
  const claude = builds['claude-only'];
  for (const [workflow, ids] of Object.entries({ 'hornbook-groom': ['draft-r1', 'draft-r2', 'draft-r3'] })) {
    const nodes = nodesOf(yamlOf(claude.dir, workflow));
    for (const id of ids) assert.equal(skillsLine(nodes[id]), null, `${workflow} ${id}`);
    for (const [id, text] of Object.entries(nodes)) if (id.startsWith('review-')) assert.equal(skillsLine(text), null, `${workflow} ${id}`);
  }
  for (const [set, build] of Object.entries(builds)) {
    for (const w of WORKFLOWS) {
      for (const [id, text] of Object.entries(nodesOf(yamlOf(build.dir, w)))) {
        if (providerOf(text) !== 'codex') continue;
        assert.equal(skillsLine(text), null, `${set} ${w} ${id} is codex and has no skills line`);
      }
    }
  }
});

// Unit cases of the token on a temporary text; each error names the file, the node and the skill.
const releaseDir = fs.mkdtempSync(path.join(TEST_TMP, 'skill-release-'));
const writeSkill = (name, text) => writeFile(path.join(releaseDir, 'skills', name, 'SKILL.md'), text);
writeSkill('good', '---\nname: good\n---\n\nGood line one.\n\n  Indented line.\n');
writeSkill('dollar', 'Price is $5.\n');
writeSkill('template', 'Use {{x}} here.\n');
const wf = (token) => `nodes:\n  - id: implement\n    loop:\n      prompt: |\n        Start.\n${token}\n        End.\n`;
const inline = (text, allowed = ['good', 'dollar', 'template', 'missing']) => inlineSkillRules(text, 'wf.yaml', { allowed, releaseDir });

test('AC 4: the token inlines the label and the body without front matter, indented to its line, and fails naming node and skill', () => {
  assert.equal(inline(wf('        {{skill-rules:good}}')), `nodes:\n  - id: implement\n    loop:\n      prompt: |\n        Start.\n        ${label('good')}\n        Good line one.\n\n          Indented line.\n        End.\n`);
  assert.throws(() => inline(wf('        {{skill-rules:nope}}')), /wf\.yaml: implement: skill nope is not in archon\.workflowSkills/);
  assert.throws(() => inline(wf('        {{skill-rules:dollar}}')), /wf\.yaml: implement: skill dollar text contains a dollar sign/);
  assert.throws(() => inline(wf('        {{skill-rules:template}}')), /wf\.yaml: implement: skill template text contains a template token/);
  assert.throws(() => inline(wf('        {{skill-rules:missing}}')), /wf\.yaml: implement: skill missing has no SKILL\.md in the release/);
  assert.throws(() => inline(wf('        text {{skill-rules:good}}')), /wf\.yaml: implement: \{\{skill-rules:\.\.\.\}\} must stand alone on its line/);
});

test('AC 4: a build with a token outside archon.workflowSkills in implement is rejected, naming implement', async () => {
  await assert.rejects(buildRelease(project((dir) => {
    const bad = path.join(dir, 'workflows');
    fs.cpSync(components('workflows'), bad, { recursive: true });
    const file = path.join(bad, 'hornbook-task/hornbook-task.yaml');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.replace('{{skill-rules:ponytail}}', '{{skill-rules:not-listed}}'));
    return bad;
  }), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'skill-out-')) }), /hornbook-task\.yaml: implement: skill not-listed is not in archon\.workflowSkills/);
});

test('AC 12: the hb-archon skill lists the rules token', () => {
  assert.match(fs.readFileSync(path.join(components('authoring'), 'hb-archon/SKILL.md'), 'utf8'), /\{\{skill-rules:name\}\}/);
});
