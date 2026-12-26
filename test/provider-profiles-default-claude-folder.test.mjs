// DH-2423: for the default Claude folder (<home>/.claude) a run sets no CLAUDE_CONFIG_DIR, so Claude Code reads the
// account from <home>/.claude.json, beside the folder. resolveAccounts reads that same file, falling back to the file
// inside the folder, and its refusal names the file beside it. Every home is a temporary fixture passed as HOME.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { resolveAccounts } from '../src/provider-profiles.mjs';
import { sha256 } from '../src/util.mjs';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'default-claude-folder-'));
after(() => removeFolder(root));

const PROFILE = { accounts: { claude: { claudeConfigDir: '~/.claude' } } };
const digest = (uuid) => sha256(`claude-account\0${uuid}`);
let n = 0;
function home({ beside, inside } = {}) {
  const dir = path.join(root, `home-${n++}`);
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  if (beside) fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: beside } }));
  if (inside) fs.writeFileSync(path.join(dir, '.claude', '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: inside } }));
  return dir;
}
const resolve = (dir) => resolveAccounts('personal', PROFILE, { HOME: dir });

test('AC1: the account beside the default folder is the one resolved', () => {
  const dir = home({ beside: 'uuid-beside' });
  assert.deepEqual(resolve(dir), [{ provider: 'claude', mode: 'config-dir', reference: path.join(dir, '.claude'), accountId: digest('uuid-beside') }]);
});

test('AC2: with both files naming accounts, the one Claude Code reads wins', () => {
  const dir = home({ beside: 'uuid-beside', inside: 'uuid-inside' });
  assert.equal(resolve(dir)[0].accountId, digest('uuid-beside'));
});

test('AC3: only the file inside the default folder naming an account still resolves', () => {
  const dir = home({ inside: 'uuid-inside' });
  assert.equal(resolve(dir)[0].accountId, digest('uuid-inside'));
});

test('AC4: with no account anywhere, the refusal names the file beside the folder', () => {
  const dir = home();
  assert.throws(() => resolve(dir), (e) => /names no account/.test(e.message) && e.message.includes(path.join(dir, '.claude.json')));
});

test('a folder other than the default reads only its own file, as before', () => {
  const dir = home({ beside: 'uuid-beside' });
  const other = path.join(dir, 'claude-work');
  fs.mkdirSync(other);
  assert.throws(() => resolveAccounts('work', { accounts: { claude: { claudeConfigDir: other } } }, { HOME: dir }), /names no account/);
  fs.writeFileSync(path.join(other, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'uuid-work' } }));
  assert.equal(resolveAccounts('work', { accounts: { claude: { claudeConfigDir: other } } }, { HOME: dir })[0].accountId, digest('uuid-work'));
});
