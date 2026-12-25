// DH-2883: the first line of hb ui's Setup view says whether anything needs repair and lists each thing once: what is
// wrong, the step that repairs it and whether a person or an agent takes it. The real view renders over injected readers:
// no server, Git, provider CLI or network. The variable names are synthetic.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { SETUP_VIEW } from '../src/ui-setup.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLAUDE = { provider: 'claude', model: 'opus', effort: 'high' };
const CODEX = { provider: 'codex', model: 'gpt-6.2-sol', effort: 'medium' };
const RELEASE = { version: '1.0.0', agents: ['claude', 'codex'], components: { archon: { kind: 'tool', version: '0.20.2' }, rtk: { kind: 'tool', version: '1.4.0' } },
  archon: { ...CLAUDE, models: { 'hornbook-task': { implement: CLAUDE } } } };
const step = (id, what, actor, doing) => ({ id, what, why: 'a reason', actor, step: doing, check: 'a check' });
const LOGIN = step('claude-login', 'Claude Code is not signed in', 'person', 'claude auth login');
const doctorOf = (extra = {}) => ({ components: [{ id: 'archon', installed: true, authenticated: 'codex true, claude true', active: 'n/a' }], nextSteps: [], drift: [], warnings: [], ...extra });

const text = (html) => html.replace(/<[^>]+>/g, ' ').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replace(/\s+/g, ' ').trim();
// The text a button hands over, as the browser gives it to copy.mjs: nothing but the escaped signs is markup.
const HAND = / <span class="hand-over"><span class="hand-text" hidden>([^<]*)<\/span><button type="button" data-copy=[^<]*<\/button><\/span>/;
const plain = (html) => html.replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
// The first line and the entries of the list under it, as a person reads them, without the button for an agent.
function topOf(body) {
  const top = /<h1>Setup<\/h1>[\s\S]*?<div class="setup-first">([\s\S]*?)<\/div>/.exec(body)?.[1] ?? '';
  return { line: text(/<p class="setup-verdict">([\s\S]*?)<\/p>/.exec(top)?.[1] ?? 'no first line'), entries: [...top.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(([, li]) => text(li.replace(HAND, ''))) };
}
// The settled view of one project; `doctor` is the report, or a promise the test settles itself with `wait: false`.
async function body({ name = 'shop', doctor = doctorOf(), release = RELEASE, profiles = null, journal = '', env = {}, wait = true } = {}) {
  const project = { key: 'shop', name, dir: path.join(TEST_TMP, 'shop'), release: 'rel-1', ledger: 'a'.repeat(40) };
  const setup = { doctor: async () => doctor, release: () => release, profiles: () => profiles, journal: () => journal, manifest: () => ({}), settings: () => ({}), bases: () => [],
    pluginSkills: () => [], origin: () => null, task: async () => ({}), env };
  const render = () => SETUP_VIEW.route({ project, parts: ['p', 'shop', 'setup'], ctx: { now: 0 }, setup });
  const first = await render();
  if (!wait) return first;
  await Promise.all([project.setupDoctor.settled, project.setupScript.settled]);
  return render();
}
const top = async (given) => topOf(await body(given));

test('nothing to repair: the first line says so beside the number of warnings', async () => {
  const seen = await top({ doctor: doctorOf({ warnings: ['a first advice', 'a second advice'] }) });
  assert.deepEqual(seen, { line: 'Nothing needs repair hb doctor gave 2 warnings; the command prints them.', entries: [] });
});

test('two actors: a step a person takes stands beside one an agent takes, each with what is wrong', async () => {
  const seen = await top({ doctor: doctorOf({ warnings: ['one advice'], nextSteps: [
    step('codex-trust', 'the project is not trusted by Codex', 'person', 'accept the Codex trust prompt and approve the hooks with /hooks'),
    step('tool-rtk', 'pinned tool rtk is not installed', 'agent', 'hb tools')] }) });
  assert.equal(seen.line, '2 things need repair hb doctor gave 1 warning; the command prints it.');
  assert.deepEqual(seen.entries, [
    'The project is not trusted by Codex. A person: accept the Codex trust prompt and approve the hooks with /hooks.',
    'Pinned tool rtk is not installed. An agent: run hb tools']);
});

test('DH-2954: a repair for an agent has a button with the whole text, one for a person has none, and a name stays text', async () => {
  const name = 'Tom\'s "shop" <img src=x> & co';
  const html = await body({ name, doctor: doctorOf({ drift: ['a'], nextSteps: [
    step('codex-trust', 'the project is not trusted by Codex', 'person', 'accept the Codex trust prompt'),
    { ...step('tool-rtk', 'pinned tool rtk is not installed', 'agent', 'hb tools'), check: 'hb doctor shows rtk as installed' }] }) });
  const list = /<ul class="setup-problems">([\s\S]*?)<\/ul>/.exec(html)[1], hands = [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(([, li]) => (HAND.test(li) ? plain(HAND.exec(li)[1]) : null));
  assert.equal(hands.length, 3); assert.equal(hands[0], null, 'a person takes this one');
  assert.doesNotMatch(list, /<img/);
  assert.ok(hands[1].startsWith(`In the project ${name}: repair this: Pinned tool rtk is not installed.`), hands[1]);
  for (const part of ['First read hb guide', 'Take this step: hb tools\n', 'Done when: hb doctor shows rtk as installed\n', 'costs money, publishes something or needs a sign-in']) assert.ok(hands[1].includes(part), `${part}: ${hands[1]}`);
  assert.match(hands[2], /harness file is not as the release has it[^]*Done when: hb doctor no longer reports it/, 'a repair without a check of its own has the general one');
  assert.match(html, /<script type="module" src="\/hb-ui\/fun\/copy\.mjs">/);
});

test('one thing once: a signed-out account both doctor and the jobs report is one entry, with the jobs it stops and the command', async () => {
  const signedOut = { components: [{ id: 'archon', installed: true, authenticated: 'codex true, claude false', active: 'n/a' }] };
  const seen = await top({ doctor: doctorOf({ ...signedOut, nextSteps: [LOGIN] }) });
  assert.match(seen.line, /^1 thing needs repair /);
  assert.deepEqual(seen.entries, ['Building, Reviewing, Fixing, Grooming and Settling findings cannot run: the claude account is signed out. A person: run claude auth login']);
  const missing = await top({ doctor: doctorOf({ ...signedOut, nextSteps: [step('claude-cli', 'Claude Code CLI is not installed', 'person', 'npm install -g claude-example')] }) });
  assert.deepEqual(missing.entries, ['Building, Reviewing, Fixing, Grooming and Settling findings cannot run: Claude Code CLI is not installed. A person: run npm install -g claude-example']);
});

test('a hook that waits for trust in a project Codex does not trust is one entry; in a trusted project it stands alone', async () => {
  const rtk = { codexHook: 'project hook (needs /hooks trust)', hookVersion: '1.4.0', pin: '1.4.0' };
  const both = await top({ doctor: doctorOf({ rtk, nextSteps: [step('codex-trust', 'the project is not trusted by Codex', 'person', 'accept the Codex trust prompt and approve the hooks with /hooks')] }) });
  assert.equal(both.entries.length, 1, both.entries.join('\n'));
  const alone = await top({ doctor: doctorOf({ rtk }) });
  assert.deepEqual(alone.entries, ["The project's Codex hook for RTK waits for a person's trust. A person: approve it with /hooks in Codex."]);
});

// Each warning is worded as src/doctor.mjs and src/doctor-tracked-releases.mjs word it.
test('faults doctor gives only as a warning are listed, and an unknown warning only counts', async () => {
  const lacks = 'the committed tree (HEAD) lacks 2 file(s) the active release needs, so a run cut from it fails: a, b; save them: git add -f -- a b';
  const only = await top({ doctor: doctorOf({ warnings: [lacks, 'Git holds active.json but not the active release folder x'] }) });
  assert.match(only.line, /^1 thing needs repair hb doctor gave 2 warnings/, 'release files outside Git are one thing, however doctor finds it');
  assert.deepEqual(only.entries, ['Files of the active release are not in Git, so a run that starts from it fails. An agent: run hb doctor, which gives the git add command for them, and commit them.']);
  for (const [warning, actor, words] of [
    ['active release rel-1 is missing; rebuild required', 'An agent', /active release is missing/],
    ['active release rebuild failed: no network', 'An agent', /active release is missing/],
    ['project instruction file not committed: AGENTS.md exist only in this checkout', 'An agent', /instruction file is not committed/],
    ['set checks in hornbook.json', 'An agent', /no checks/],
    ['git:acme/core changed since rel-1 was built', 'An agent', /hb build --bump patch, then hb apply/],
    ['this project keeps its own hb (node_modules)', 'An agent', /npx hb doctor/],
    ['Git 2.20.1 is too old for hb: it needs 2.38', 'A person', /too old for hb/],
  ]) {
    const { entries } = await top({ doctor: doctorOf({ warnings: [warning] }) });
    assert.equal(entries.length, 1, `${warning}: ${entries}`);
    assert.match(entries[0], words);
    assert.ok(entries[0].includes(`${actor}: `), `${warning} is a step for ${actor}: ${entries[0]}`);
  }
  assert.deepEqual((await top({ doctor: doctorOf({ warnings: ['active release rebuilt successfully'] }) })).entries, [], 'a rebuild that worked is no fault');
});

test('changed files, a newer release to merge, an old hb and a hook on another version are each one step for an agent; a newer hb is no fault', async () => {
  const drift = await top({ doctor: doctorOf({ drift: ['modified: a', 'missing: b', 'missing: c'] }) });
  assert.deepEqual(drift.entries, ['3 installed harness files are not as the release has them. An agent: run hb doctor, which names the command for each file.']);
  const versions = async (v) => (await top({ doctor: doctorOf({ versions: { hb: '1', ...v } }) })).entries;
  assert.deepEqual(await versions({ order: 'newer', merge: 'git merge origin/main' }), ['This checkout is behind a newer release on another branch. An agent: git merge origin/main, then hb changes and hb start --as <host>:<name>.']);
  assert.match((await versions({ order: 'older' })).join(), /^This hb is older than the one that built the release\. An agent: update hb itself/);
  assert.deepEqual(await versions({ order: 'newer' }), []);
  const hook = await top({ doctor: doctorOf({ rtk: { codexHook: 'project hook (trusted)', hookVersion: '1.3.0', pin: '1.4.0' } }) });
  assert.deepEqual(hook.entries, ['The project\'s Codex hook runs rtk 1.3.0, not the pinned 1.4.0. An agent: run hb sync']);
});

const folder = (id, state = 'ready') => ({ id, routes: [{ provider: 'claude', mode: 'config-dir', reference: `/x/.claude-${id}`, state }] });
const roster = (...profiles) => ({ status: 'ok', selectable: true, default: profiles[0].id, allowed: profiles.map((p) => p.id), profiles });

test('only what the work needs now counts: a step for a sign-in, a program, a key or an account folder nothing uses is left out', async () => {
  const nextSteps = [step('codex-login', 'Codex is not signed in', 'person', 'codex login'), step('codex-cli', 'Codex CLI is not installed', 'person', 'npm install -g codex-example'),
    step('mistral-key', 'HB_T2883_UNUSED_KEY is not set', 'person', 'set HB_T2883_UNUSED_KEY'),
    step('claude-trust-spare', 'Claude Code has not been trusted in this folder under /x/.claude-spare (profile spare)', 'person', 'start claude there')];
  const profiles = roster(folder('main'), folder('spare', 'unavailable'));
  const unused = await top({ doctor: doctorOf({ nextSteps, profiles }) });
  assert.deepEqual(unused, { line: 'Nothing needs repair hb doctor gave no warning.', entries: [] });
  const used = await top({ doctor: doctorOf({ profiles, nextSteps: [step('claude-trust-main', 'Claude Code has not been trusted in this folder under /x/.claude-main (profile main)', 'person', 'start claude there'), nextSteps[1]] }),
    release: { ...RELEASE, archon: { ...RELEASE.archon, models: { 'hornbook-retro': { report: CODEX } } } } });
  assert.deepEqual(used.entries.map((e) => e.split('. ')[0]), ['Claude Code has not been trusted in this folder under /x/.claude-main (profile main)', 'Codex CLI is not installed'], 'a step outside the five jobs needs Codex');
});

test('not known yet: while doctor is read the first line says so, and a profile in use the release does not hold is still listed', async () => {
  const never = new Promise(() => {});
  const plain = await top({ doctor: never, wait: false });
  assert.deepEqual(plain, { line: 'Not known yet whether anything needs repair: hb doctor is still being read.', entries: [] });
  const gone = await top({ doctor: never, wait: false, profiles: { profiles: [{ id: 'main' }] }, journal: `${JSON.stringify({ run: 'r', profile: { id: 'old-one' } })}\n`, env: {} });
  assert.equal(gone.line, '1 thing needs repair so far; there may be more: hb doctor is still being read.');
  assert.deepEqual(gone.entries, ["Runs use the profile old-one, which the active release does not hold, so the jobs show the release's own mapping. An agent: start runs with a profile the release holds."]);
});

test('not read: a failed doctor, a report without steps and a release record that cannot be read never read as all well', async () => {
  const failed = () => Promise.reject(new Error('no home'));
  assert.equal((await top({ doctor: failed() })).line, 'Not known whether anything needs repair: hb doctor could not be read.');
  const keyed = { ...RELEASE, archon: { ...RELEASE.archon, models: { 'hornbook-retro': { report: { provider: 'pi', model: 'x/y', key: 'HB_T2883_KEY' } } } } };
  const known = await top({ doctor: failed(), release: keyed });
  assert.equal(known.line, '1 thing needs repair so far; there may be more: hb doctor could not be read.');
  assert.deepEqual(known.entries, ['The step hornbook-retro.report cannot run: the key HB_T2883_KEY is not set. A person: set HB_T2883_KEY where hb runs.']);
  const { nextSteps, ...older } = doctorOf();
  assert.match((await top({ doctor: older })).line, /^Not known whether anything needs repair: hb doctor gave no list of steps\./);
  assert.match((await top({ release: Promise.reject(new Error('broken record')) })).line, /^Not known whether anything needs repair: the release record of rel-1 could not be read\./);
});
