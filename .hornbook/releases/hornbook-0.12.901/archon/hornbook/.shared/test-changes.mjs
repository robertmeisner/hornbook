// DH-54: what a change took away from the tests, read from the diff of the review range by a script, so that a weakened
// test is in front of the reviewer and does not depend on being noticed. It lists deleted test files, removed tests, new
// skips, fewer assertions and an assertion replaced in its hunk by a weaker one, each with an id; the review prompt makes every entry a blocker until it is justified.
// It is evidence only: it never stops a run, and a range it cannot read is said in one line.
// shortcut: reads the text of the diff, not the syntax of a language; give a project its own test paths and an adapter
// that runs the changed tests at the baseline (the rest of DH-54) when this proves too coarse.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// A test file by the common conventions: a tests folder, or a name that says test or spec.
export const isTestPath = (p) => /(^|\/)(tests?|__tests__|specs?|e2e)\//.test(p) || /[._-](test|spec)s?\.[a-z0-9]+$/i.test(p) || /(^|\/)test_[^/]+\.py$/.test(p);

const TITLE = /\b(?:test|it|describe|suite|context|specify)(?:\.[a-z]+)*\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/;
const NAMED = /^\s*(?:async\s+)?(?:def\s+(test_\w+)|func\s+(Test\w+)|(?:public\s+)?(?:void|fun)\s+(test\w+))/;
const SKIP = /\b(?:test|it|describe|suite)\.(?:skip|todo|only)\b|\bx(?:it|describe|test)\s*\(|\bskip\s*:\s*(?!false\b)\S|\b(?:t|ctx|context)\.(?:skip|todo)\s*\(|@(?:pytest\.mark\.(?:skip|xfail)|unittest\.skip|Disabled|Ignore)\b|\bt\.Skip\w*\(/;
const ASSERT = /\bassert\w*\b|\bexpect\s*\(|\.should\b|\.to(?:Be|Equal|Match|Throw|Have|Contain)\w*\(|\brequire\.\w+\(t\b/;
// DH-1247: an exact, deep or throwing check swapped in its hunk for a pattern, containment, range or truthiness check.
// The first matcher on a line says what it asserts.
const STRONG = /\b(deepStrictEqual|deepEqual|strictEqual|equal|toStrictEqual|toEqual|toBe|throws|rejects|toThrow)\s*\(/;
const WEAK = /\b(match|toMatch|toContain|greaterThan|toBeGreaterThan|toBeTruthy|ok)\s*\(/;
const kindOf = (line) => { const s = STRONG.exec(line); const w = WEAK.exec(line); return s && (!w || s.index < w.index) ? 'strong' : w ? 'weak' : null; };
const titleOf = (line) => TITLE.exec(line)?.[2] ?? NAMED.exec(line)?.slice(1).find(Boolean) ?? null;

// The findings of one unified diff (git diff -M -U0): [{ id, kind, path, line, text }]. line is the old line of a removal
// and the new line of an addition.
export function testChanges(diff) {
  const files = [];
  let file = null;
  let oldLine = 0;
  let newLine = 0;
  // A file's header lines come before its first hunk; after it a line that starts with --- or +++ is content.
  let inHunk = false;
  let hunks = 0;
  for (const row of diff.split('\n')) {
    if (row.startsWith('diff --git ')) { file = { path: null, old: null, deleted: false, removed: [], added: [] }; files.push(file); inHunk = false; continue; }
    if (!file) continue;
    if (!inHunk && row.startsWith('--- ')) { file.old = row.slice(4) === '/dev/null' ? null : row.slice(6); continue; }
    if (!inHunk && row.startsWith('+++ ')) { file.deleted = row.slice(4) === '/dev/null'; file.path = file.deleted ? file.old : row.slice(6); continue; }
    if (!inHunk && row.startsWith('rename from ')) { file.old = row.slice(12); continue; }
    if (!inHunk && row.startsWith('rename to ')) { file.path = row.slice(10); continue; }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) { hunks++; oldLine = Number(hunk[1]); newLine = Number(hunk[2]); inHunk = true; continue; }
    if (!inHunk) continue;
    if (row.startsWith('-')) file.removed.push({ line: oldLine++, text: row.slice(1), hunk: hunks });
    else if (row.startsWith('+')) file.added.push({ line: newLine++, text: row.slice(1), hunk: hunks });
  }
  const out = [];
  const add = (kind, p, line, text, extra) => out.push({ id: `T${out.length + 1}`, kind, path: p, line, text: text.trim().slice(0, 200), ...extra });
  // A test, a skip or an assertion may move to another file of the change, as when a file is split: lines are matched
  // across every file of the diff.
  const addedText = new Set(files.flatMap((f) => f.added.map((x) => x.text.trim())));
  const removedText = new Set(files.flatMap((f) => f.removed.map((x) => x.text.trim())));
  const addedTitles = new Set(files.flatMap((f) => f.added.map((x) => titleOf(x.text)).filter(Boolean)));
  for (const f of files) {
    if (!f.path || !(isTestPath(f.path) || (f.old && isTestPath(f.old)))) continue;
    if (f.deleted) { add('deleted-file', f.path, 1, `the test file was deleted (${f.removed.length} lines)`); continue; }
    for (const x of f.removed) {
      const title = titleOf(x.text);
      if (title && !addedTitles.has(title)) add('removed-test', f.path, x.line, x.text);
    }
    for (const x of f.added) {
      // A skip that only moved, or was there before under the same text, is not new.
      if (SKIP.test(x.text) && !removedText.has(x.text.trim())) add('new-skip', f.path, x.line, x.text);
    }
    const gone = f.removed.filter((x) => ASSERT.test(x.text) && !addedText.has(x.text.trim()));
    const came = f.added.filter((x) => ASSERT.test(x.text)).length;
    if (gone.length > came) add('fewer-assertions', f.path, gone[0].line, `${gone.length} assertion lines removed and ${came} added; the first removed: ${gone[0].text.trim()}`);
    // Each strong assertion removed in a hunk is paired, in order, with a weak one added in the same hunk.
    const weak = f.added.filter((x) => kindOf(x.text) === 'weak');
    const used = new Set();
    for (const x of f.removed) {
      if (kindOf(x.text) !== 'strong' || addedText.has(x.text.trim())) continue;
      const y = weak.find((w) => w.hunk === x.hunk && !used.has(w));
      if (!y) continue;
      used.add(y);
      add('narrowed-assertion', f.path, x.line, `${x.text.trim()} -> ${y.text.trim()}`, { removed: x.text.trim(), added: y.text.trim() });
    }
  }
  return out;
}

// Where the run's own change begins: at its claim baseline while the merge base is a true ancestor of it, which only a
// task claimed on another task's reviewed branch has (hb task claim --on, DH-2850), and otherwise at the merge base. The
// same rule as `ownBase` in the ledger's state.mjs. `git` returns a spawnSync result.
export function ownBase(git, mergeBase, claimBaseline) {
  return mergeBase && claimBaseline && claimBaseline !== mergeBase && git('merge-base', '--is-ancestor', mergeBase, claimBaseline).status === 0 ? claimBaseline : mergeBase;
}

// node test-changes.mjs <artifacts dir>: writes test-changes.json there for the range the review reads, the merge base of
// HEAD and origin/$HB_INTEGRATION_BRANCH (or $HB_WORKFLOW_REFS/$HB_INTEGRATION_BRANCH on a private route) to HEAD, or
// from the claim baseline provenance.json names where ownBase says so, and prints one line for each finding.
function main(outDir) {
  if (!outDir) { console.error('usage: node test-changes.mjs <artifacts dir>'); process.exit(2); }
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  const file = path.join(outDir, 'test-changes.json');
  fs.rmSync(file, { force: true });
  const integration = (process.env.HB_INTEGRATION_BRANCH ?? '').trim();
  // A private workflow route's run reads its integration branch under HB_WORKFLOW_REFS (DH-1074).
  const refs = process.env.HB_WORKFLOW_REFS;
  const base = integration ? git('merge-base', 'HEAD', refs ? `${refs}/${integration}` : `origin/${integration}`) : null;
  let claimBaseline;
  try { claimBaseline = JSON.parse(fs.readFileSync(path.join(outDir, 'provenance.json'), 'utf8')).claimBaseline; } catch { /* no record: the merge base */ }
  const own = base?.status === 0 ? ownBase(git, base.stdout.trim(), claimBaseline) : null;
  const head = git('rev-parse', 'HEAD');
  const diff = own ? git('diff', '--no-color', '--no-ext-diff', '-M', '-U0', own, 'HEAD') : null;
  if (diff?.status !== 0 || head.status !== 0) return console.log(`test changes: not read (${!integration ? 'HB_INTEGRATION_BRANCH is not set' : (base.status !== 0 ? base : diff).stderr.trim().split('\n')[0] || 'git failed'}); the reviewer reads the test diff unaided`);
  const findings = testChanges(diff.stdout);
  fs.writeFileSync(file, `${JSON.stringify({ v: 1, base: own, head: head.stdout.trim(), findings }, null, 2)}\n`);
  console.log(`test changes: ${findings.length ? `${findings.length} to justify or repair, in ${file}` : 'nothing removed from the tests'}`);
  for (const x of findings) console.log(`${x.id} ${x.kind} ${x.path}:${x.line} ${x.text}`);
}

// Node gives import.meta.url with symlinks resolved, so the script path is compared resolved too.
const isMain = () => { try { return pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url; } catch { return false; } };
if (isMain()) main(process.argv[2]);
