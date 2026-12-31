// Shared Archon engine facts for the real-engine tests (DH-1153). The current pin comes from the checkout lock; the
// retained 0.14.0 engine that historical-recovery and rollback cases need is a fixed release, recorded in
// test/fixtures/archon/engines.json so `node scripts/ci-prepare.mjs` can stage the same bytes a fresh runner lacks.
// The prepared provider receipts live beside an engine in the source store (tools/archon/<version>/plugins), which the
// test runner hands the test process as HB_TEST_SOURCE_STORE; a test copies only the same-tag receipt it needs.
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { madeHere } from './test-root.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { readJson, storeDir } from '../src/util.mjs';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const PLATFORM = `${process.platform}-${process.arch}`;
export const HISTORICAL_ENGINE = readJson(path.join(ROOT, 'test/fixtures/archon/engines.json')).historical;
export const pinnedEngine = () => readJson(path.join(ROOT, 'hornbook.lock.json')).components.archon;
export const sourceStore = () => process.env.HB_TEST_SOURCE_STORE ?? storeDir();

// The engine facts for one supported version: the checkout's pin or the retained 0.14.0 release.
export function engineFacts(version) {
  const pinned = pinnedEngine();
  if (version === pinned.version) return pinned;
  if (version === HISTORICAL_ENGINE.version) return HISTORICAL_ENGINE;
  throw new Error(`no fixture facts for Archon ${version}`);
}

export function engineAsset(version, facts = engineFacts(version), platform = PLATFORM) {
  const asset = facts.assets[platform];
  if (!asset) throw new Error(`Archon ${version} has no asset for ${platform}`);
  return asset;
}

// The engine executable in a store, as hb tools installs it.
export const enginePath = (version, store = sourceStore()) => path.join(store, 'tools/archon', version, engineAsset(version).name);

// The prepared provider receipt beside an engine in the source store, e.g. tools/archon/0.17.1/plugins/installed/.../receipt.json.
export const preparedProviderReceipt = (version, provider = 'claude', store = sourceStore()) =>
  path.join(store, 'tools/archon', version, ...PROVIDER_RECEIPTS, `provider-${provider}`, 'receipt.json');

// The prepared providers folder itself, for a real engine that loads them.
export const preparedProviderHome = (version, store = sourceStore()) => path.join(store, 'tools/archon', version);

export function requirePrepared(file, what) {
  if (fs.existsSync(file)) return file;
  throw new Error(`${what} is required at ${file}; run node scripts/ci-prepare.mjs`);
}

// A stand-in provider receipt in an Archon home, where hb tools leaves one (PROVIDER_RECEIPTS/provider-<id>/receipt.json),
// with only the fields hb reads: the provider id and the engine tag it was registered for.
export function writeProviderReceipt(home, id, tag) {
  const dir = path.join(home, ...PROVIDER_RECEIPTS, `provider-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify({ descriptor: { id }, tag }));
}

// Keep long recovery worktrees shallow without granting cleanup access to other tests' homes. On Windows, where a path may
// have 260 characters, the name has no room for its process, so a stopped run's folder stays there for a day (DH-3156).
const recoveryRoots = new Set();
export function recoveryRoot(t) {
  const root = fs.mkdtempSync(path.join(path.dirname(TEST_TMP), process.platform === 'win32' ? 'r-' : madeHere('r-')));
  recoveryRoots.add(root);
  t.after(() => {
    recoveryRoots.delete(root);
    removeFolder(root);
  });
  return root;
}

// Archon 0.20 freezes source snapshots. Allow the test root's exit hook to remove them.
export function thawWorkflowSources(root) {
  let dir = recoveryRoots.has(path.dirname(root)) ? path.dirname(TEST_TMP) : TEST_TMP;
  const relative = path.relative(dir, root);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes('..')) {
    throw new Error('Expected a disposable Archon fixture');
  }
  for (const part of relative.split(path.sep)) {
    dir = path.join(dir, part);
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  }
  function visit(parent, inStore) {
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const child = path.join(parent, entry.name);
      if (inStore) fs.chmodSync(child, 0o700);
      visit(child, inStore || (entry.name === 'store' && path.basename(parent) === 'workflow-source'));
    }
  }
  visit(dir, false);
}
