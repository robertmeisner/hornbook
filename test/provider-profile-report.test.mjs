// DH-1174: hb brief and hb doctor show which approved provider profiles are ready and when a route that hit its limit is
// expected back. The release and its DH-1169 roster are verified before any probe; every probe is a bounded local
// diagnostic on a stand-in program, and every credential is synthetic. No real account, sign-in or AI run is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { describe, mock } from 'node:test';
import { fixtureEnv } from './fixture-program.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { claudeTrustStep, doctor, doctorProbe, printDoctor } from '../src/doctor.mjs';
import { profileStatus } from '../src/profile-status.mjs';
import { resolveAccounts, variantFile } from '../src/provider-profiles.mjs';
import { statePath } from '../src/names.mjs';
import { hashFile, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';

const ROOT = fs.mkdtempSync(path.join(TEST_TMP, 'profile-report-'));
const HOME = path.join(ROOT, 'home (test) [1]+');
const BIN = path.join(ROOT, 'bin');
const LOG = path.join(ROOT, 'calls.log');
const SECRET = 'synthetic-secret-value-0001';
const NOW = '2026-12-01T12:00:00.000Z';
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(BIN, { recursive: true });

// The stand-ins log their arguments, whether an Anthropic key reached them, then answer from a marker file in their folder:
// `login` signs it in, `hang` never answers, `garbage` prints nothing readable. For `claude plugin list`, `trusted` lists
// hb-core, `hang-list` never answers, `garbage-list` is not JSON, `failed-list` exits 1; any other folder shows it suppressed.
const programs = {};
const stand = (name, dirVar, body) => {
  const script = path.join(BIN, `${name}.mjs`);
  programs[name] = script;
  fs.writeFileSync(script, `import fs from 'node:fs';
import path from 'node:path';
const dir = process.env[${JSON.stringify(dirVar)}] ?? '';
const mark = (f) => fs.existsSync(path.join(dir, f));
const call = ['${name}', process.argv.slice(2), dir, 'OPENAI_API_KEY' in process.env];
if ('${name}' === 'claude') call.push('ANTHROPIC_API_KEY' in process.env);
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify(call) + '\\n');
${body}`);
};
stand('claude', 'CLAUDE_CONFIG_DIR', `if (process.argv[2] === 'plugin') {
  if (mark('hang-list')) setTimeout(() => {}, 20000);
  else if (mark('garbage-list')) console.log('oops');
  else console.log(JSON.stringify([{ id: mark('trusted') ? 'hb-core@skills-dir' : '(suppressed)@skills-dir', enabled: mark('trusted') }]));
  if (mark('failed-list')) process.exitCode = 1;
} else if (mark('hang')) setTimeout(() => {}, 20000);
else if (mark('garbage')) console.log('oops');
else console.log(JSON.stringify({ loggedIn: mark('login') }));
`);
stand('codex', 'CODEX_HOME', `if (mark('hang')) setTimeout(() => {}, 20000);
else if (mark('login')) console.log('Logged in using ChatGPT');
else { console.error('Not logged in'); process.exitCode = 1; }
`);
stand('pi', '', `console.log('pi 1.0.0');`);
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []);
const reset = () => fs.rmSync(LOG, { force: true });

const folder = (name, ...marks) => {
  const dir = path.join(HOME, name);
  fs.mkdirSync(dir, { recursive: true });
  if (marks.includes('login')) {
    if (name === 'codex-home') writeJson(path.join(dir, 'auth.json'), { tokens: { account_id: 'sample' } });
    else writeJson(path.join(dir, '.claude.json'), { oauthAccount: { accountUuid: 'sample' } });
  }
  for (const m of marks) fs.writeFileSync(path.join(dir, m), '');
  return dir;
};
const SUB = folder('claude-sub', 'login');
const OUT = folder('claude-out');
const SLOW = folder('claude-slow', 'hang');
const ODD = folder('claude-odd', 'garbage');
const CODEX = folder('codex-home', 'login');
const MISSING = path.join(ROOT, 'no-such-folder');

const pick = (provider, model, key) => ({ provider, model, effort: 'high', ...(key && { key }) });
const variant = (m) => `name: demo\nnodes:\n  - id: plan\n    provider: ${m.provider}\n    model: ${m.model}\n    prompt: plan\n`;
const CLAUDE = pick('claude', 'opus');
// id, the one mapped step, and the account references the compiled roster records for it.
const PROFILES = [
  ['sub', CLAUDE, { claude: { claudeConfigDir: '~/claude-sub' } }],
  ['out', CLAUDE, { claude: { claudeConfigDir: OUT } }],
  ['gone', CLAUDE, { claude: { claudeConfigDir: MISSING } }],
  ['slow', CLAUDE, { claude: { claudeConfigDir: SLOW } }],
  ['odd', CLAUDE, { claude: { claudeConfigDir: ODD } }],
  ['work', pick('claude', 'sonnet', 'ANTHROPIC_API_KEY'), { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: 'WORK_CLAUDE_KEY' } } } }],
  ['unkeyed', pick('claude', 'sonnet', 'ANTHROPIC_API_KEY'), { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: 'UNSET_CLAUDE_KEY' } } } }],
  ['cx', pick('codex', 'gpt-test'), { codex: { codexHome: '~/codex-home' } }],
  ['pi', pick('pi', 'openai/gpt-test', 'OPENAI_API_KEY'), { pi: { apiKeyEnv: { openai: { child: 'OPENAI_API_KEY', source: 'WORK_OPENAI_KEY' } } } }],
  ['local', pick('pi', 'ollama/llama'), {}],
  ['ds', pick('claude', 'deepseek-flash', 'DEEPSEEK_API_KEY'), {}],
];
const IDS = PROFILES.map(([id]) => id);
const FAST = { skip: ['slow'] }; // a hanging probe costs its whole timeout, so the output tests leave that profile out
const FAST_IDS = IDS.filter((id) => id !== 'slow');
const FAST_LIST = FAST_IDS.map((id, i) => (i === 0 ? `${id} (default)` : id)).join(', ');

let count = 0;
// A project with one active release: the roster, its rendered variants, and a content hash that covers them.
// `profiled: false` builds the same release without a roster.
function project({ profiled = true, skip = [], profiles = PROFILES, plugins = [] } = {}) {
  const dir = path.join(ROOT, `p${++count}`);
  const rel = statePath(dir, 'releases/r1');
  const base = { id: 'r1', gates: { demo: ['final-gate'] }, jev: false, improvement: null, components: {}, plugins, skills: {}, tools: {}, agents: ['claude'],
    archon: { provider: 'claude', providers: ['claude'], models: { demo: { plan: CLAUDE } } } };
  let roster;
  if (profiled) {
    roster = { runtime: 'profile-selection', failover: false, profiles: profiles.filter(([id]) => !skip.includes(id)).map(([id, model, accounts]) => {
      writeFile(variantFile(rel, id, 'demo'), variant(model));
      return { id, modelClass: id, accounts, providers: [model.provider], efforts: { demo: { plan: 'high' } }, models: { demo: { plan: model } },
        gates: { demo: ['final-gate'] }, sessions: { demo: {} }, stepCaps: {}, variants: { demo: hashFile(variantFile(rel, id, 'demo')) } };
    }) };
    writeJson(path.join(rel, 'provider-profiles.json'), roster);
  } else writeFile(path.join(rel, 'marker.txt'), 'x');
  writeJson(path.join(rel, 'release.json'), { ...base, ...(roster && { providerProfiles: roster }), content: treeHash(rel, walk(rel).filter((f) => f !== 'release.json')) });
  writeJson(statePath(dir, 'active.json'), { release: 'r1' });
  return dir;
}

const missing = Object.fromEntries(Object.keys(programs).map(name => [name, path.join(MISSING, name)]));
const env = (extra = {}, tools = programs) => fixtureEnv(BIN, tools, {
  HOME, USERPROFILE: HOME, HB_HOME: HOME, HB_JEV_LAUNCHER: '',
  CODEX_HOME: path.join(HOME, '.codex'), CLAUDE_CONFIG_DIR: path.join(HOME, '.claude'),
  ANTHROPIC_API_KEY: SECRET, DEEPSEEK_API_KEY: '', WORK_CLAUDE_KEY: SECRET, WORK_OPENAI_KEY: SECRET, UNSET_CLAUDE_KEY: '', ...extra,
});
// Without the hanging profile no probe costs its timeout, so a generous one keeps a busy machine from turning ready into unknown (DH-1491).
// Only the hang test and the missing-binary test give a short timeout.
const FAST_STATUS = (dir, extra) => profileStatus(dir, { env: env(extra), timeoutMs: 10000 });
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
const briefOf = (dir, extra) => brief(dir, { fetch: false, now: NOW, archon, env: env(extra) });
const probeFor = (dir, e, options) => ({ ...doctorProbe(dir, e, { home: HOME, versionOf: () => '1.1.0', ...options }), toolInstalled: () => true, jevLauncher: () => '/j', codexTrusted: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: true }), plugins: () => [] });
const doctorOf = (dir, extra) => doctor(dir, { probe: probeFor(dir, env(extra)), env: env(extra), home: HOME, external: { spend: () => { throw new Error('no spend in this fixture'); }, projects: () => [] } });
const printed = (report) => {
  const lines = [];
  const log = mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
  try { printDoctor(report); } finally { log.mock.restore(); }
  return lines;
};
const routeOf = (status, id) => status.profiles.find((p) => p.id === id).routes;
const stateOf = (status, id) => routeOf(status, id).map((r) => r.state);

// A quota occurrence as the journal records it (DH-1172).
const stop = (run, occurrence, observedAt, steps, extra = {}) => ({ run, quotaStop: { schema: 1, run, occurrence, state: 'paused', complete: true, profile: { id: 'sub', variant: 'v' }, pause: null, steps, observedAt, ...extra } });
const step = (provider, mode, reference, resetAt) => ({ step: 'plan', provider, route: { mode, reference, accountId: 'acct' }, reset: resetAt, eventId: 'e' });
const journal = (dir, ...rows) => writeFile(statePath(dir, 'runs.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);

describe('profile readiness', () => {
  test('a verified roster shows its ordered ids, the first as default, and three-state route status', () => {
    const dir = project(FAST);
    const status = FAST_STATUS(dir);
    assert.equal(status.status, 'ok');
    assert.equal(status.release, 'r1');
    assert.deepEqual(status.allowed, FAST_IDS);
    assert.equal(status.default, 'sub');
    assert.deepEqual(status.profiles.map((p) => p.default), FAST_IDS.map((id) => id === 'sub'));
    assert.deepEqual(Object.fromEntries(status.profiles.map((p) => [p.id, stateOf(status, p.id)])), {
      sub: ['ready'], out: ['unavailable'], gone: ['unavailable'], odd: ['unknown'], work: ['ready'], unkeyed: ['unavailable'],
      cx: ['ready'], pi: ['ready'], local: ['ready'], ds: ['unavailable'],
    });
    assert.deepEqual(routeOf(status, 'sub'), [{ provider: 'claude', mode: 'config-dir', reference: SUB, state: 'ready', detail: 'signed in', reset: null }]);
    assert.equal(routeOf(status, 'out')[0].detail, 'signed out');
    assert.equal(routeOf(status, 'gone')[0].detail, 'the account folder is missing or not a folder');
    assert.match(routeOf(status, 'odd')[0].detail, /no readable status/);
    assert.deepEqual(routeOf(status, 'unkeyed')[0], { provider: 'claude', mode: 'api-key', reference: 'UNSET_CLAUDE_KEY', state: 'unavailable', detail: 'UNSET_CLAUDE_KEY is not set', reset: null });
    assert.deepEqual(routeOf(status, 'local').map((r) => [r.provider, r.mode, r.reference]), [['pi', 'keyless', 'ollama']]);
    assert.deepEqual(routeOf(status, 'ds').map((r) => [r.provider, r.reference]), [['deepseek', 'DEEPSEEK_API_KEY']]);
    assert.equal(routeOf(status, 'cx')[0].state, 'ready');
  });

  test('a positive CLI probe is insufficient when the launch cannot identify the account', () => {
    const profiles = [];
    for (const [provider, name] of [['codex', '.codex'], ['claude', 'work-unconfirmed']]) {
      const dir = folder(name, 'login');
      fs.writeFileSync(path.join(dir, provider === 'claude' ? '.claude.json' : 'auth.json'), JSON.stringify({ secret: SECRET }));
      const config = provider === 'claude' ? { claudeConfigDir: `~/${name}` } : { codexHome: `~/${name}` };
      const accounts = { [provider]: config };
      assert.throws(() => resolveAccounts(provider, { accounts }, env()), /cannot be established/);
      profiles.push([provider, pick(provider, 'model-test'), accounts]);
    }
    const dir = project({ profiles });
    const result = briefOf(dir), report = doctorOf(dir);
    assert.deepEqual(result.profiles, report.profiles);
    for (const name of ['codex', 'claude']) {
      const [route] = routeOf(result.profiles, name);
      assert.equal(route.state, 'unavailable');
      assert.match(route.detail, /signed in.*cannot confirm.*account/);
    }
    for (const text of [briefText(result), printed(report).join('\n'), JSON.stringify(report.profiles)]) {
      assert.ok(text.includes('cannot confirm'));
      assert.ok(!text.includes(SECRET));
    }
    writeJson(path.join(HOME, '.codex', 'auth.json'), { OPENAI_API_KEY: SECRET });
    const key = FAST_STATUS(dir);
    assert.deepEqual(stateOf(key, 'codex'), ['ready']);
    assert.ok(!JSON.stringify(key).includes(SECRET));
  });

  test('a missing probe binary is unknown, not unavailable', () => {
    const dir = project();
    reset();
    const status = profileStatus(dir, { env: env({}, missing), timeoutMs: 600 });
    assert.deepEqual(calls(), []);
    assert.deepEqual([stateOf(status, 'sub'), stateOf(status, 'cx'), stateOf(status, 'local')], [['unknown'], ['unknown'], ['unknown']]);
    // A confirmed answer that needs no probe stays confirmed.
    assert.deepEqual([stateOf(status, 'gone'), stateOf(status, 'unkeyed')], [['unavailable'], ['unavailable']]);
  });

  test('hb brief and hb doctor show the same roster in text and JSON', () => {
    const dir = project(FAST);
    const expected = FAST_STATUS(dir);
    const result = briefOf(dir);
    assert.deepEqual(result.profiles, expected);
    const text = briefText(result);
    assert.ok(text.includes(`profiles\n  Provider profiles (release r1): ${FAST_LIST}\n`), text);
    assert.ok(text.split('\n').includes(`  sub: claude config-dir ${SUB}: ready (signed in); reset unknown`), text);
    assert.match(text, /^ {2}ds: deepseek api-key DEEPSEEK_API_KEY: unavailable \(DEEPSEEK_API_KEY is not set\); reset unknown$/m);
    const report = doctorOf(dir);
    assert.deepEqual(report.profiles, expected);
    const lines = printed(report);
    assert.ok(lines.includes(`Provider profiles (release r1): ${FAST_LIST}`), lines.join('\n'));
    assert.ok(lines.includes(`  out: claude config-dir ${OUT}: unavailable (signed out); reset unknown`));
  });

  test('a tampered roster gives unavailable status and no probe runs', () => {
    for (const tamper of [
      (rel) => fs.appendFileSync(variantFile(rel, 'sub', 'demo'), '# changed\n'),
      (rel) => fs.writeFileSync(path.join(rel, 'provider-profiles.json'), '{}'),
      (rel) => fs.rmSync(path.join(rel, 'provider-profiles.json')),
    ]) {
      const dir = project(FAST);
      tamper(statePath(dir, 'releases/r1'));
      reset();
      const status = FAST_STATUS(dir);
      assert.equal(status.status, 'unavailable');
      assert.match(status.reason, /\w/);
      assert.ok(!('profiles' in status));
      assert.deepEqual(briefOf(dir).profiles, status);
      assert.deepEqual(doctorOf(dir).profiles, status);
      assert.match(briefText(briefOf(dir)), /^ {2}Provider profiles: unavailable \(.+\)$/m);
      assert.deepEqual(calls(), [], 'zero profile probes');
    }
  });

  test('a release without profiles, or no active release, keeps the legacy output', () => {
    const legacy = project({ profiled: false });
    const none = path.join(ROOT, 'no-release');
    fs.mkdirSync(none, { recursive: true });
    reset();
    for (const dir of [legacy, none]) {
      assert.equal(FAST_STATUS(dir), null);
      assert.ok(!('profiles' in briefOf(dir)));
      assert.ok(!briefText(briefOf(dir)).includes('Provider profiles'));
      assert.ok(!('profiles' in doctorOf(dir)));
    }
    assert.deepEqual(calls(), []);
  });
});

describe('profile quota resets', () => {
  const A = '2026-12-02T10:00:00.000Z';
  const B = '2026-12-02T14:30:00.000Z';

  test('the latest valid reset of a still-paused occurrence shows on its matching route and an unmatched route shows unknown', () => {
    const dir = project(FAST);
    // No verdict line anywhere: the runs are still paused. The newest observation of the sub folder wins whatever its run;
    // an older one with a later reset, an incomplete one, an unreadable reset and another folder's do not.
    journal(dir,
      stop('run-1', 'pause:1', '2026-12-01T08:00:00.000Z', [step('claude', 'config-dir', SUB, '2026-12-03T00:00:00.000Z')]),
      stop('run-2', 'pause:2', '2026-12-01T09:00:00.000Z', [step('claude', 'config-dir', SUB, A), step('claude', 'config-dir', SUB, '2026-12-02T09:00:00.000Z')]),
      stop('run-3', 'pause:3', '2026-12-01T10:00:00.000Z', [step('claude', 'config-dir', OUT, B)], { complete: false }),
      stop('run-4', 'pause:4', '2026-12-01T11:00:00.000Z', [step('codex', 'config-dir', CODEX, B), step('claude', 'config-dir', path.join(ROOT, 'elsewhere'), B)]),
      stop('run-5', 'pause:5', '2026-12-01T11:30:00.000Z', [step('claude', 'api-key', 'WORK_CLAUDE_KEY', 'tomorrow')]),
      { run: 'run-6', quotaStop: { schema: 1, run: 'other', occurrence: 'pause:6', complete: true, observedAt: '2026-12-01T11:59:00.000Z', steps: [step('claude', 'config-dir', OUT, B)] } },
      'not json {');
    const status = FAST_STATUS(dir);
    assert.equal(routeOf(status, 'sub')[0].reset, A);
    assert.equal(routeOf(status, 'cx')[0].reset, B);
    for (const id of ['out', 'work', 'pi']) assert.equal(routeOf(status, id)[0].reset, null, id);
    const lines = briefText(briefOf(dir)).split('\n');
    assert.ok(lines.includes(`  sub: claude config-dir ${SUB}: ready (signed in); reset ${A}`), lines.join('\n'));
    assert.ok(lines.includes(`  cx: codex config-dir ${CODEX}: ready (signed in); reset ${B}`), lines.join('\n'));
    assert.ok(lines.includes(`  out: claude config-dir ${OUT}: unavailable (signed out); reset unknown`), lines.join('\n'));
    assert.deepEqual(briefOf(dir).profiles, status);
    const report = doctorOf(dir);
    assert.deepEqual(report.profiles, status);
    assert.ok(printed(report).some((l) => l === `  sub: claude config-dir ${SUB}: ready (signed in); reset ${A}`));
  });

  test('an unreadable journal leaves every reset unknown', () => {
    const dir = project(FAST);
    fs.mkdirSync(statePath(dir, 'runs.jsonl'), { recursive: true });
    const status = FAST_STATUS(dir);
    assert.equal(status.status, 'ok');
    assert.ok(status.profiles.every((p) => p.routes.every((r) => r.reset === null)));
  });
});

describe('profile probe boundary', () => {
  test('only bounded local diagnostics run, no credential value is shown, and an ambient key never reaches a folder probe', (t) => {
    const previous = process.env.OPENAI_API_KEY;
    t.after(() => {
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
    });
    process.env.OPENAI_API_KEY = SECRET;
    const dir = project(FAST);
    journal(dir, stop('run-1', 'pause:1', '2026-12-01T09:00:00.000Z', [step('claude', 'config-dir', SUB, '2026-12-02T10:00:00.000Z')]));
    reset();
    const result = briefOf(dir);
    const report = doctorOf(dir);
    const shown = JSON.stringify([result, report.profiles, briefText(result), printed(report)]);
    assert.ok(!shown.includes(SECRET), 'no synthetic credential value in any output');
    // Exact argv and folder per command also rule out sign-ins, AI launches and duplicate probes.
    const expected = [
      ...[SUB, OUT, ODD].map(dir => ['claude', ['auth', 'status'], dir, false, false]),
      ['codex', ['login', 'status'], CODEX, false],
      ['pi', ['--version'], '', false],
    ];
    assert.deepEqual(calls(), [...expected, ...expected]);
  });

  test('a probe that hangs is ended at the timeout and its route is unknown', () => {
    const dir = project();
    const started = Date.now();
    const status = profileStatus(dir, { env: env(), timeoutMs: 300 });
    assert.equal(routeOf(status, 'slow')[0].state, 'unknown');
    assert.match(routeOf(status, 'slow')[0].detail, /did not answer/);
    assert.ok(Date.now() - started < 15000, 'the 20 second stand-in was not waited for');
  });
});

// DH-2652: Claude Code asks its trust question once per account folder, so doctor lists the plugins under each profile's.
describe('project trust per profile folder', () => {
  const TRUSTED = folder('trust-yes', 'login', 'trusted');
  const OPEN = folder('trust-no', 'login');
  const on = (id, dir, model = CLAUDE) => [id, model, { claude: { claudeConfigDir: dir } }];
  const trustOf = (profiles, caller, options) => {
    const dir = project({ profiles, plugins: [{ id: 'hb-core', name: 'hb-core', dir: 'hb-core' }] });
    const e = env({ CLAUDE_CONFIG_DIR: caller });
    reset();
    const probe = { ...probeFor(dir, e, options), plugins: doctorProbe(dir, e).plugins };
    const report = doctor(dir, { probe, env: e, home: HOME, external: { spend: () => { throw new Error('no spend in this fixture'); }, projects: () => [] } });
    return { report, lines: printed(report), steps: report.nextSteps.filter((s) => s.id.startsWith('claude-trust')),
      lists: calls().filter(([name, args]) => name === 'claude' && args[0] === 'plugin').map(([, , at]) => at) };
  };

  test('a second account that has not trusted the project gets one step with its profile, folder and command', () => {
    const { lines, steps, lists } = trustOf([on('first', TRUSTED), on('second', OPEN)], TRUSTED);
    assert.equal(steps.length, 1, JSON.stringify(steps));
    assert.ok(steps[0].what.includes(OPEN) && steps[0].what.includes('second'), steps[0].what);
    assert.equal(steps[0].step, claudeTrustStep(OPEN));
    assert.equal(steps[0].actor, 'person');
    assert.ok(lines.includes(`  second: claude config-dir ${OPEN}: ready (signed in); reset unknown; project not trusted here`), lines.join('\n'));
    assert.ok(lines.includes(`  first: claude config-dir ${TRUSTED}: ready (signed in); reset unknown`), lines.join('\n'));
    assert.ok(lines.includes(`you: ${claudeTrustStep(OPEN)}`), lines.join('\n'));
    assert.deepEqual(lists, [TRUSTED, OPEN]);
  });

  test('profiles on one folder share one reading and one step, and the folder in force is not read again', () => {
    const shared = trustOf([on('first', TRUSTED), on('second', OPEN), on('third', OPEN)], TRUSTED);
    assert.deepEqual(shared.lists, [TRUSTED, OPEN]);
    assert.equal(shared.steps.length, 1);
    assert.match(shared.steps[0].what, /second, third/);
    const own = trustOf([on('first', OPEN)], OPEN);
    assert.deepEqual(own.lists, [OPEN]);
    assert.deepEqual(own.steps.map((s) => s.id), ['claude-trust']);
  });

  test('a trusted folder and a profile without Claude steps cause no step', () => {
    const also = folder('trust-also', 'login', 'trusted');
    const { steps, lists } = trustOf([on('first', TRUSTED), on('second', also), ['cx', pick('codex', 'gpt-test'), { codex: { codexHome: CODEX } }]], TRUSTED);
    assert.deepEqual(steps, []);
    assert.deepEqual(lists, [TRUSTED, also]);
  });

  test('a list that is unreadable, failed or too slow, or a missing folder, is unknown and causes no step', () => {
    const dirs = ['garbage-list', 'failed-list', 'hang-list'].map((mark) => folder(`trust-${mark}`, 'login', mark));
    const { steps, lines, lists } = trustOf([on('first', TRUSTED), ...dirs.map((dir, i) => on(`p${i}`, dir)), on('gone', MISSING)], TRUSTED, { pluginTimeout: 3000 });
    assert.deepEqual(steps, []);
    assert.deepEqual(lists, [TRUSTED, ...dirs], 'Claude is never started on a missing folder, which it would create');
    assert.equal(lines.filter((l) => l.endsWith('; project trust unknown')).length, 4, lines.join('\n'));
  });

  test('the default folder is read and trusted without CLAUDE_CONFIG_DIR, as a run on it is', (t) => {
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
    Object.assign(process.env, { HOME, USERPROFILE: HOME });
    const dir = folder('.claude', 'login');
    const { steps, lists } = trustOf([on('main', '~/.claude'), on('work', TRUSTED)], TRUSTED);
    assert.deepEqual(lists, [TRUSTED, '']);
    assert.equal(steps.length, 1);
    assert.ok(steps[0].what.includes(dir), steps[0].what);
    assert.match(steps[0].step, /^with CLAUDE_CONFIG_DIR unset/);
    assert.ok(steps[0].step.endsWith(claudeTrustStep(null)), steps[0].step);
  });
});
