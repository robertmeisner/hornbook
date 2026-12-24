// DH-2694: the form of the builder's failure proof, `reproduction.json`, read by the stop check so that a missing or unusable
// record goes back to the builder in the same session. Whether the failing line shows the defect, or a `none` reason is
// true, stays with the reviewer. A question about the range that Git cannot answer refuses nothing.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isTestPath, ownBase } from './test-changes.mjs';

// `isTestPath` goes by folder or name, so it also matches texts, pictures and data such as specs/plan.md; these alone need no record.
const TEXT = /\.(md|mdx|markdown|txt|rst|adoc|csv|tsv|json|jsonl|ya?ml|toml|xml|docx|tex|pdf|svg|png|jpe?g|gif|webp|bmp|tiff?)$/i;
const NONE = /^(not a defect|no test can reach it):\s*\S/i;
const WAY_OUT = 'Commit the test alone in a scratch worktree at the claim baseline, run it there and name that commit in the record, or write one field alone: {"none": "not a defect: <reason>"} or {"none": "no test can reach it: <reason>"}';

const git = (...args) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
const mergeBase = (commit, ref) => { const r = git('merge-base', commit, ref); return r.status === 0 ? r.stdout.trim() : null; };
// The paths that differ between two commits, or null when Git cannot say.
function changed(from, to) {
  const r = from ? git('diff', '--name-only', '-z', '--no-renames', from, to) : null;
  return r?.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
}
const text = (x) => typeof x === 'string' && x.trim() !== '';

// What is wrong with the record, or null when it is usable or Git cannot answer.
function recordFault(file, claimBaseline, integrationRef) {
  let record;
  try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return e.code === 'ENOENT' ? 'is missing' : `is not valid JSON (${e.message})`; }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return 'is not a JSON object';
  const keys = Object.keys(record);
  if (!keys.length) return 'is empty';
  if (keys.length === 1 && keys[0] === 'none') return text(record.none) && NONE.test(record.none) ? null : 'is unusable: its `none` does not begin with one of the two fixed beginnings, followed by a reason';
  const missing = ['commit', 'command', 'red', 'green'].filter((k) => !text(record[k]));
  if (record.tests === undefined) missing.push('tests');
  if (missing.length) return `lacks ${missing.map((k) => `\`${k}\``).join(', ')}${'none' in record ? ', and a `none` stands alone' : ''}`;
  if (!Array.isArray(record.tests) || !record.tests.length || !record.tests.every(text)) return 'is unusable: its `tests` is not a list of paths';
  if (!/^[0-9a-f]{4,64}$/i.test(record.commit)) return 'is unusable: its `commit` is not a SHA';
  const short = record.commit.slice(0, 7);
  const resolved = git('rev-parse', '--verify', '--quiet', `${record.commit}^{commit}`);
  if (resolved.status === 1) return `is unusable: its commit ${short} does not exist`;
  if (resolved.status !== 0) return null;
  const commit = resolved.stdout.trim();
  if (commit === claimBaseline) return `is unusable: its commit ${short} is the claim baseline, which holds no new test`;
  // Git names a path with slashes on every system; a record written on Windows may use backslashes.
  const tests = new Set(record.tests.map((p) => path.posix.normalize(p.trim().replaceAll('\\', '/'))));
  let fault = null;
  // One right comparison is enough: after an integration merge the claim baseline also lists everything that came in, so
  // the merge base is read first and names the fault. Without a recorded claim baseline it decides alone.
  for (const base of [mergeBase(commit, integrationRef), ...(claimBaseline ? [claimBaseline] : [])]) {
    const paths = changed(base, commit);
    if (!paths) return null;
    const outside = paths.filter((p) => !isTestPath(p) && !tests.has(p));
    if (!outside.length && paths.some((p) => tests.has(p))) return null;
    fault ??= outside.length
      ? `is unusable: its commit ${short} also changes ${outside.slice(0, 3).join(', ')}${outside.length > 3 ? ` and ${outside.length - 3} more` : ''}, which is not test code`
      : `is unusable: its commit ${short} changes none of the listed tests`;
  }
  return fault;
}

// The refusal for a build whose own change (from ownBase to HEAD) touches test code without a
// usable record; null when the build may go on.
export function reproductionFault(outDir, claimBaseline, integrationRef) {
  const own = changed(ownBase(git, mergeBase('HEAD', integrationRef), claimBaseline), 'HEAD');
  if (!own?.some((p) => isTestPath(p) && !TEXT.test(p))) return null;
  const fault = recordFault(path.join(outDir, 'reproduction.json'), claimBaseline, integrationRef);
  return fault && `this change touches test code and reproduction.json ${fault}. ${WAY_OUT}`;
}
