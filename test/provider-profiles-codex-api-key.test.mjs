// DH-2396: a Codex home logged in with an OpenAI API key (`codex login --with-api-key`) is accepted by provider profiles,
// named by a digest of the key, and read as signed in. Every key here is a dummy; no real account or network is used.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { resolveAccounts } from '../src/provider-profiles.mjs';
import * as profileStatus from '../src/profile-status.mjs';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'codex-api-key-'));
after(() => removeFolder(root));

const KEY = 'sk-dummy-0123456789abcdefghijklmnopqrstuvwxyz';
const OTHER = 'sk-dummy-zyxwvutsrqponmlkjihgfedcba9876543210';
let n = 0;
// A Codex home holding the given auth.json, as `codex login` writes it.
function home(auth) {
  const dir = path.join(root, `home-${n++}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify(auth));
  return dir;
}
const accounts = (dir) => resolveAccounts('api', { accounts: { codex: { codexHome: dir } } }, {});
const apiKeyHome = (key) => home({ auth_mode: 'apikey', OPENAI_API_KEY: key });

test('api key login: an API-key Codex home resolves to one account named without any part of the key', () => {
  const dir = apiKeyHome(KEY);
  const found = accounts(dir);
  assert.equal(found.length, 1);
  const [account] = found;
  assert.deepEqual({ ...account, accountId: undefined }, { provider: 'codex', mode: 'config-dir', reference: dir, login: 'api-key', accountId: undefined });
  assert.match(account.accountId, /^[0-9a-f]{64}$/);
  for (let i = 0; i + 6 <= KEY.length; i++) assert.ok(!account.accountId.includes(KEY.slice(i, i + 6)), `id holds key part ${i}`);
});

test('account names: one key one id, another key another id, and a sign-in keeps its name', () => {
  const first = accounts(apiKeyHome(KEY))[0].accountId;
  assert.equal(accounts(apiKeyHome(KEY))[0].accountId, first);
  assert.equal(first, createHash('sha256').update(`codex-api-key\0${KEY}`).digest('hex'));
  assert.notEqual(accounts(apiKeyHome(OTHER))[0].accountId, first);
  const signIn = accounts(home({ OPENAI_API_KEY: KEY, tokens: { access_token: 't', account_id: 'acct-1' } }));
  assert.equal(signIn.length, 1);
  assert.equal(signIn[0].accountId, createHash('sha256').update('codex-account\0acct-1').digest('hex'));
  assert.ok(!('login' in signIn[0]));
});

test('no login: a home with neither a sign-in nor a key is refused, naming both accepted forms', () => {
  for (const auth of [{}, { auth_mode: 'apikey', OPENAI_API_KEY: '' }, { OPENAI_API_KEY: null }]) {
    assert.throws(() => accounts(home(auth)), (e) => /tokens\.account_id/.test(e.message) && /OPENAI_API_KEY/.test(e.message)
      && /cannot be established/.test(e.message) && !e.message.includes(KEY));
  }
});

test('sign-in reading: an API-key login reads as signed in and a signed-out home as signed out', () => {
  const read = profileStatus.codexSignedIn;
  assert.equal(typeof read, 'function');
  // What codex-cli 0.177.3 printed for `codex login status` on a home logged in with a dummy key (on stderr, exit 0).
  const apiKey = { ok: true, stdout: '', stderr: 'API key configured - sk-dummy***vwxyz\nAuthentication is checked when you send a request.\n' };
  assert.equal(read(apiKey), true);
  assert.equal(read({ ok: true, stdout: '', stderr: 'Logged in using ChatGPT\n' }), true);
  assert.equal(read({ ok: false, stdout: '', stderr: 'Not logged in\n' }), false);
  assert.equal(read({ ok: true, stdout: 'Not logged in\n', stderr: '' }), false);
  assert.equal(read({ ok: false, stdout: '', stderr: 'error: something broke\n' }), null);
});
