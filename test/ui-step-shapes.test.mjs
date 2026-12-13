// DH-1767: a workflow's page (renderPlan) and a run's page (renderFlow) draw each kind of step with one face, both built
// in-process by buildGraph from one definition, as the definition page and a run page build them. No server or browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FLOW_STYLE, renderFlow, renderPlan } from '../src/ui-flow.mjs';
import { buildGraph } from '../src/ui-workflows.mjs';

// A script step that is no gate, in its own lane, then an AI step with its model and effort in the definition.
const definition = {
  nodes: [
    { id: 'prep', kind: 'bash', lane: 'Checks', depends_on: [] },
    { id: 'work', kind: 'agent', lane: 'Build', model: 'opus', effort: 'high', depends_on: ['prep'] },
  ],
};
const plan = () => renderPlan(buildGraph({ definition, events: [], run: null, record: null, now: 0 }));
const event = (order, type, step) => ({ event_order: order, event_type: type, step_name: step, data: {} });
// A run of it: `events` set the step states; its record says the run used another model and effort than the definition.
const run = (events) => renderFlow(buildGraph({
  definition, events, run: { status: 'running' }, now: 1000,
  record: { bindings: { work: { provider: 'claude', requestedModel: 'opus', resolvedModel: 'claude-opus-5-5', effort: 'xhigh' } } },
}), 'run');
const running = () => run([event(1, 'node_started', 'prep')]);

// A step's opening tag, its classes and its lane, on either page (the Flow bar comes first on a run page).
const tagOf = (html, id) => html.match(new RegExp(`<(?:a|div) class="[^"]*" data-node="${id}"[^>]*>`))?.[0] ?? '';
const classesOf = (html, id) => (tagOf(html, id).match(/class="([^"]*)"/)?.[1] ?? '').split(' ').filter(Boolean);
const laneOf = (html, id) => tagOf(html, id).match(/data-lane="([^"]+)"/)?.[1];
// Set aside the state (sign and colour) and each page's own container and placement classes.
const shape = (classes) => classes.filter((c) => !/^sign-/.test(c) && !['hot', 'pf-card', 'flow-bar', 'pos', 'w'].includes(c)).sort();
const elementOf = (html, id) => html.slice(html.indexOf(tagOf(html, id))).split(/<\/(?:a|div)>/)[0];

test('a script step that is no gate has one face', () => {
  const def = plan(), now = running();
  assert.ok(tagOf(def, 'prep') && tagOf(now, 'prep'), 'both pages draw the step');
  assert.ok(!classesOf(def, 'prep').includes('diamond'), 'the workflow page draws no diamond');
  assert.equal(laneOf(def, 'prep'), 'Checks', 'it sits in its own lane on the workflow page');
  assert.equal(laneOf(now, 'prep'), 'Checks', 'and on the run page');
  assert.ok(!def.includes('data-lane="Gates"') && !now.includes('data-lane="Gates"'), 'no Gates lane on either page');
  assert.ok(classesOf(now, 'prep').includes('sign-running'), 'the run page adds the state');
  assert.ok(shape(classesOf(def, 'prep')).length, 'the step has shape classes');
  assert.deepEqual(shape(classesOf(def, 'prep')), shape(classesOf(now, 'prep')), 'the same shape classes once the state is set aside');
  // Settled, the run page folds it into a small mark, still in its own lane and no diamond.
  const settled = run([event(1, 'node_completed', 'prep')]);
  assert.equal(laneOf(settled, 'prep'), 'Checks', 'a settled script step stays in its own lane');
  assert.ok(!classesOf(settled, 'prep').includes('diamond'), 'and is no diamond');
});

test('an AI step shows its model and effort on both pages', () => {
  const recorded = 'claude-opus-5-5, requested opus, assigned xhigh';
  assert.ok(elementOf(plan(), 'work').includes('AI step: opus, effort high'), 'the workflow page names the definition\'s model and effort');
  assert.ok(elementOf(running(), 'work').includes(`<span class="model">${recorded}</span>`), 'the run bar shows the recorded model and effort');
  const phone = running().match(/<ol class="flow-list">[\s\S]*?<\/ol>/)[0];
  assert.ok(phone.slice(phone.lastIndexOf('<', phone.indexOf('data-phone="work"'))).split(/<\/(?:a|div)>/)[0].includes(`<span class="model">${recorded}</span>`), 'and on its phone item');
});

test('the style holds no dashed step and no diamond', () => {
  const rules = [...FLOW_STYLE.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  assert.ok(rules.length > 20, 'the style is read');
  assert.deepEqual(rules.filter((r) => /diamond/.test(r.sel)).map((r) => r.sel), [], 'no diamond rule');
  const step = /\.(pf-card|pf-ai|pf-auto|pf-person|pf-other|kind-[\w-]+|flow-bar|time-bar|fl-step)\b/;
  assert.deepEqual(rules.filter((r) => step.test(r.sel) && /dashed/.test(r.body)).map((r) => r.sel), [], 'no step has a dashed border');
});
