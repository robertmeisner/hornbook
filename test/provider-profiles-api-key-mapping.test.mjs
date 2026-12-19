// DH-2422: a provider profile that names a Claude API key (accounts.claude.apiKeyEnv.anthropic) runs its Claude steps on
// that key whatever its models are: its own mapping or any shipped set, not only work-claude. Profiles are compiled
// in-process against the shipped workflow sources; every key value here is a synthetic sentinel.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pacedAccounts } from '../src/launch-admission.mjs';
import { compileProfiles } from '../src/models.mjs';
import { profileEnv, resolveAccounts } from '../src/provider-profiles.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const SOURCE = 'HB_TEST_CLAUDE_KEY';
const SENTINEL = 'synthetic-claude-key-not-real';
const KEY = { claude: { apiKeyEnv: { anthropic: SOURCE } } };
const API_ACCOUNT = { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: SOURCE } } } };
const MAPPING = { default: 'claude/claude-sonnet-5-5 low', 'hornbook-task.implement': 'claude/claude-sonnet-5-5 medium' };
const SUBSCRIPTION_REFUSAL = /mapped Claude subscription steps require accounts\.claude\.claudeConfigDir/;

const DIR = path.join(REPO, 'components/workflows');
const WORKFLOWS = Object.fromEntries(fs.readdirSync(DIR).filter((w) => fs.existsSync(path.join(DIR, w, `${w}.yaml`)))
  .map((w) => [w, fs.readFileSync(path.join(DIR, w, `${w}.yaml`), 'utf8')]));
const compile = (def, agents = ['claude']) => compileProfiles(
  { archon: { provider: 'claude', model: 'opus', effort: 'high' }, agents, providerProfiles: { profiles: { p: def }, allowed: ['p'] } },
  WORKFLOWS, agents).profiles[0];

test('own mapping on a Claude key: compiles to the API-key account and keeps each step\'s model and effort', () => {
  const profile = compile({ mapping: MAPPING, accounts: KEY });
  assert.deepEqual(profile.accounts, API_ACCOUNT);
  assert.ok(!('claudeConfigDir' in profile.accounts.claude));
  const implement = profile.models['hornbook-task'].implement;
  assert.equal(implement.model, 'claude-sonnet-5-5');
  assert.equal(implement.effort, 'medium');
  assert.equal(profile.efforts['hornbook-task'].implement, 'medium');
  assert.equal(profile.efforts['hornbook-task'].review, 'low');
});

test('a run on the mapped key profile pays with the named key: api-key account, ANTHROPIC_API_KEY set, no Claude pacing', () => {
  const profile = compile({ mapping: MAPPING, accounts: KEY });
  const env = { [SOURCE]: SENTINEL, PATH: process.env.PATH };
  const accounts = resolveAccounts('p', profile, env);
  const claude = accounts.find((a) => a.provider === 'claude');
  assert.equal(claude.mode, 'api-key');
  assert.equal(claude.reference, SOURCE);
  assert.ok(!JSON.stringify(accounts).includes(SENTINEL));
  const { env: out } = profileEnv({ id: 'p', profile, accounts, deepseek: false }, env);
  assert.equal(out.ANTHROPIC_API_KEY, SENTINEL);
  assert.deepEqual(pacedAccounts(accounts, ['claude', 'codex']), ['codex']);
});

test('a shipped set other than work-claude runs on a named key', () => {
  assert.deepEqual(compile({ modelSet: 'claude-only', accounts: KEY }).accounts, API_ACCOUNT);
});

test('without a Claude key the subscription rule stands, and a profile with no Claude step compiles no Claude account', () => {
  assert.throws(() => compile({ mapping: MAPPING }), SUBSCRIPTION_REFUSAL);
  const codexHome = path.join(REPO, 'synthetic-codex-home');
  const codexOnly = compile({ mapping: { default: 'codex/gpt-6.2-sol high' }, accounts: { codex: { codexHome }, ...KEY } }, ['claude', 'codex']);
  assert.deepEqual(codexOnly.accounts, { codex: { codexHome } });
});
