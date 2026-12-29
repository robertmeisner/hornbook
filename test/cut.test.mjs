// hb cut: the commands and release notes that publish a soaked version, and nothing published. Everything runs offline
// against a local bare remote with plain and v-prefixed tags, a release activated long ago so the soak never depends on
// the clock, and a `gh` on PATH that would leave a mark if anything ran it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cut, readReceipts } from '../src/cut.mjs';
import { readsOnly } from '../src/session.mjs';
import { statePath } from '../src/names.mjs';
import { treeHash } from '../src/util.mjs';
import { advance, git, importCommits, makeReady, receiptFile, setup, snapshot, task, tmp } from './backlog-helpers.mjs';
import { withAnswerLimit } from './git-answer-limit.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const REL = 'app-1.2.0';
const OLD = 'app-1.1.0';
const ACTIVATED = '2026-02-01T00:00:00.000Z';
const NOW = new Date('2026-03-01T00:00:00.000Z');
const GH_URL = 'https://github.com/acme/app.git';

// Commits `files` (paths under the project) on main and pushes it; returns the commit.
function commitMain(p, message, files) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(p.project, f)), { recursive: true });
    fs.writeFileSync(path.join(p.project, f), text);
  }
  git(p.project, 'add', '-f', ...Object.keys(files));
  git(p.project, 'commit', '-qm', message);
  git(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  return git(p.project, 'rev-parse', 'HEAD');
}
const tagRemote = (p, name, commit, annotated = true) => {
  git(p.project, 'tag', ...(annotated ? ['-a', '-m', name] : []), name, commit);
  git(p.project, 'push', '-q', 'origin', `refs/tags/${name}`);
  git(p.project, 'tag', '-d', name);
};
// A release folder that readRelease accepts: one file and a release.json whose content hash covers it.
const release = (id, version) => {
  const files = { [`releases/${id}/x.txt`]: `${id}\n` };
  const dir = fs.mkdtempSync(path.join(tmp(), 'r-'));
  fs.writeFileSync(path.join(dir, 'x.txt'), `${id}\n`);
  files[`releases/${id}/release.json`] = `${JSON.stringify({ id, version, content: treeHash(dir, ['x.txt']) })}\n`;
  return files;
};
const run = (run, workflow, minutes) => ({ run, workflow, verdict: 'passed', release: REL, at: new Date(Date.parse(ACTIVATED) + minutes * 60_000).toISOString() });

// DH-1 is delivered before v1.1.0; DH-2 (verify) and DH-3 (direct) after it; then REL is activated at `commit`.
const built = () => snapshot('cut', () => {
  const p = setup(3);
  const state = (rel) => path.relative(p.project, statePath(p.project, rel)).replaceAll('\\', '/');
  const first = git(p.project, 'rev-parse', 'origin/main');
  tagRemote(p, 'v1.0.0', first);
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: 'codex:w1' });
  }
  advance(p.project, 'DH-1', 'ACCEPTANCE');
  const dh1 = git(p.project, 'rev-parse', 'origin/main');
  tagRemote(p, 'v1.1.0', dh1);
  tagRemote(p, '1.1.0', dh1);
  advance(p.project, 'DH-2', 'ACCEPTANCE');
  const dh2 = git(p.project, 'rev-parse', 'origin/main');
  // A plain tag newer than v1.1.0 that, if it counted, would leave DH-2 out of the notes.
  tagRemote(p, '1.5.0', dh2);
  const dh3 = commitMain(p, 'integrate DH-3', { 'dh3.txt': 'three\n' });
  // DH-3's direct receipts, added to origin's ledger: the first names a commit before v1.1.0, the last one in the range.
  const ref = 'refs/remotes/origin/hb/backlog';
  git(p.project, 'fetch', '-q', 'origin', `+refs/heads/hb/backlog:${ref}`);
  const direct = (n, integrated) => receiptFile('DH-3', 'direct', 'claude:coord', n, { route: 'direct', integrated, integration: 'main', range: { base: first, head: integrated } });
  const [f1, t1] = direct(1, dh1), [f2, t2] = direct(2, dh3);
  importCommits(p.project, ref, [{ files: { [f1]: t1 }, message: 'direct DH-3' }, { files: { [f2]: t2 }, message: 'direct DH-3 again' }]);
  git(p.project, 'push', '-q', 'origin', `${ref}:refs/heads/hb/backlog`);
  const history = [{ release: OLD, action: 'activate', at: '2026-01-01T00:00:00.000Z' }, { release: REL, action: 'activate', from: OLD, at: ACTIVATED }];
  const runs = [run('g1', 'hornbook-groom', 10), ...['t1', 't2', 't3', 't4'].map((id, i) => run(id, 'hornbook-task', 20 + i))];
  const files = Object.fromEntries(Object.entries({ ...release(OLD, '1.1.0'), ...release(REL, '1.2.0') }).map(([f, t]) => [state(f), t]));
  const commit = commitMain(p, `Activate ${REL}`, {
    ...files,
    [state('active.json')]: `${JSON.stringify({ release: REL, history })}\n`,
    [state('runs.jsonl')]: runs.map((r) => `${JSON.stringify(r)}\n`).join(''),
  });
  return { ...p, commit, dh1, dh2, dh3, state: statePath(p.project) };
});
built();

const stub = () => {
  const dir = tmp();
  const mark = path.join(dir, 'ran');
  const win = process.platform === 'win32';
  fs.writeFileSync(path.join(dir, win ? 'gh.cmd' : 'gh'), win ? `@echo ran> "${mark}"\r\n@exit /b 1\r\n` : `#!/bin/sh\necho ran > '${mark}'\nexit 1\n`, { mode: 0o755 });
  return { dir, mark };
};
// Origin's URL is a github.com address that git maps to the local bare remote.
const onGithub = (p) => {
  git(p.project, 'config', `url.${p.remote}.insteadOf`, GH_URL);
  git(p.project, 'remote', 'set-url', 'origin', GH_URL);
};
const hb = (p, args, env = {}) => spawnSync(process.execPath, [CLI, 'cut', ...args, '--project', p.project], { cwd: p.project, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '', GIT_TERMINAL_PROMPT: '0', ...env }, windowsHide: true });
const ok = (p, opts = {}) => { const r = cut(p.project, { commit: p.commit, now: NOW, ...opts }); assert.ok(r.ok, JSON.stringify(r)); return r.lines; };
const causes = (p, opts = {}) => { const r = cut(p.project, { commit: p.commit, now: NOW, ...opts }); assert.equal(r.ok, false, JSON.stringify(r)); return r.causes; };
// The notes: the lines between the version line and the line that introduces the commands.
const notesOf = (lines) => lines.slice(lines.findIndex((l) => l.startsWith('version ')) + 2, lines.indexOf("on the owner's current instruction to publish, run:") - 1).join('\n');
// The printed GitHub command, and the notes file it names: an absolute path in single quotes, with forward slashes.
const ghOf = (lines) => lines.find((l) => l.startsWith('gh release create '));
const fileOf = (lines) => ghOf(lines).match(/ --notes-file '([^'\\]+)'$/)?.[1];
// The arguments a POSIX shell reads from a printed command.
const words = (command) => execFileSync('sh', ['-c', 'eval "set -- $1"; for a in "$@"; do printf "%s\\0" "$a"; done', 'sh', command], { encoding: 'utf8', windowsHide: true }).split('\0').slice(0, -1);

describe('hb cut', () => {
  test('prints the commands', () => {
    const p = built();
    let lines = ok(p);
    assert.ok(lines.includes(`git tag -a v1.2.0 ${p.commit} -m v1.2.0`), lines.join('\n'));
    assert.ok(lines.includes('git push origin v1.2.0'));
    assert.ok(!lines.some((l) => l.includes('gh release')), 'no gh command for an origin that is not on github.com');

    onGithub(p);
    lines = ok(p);
    const gh = ghOf(lines), file = fileOf(lines);
    assert.ok(file, gh);
    if (process.platform !== 'win32') assert.deepEqual(words(gh), ['gh', 'release', 'create', 'v1.2.0', '--verify-tag', '--title', 'v1.2.0', '--notes-file', file]);
    assert.equal(fs.readFileSync(file, 'utf8'), notesOf(lines));
    assert.match(notesOf(lines), /^Delivered since v1\.1\.0:\n- DH-2 Task 2\n/);
    assert.ok(path.resolve(file).startsWith(path.resolve(os.tmpdir()) + path.sep), file);
    assert.ok(lines[0].includes(file), 'the first line names the one file written');
    assert.ok(!lines.some((l) => l.includes('CHANGELOG.md')), 'a project without a change list hears nothing about one');
    // Each git command runs without a prompt: no editor and no terminal.
    const env = { ...process.env, GIT_EDITOR: 'false', GIT_TERMINAL_PROMPT: '0' };
    for (const command of [`git tag -a v1.2.0 ${p.commit} -m v1.2.0`, 'git push origin v1.2.0']) execFileSync('sh', ['-c', command], { cwd: p.project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    assert.equal(git(p.remote, 'rev-parse', 'refs/tags/v1.2.0^{commit}'), p.commit);

    // The command is listed in hb --help and has its own usage and example.
    const help = spawnSync(process.execPath, [CLI, 'cut', '--help'], { encoding: 'utf8', windowsHide: true });
    assert.match(help.stdout, /^usage: hb cut <commit> \[--release <release-id>\] \[--since <commit-or-tag>\] \[--work-fault <run-id>\[,<run-id>\.\.\.\]\] \[--urgent "<reason>"\]$/m);
    assert.match(help.stdout, /^example: hb cut /m);
    assert.match(spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8', windowsHide: true }).stdout, /^ {2}cut <commit> /m);
    assert.equal(spawnSync(process.execPath, [CLI, 'cut'], { encoding: 'utf8', windowsHide: true }).status, 2);

    // A change list without this version: one line says so, and the notes stay the list of tasks.
    git(p.project, 'push', '-q', 'origin', ':refs/tags/v1.2.0');
    git(p.project, 'tag', '-d', 'v1.2.0');
    const commit = commitMain(p, 'a change list', { 'CHANGELOG.md': '# Changelog\n\n## [1.1.0]\n\nOlder words.\n' });
    lines = ok(p, { commit });
    assert.deepEqual(lines.filter((l) => l.includes('CHANGELOG.md')), [`CHANGELOG.md at ${commit.slice(0, 12)} has no text for 1.2.0; the notes are the list of tasks`]);
    assert.match(fs.readFileSync(fileOf(lines), 'utf8'), /^Delivered since v1\.1\.0:\n- DH-2 Task 2\n/);
  });

  test('the tag push works while pushing to origin is off', () => {
    const p = built();
    // hb's own address, written out: every later release has to recognise it (DH-2683).
    git(p.project, 'config', 'remote.origin.pushurl', 'https://only-the-owner-publishes-to-origin.invalid/hb-guide/origin-push.md');
    const lines = ok(p);
    const env = { ...process.env, GIT_EDITOR: 'false', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'file' };
    for (const command of lines.filter((l) => /^git (tag|push) /.test(l))) {
      const r = spawnSync('sh', ['-c', command], { cwd: p.project, encoding: 'utf8', env, windowsHide: true });
      assert.equal(r.status, 0, `${command}: ${r.stderr}`);
    }
    assert.equal(git(p.remote, 'rev-parse', 'refs/tags/v1.2.0^{commit}'), p.commit);
    assert.ok(!lines.join('\n').includes(p.remote), 'the address of origin is not shown');
  });

  test('the entry of this version in the change list is the notes, and its links lead somewhere', () => {
    const p = built();
    const body = Array.from({ length: 300 }, (_, i) => `- "Quoted" and 'single' \`code ${i}\` in $HOME, see [use](docs/use.md#n${i})`);
    const list = ['# Changelog', '', '## [1.2.0] - 2026-02-28', '', ...body, '', '## [1.2.0-beta]', '', 'Beta words.', '', '## [1.1.0]', '', 'Older words.', ''];
    const commit = commitMain(p, 'a change list', { 'CHANGELOG.md': list.join('\n') });
    fs.writeFileSync(path.join(p.project, 'CHANGELOG.md'), '## [1.2.0]\n\nNot committed.\n');
    // The remote carries a user name and a token, which no address may repeat.
    const url = 'https://someone:s3cret@github.com/acme/app.git';
    git(p.project, 'config', `url.${p.remote}.insteadOf`, url);
    git(p.project, 'remote', 'set-url', 'origin', url);
    const lines = ok(p, { commit }), out = lines.join('\n');
    assert.ok(fileOf(lines), ghOf(lines));
    const entry = body.join('\n').replaceAll('](docs/', '](https://github.com/acme/app/blob/v1.2.0/docs/');
    assert.equal(fs.readFileSync(fileOf(lines), 'utf8'), entry);
    assert.ok(out.includes(entry));
    assert.doesNotMatch(out, /s3cret|someone/);
    assert.ok(ghOf(lines).length < 1000);
    const tasks = lines.findIndex((l) => l.startsWith('not part of the notes'));
    assert.ok(tasks > lines.indexOf(entry) && lines.indexOf('- DH-2 Task 2') > tasks, out);
    // Each call writes a file of its own, and the urgent reason opens the notes.
    const urgent = ok(p, { commit, urgent: 'fixes a data loss' });
    assert.notEqual(fileOf(urgent), fileOf(lines));
    assert.equal(fs.readFileSync(fileOf(urgent), 'utf8'), `Urgent: fixes a data loss\n\n${entry}`);
    // Elsewhere than on GitHub the links stay as written.
    git(p.project, 'remote', 'set-url', 'origin', p.remote);
    assert.ok(ok(p, { commit }).join('\n').includes(body.join('\n')));
  });

  test('refusals', () => {
    const p = built();
    assert.deepEqual(causes(p, { commit: p.commit.slice(0, 12) }), [`${p.commit.slice(0, 12)} is not a full commit id; name the commit by its full hash so the tag cannot move`]);
    // A commit origin's integration branch does not hold.
    git(p.project, 'commit', '-q', '--allow-empty', '-m', 'local only');
    const local = git(p.project, 'rev-parse', 'HEAD');
    assert.deepEqual(causes(p, { commit: local }), [`${local} is not on origin/main`]);
    // The commit's active.json names another release.
    assert.ok(causes(p, { release: OLD }).includes(`the active.json at ${p.commit.slice(0, 12)} names release ${REL}, not ${OLD}`));
    // The tag exists here, then on origin too.
    git(p.project, 'tag', 'v1.2.0', p.commit);
    assert.deepEqual(causes(p), ['tag v1.2.0 already exists here']);
    git(p.project, 'push', '-q', 'origin', 'refs/tags/v1.2.0');
    git(p.project, 'tag', '-d', 'v1.2.0');
    assert.deepEqual(causes(p), ['tag v1.2.0 already exists on origin']);
    git(p.project, 'push', '-q', 'origin', ':refs/tags/v1.2.0');
    // The release's files no longer match its release.json.
    fs.appendFileSync(path.join(p.state, 'releases', REL, 'x.txt'), 'changed\n');
    assert.deepEqual(causes(p), [`release ${REL} cannot be read: its files do not match its release.json`]);

    // On the command line: exit 1, every cause on stderr and no command to run.
    const res = hb(p, [local]);
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    // stderr may open with hb's note that this fixture's release does not record which hb built it.
    assert.ok(res.stderr.endsWith(`hb: cannot cut ${local}; nothing to run:\n  ${local} is not on origin/main\n  release ${REL} cannot be read: its files do not match its release.json\n`), res.stderr);
    assert.doesNotMatch(res.stderr, /git tag|git push|gh release/);
  });

  test('notes range', () => {
    const p = built();
    // From v1.1.0, the newest v tag: the plain 1.5.0 is ignored, DH-1 is before it and DH-3 is named once, by its last receipt.
    const lines = ok(p);
    assert.ok(lines.includes(`version v1.2.0 of release ${REL}, notes from v1.1.0 (${p.dh1.slice(0, 12)}) to ${p.commit.slice(0, 12)}:`), lines.join('\n'));
    assert.equal(notesOf(lines), 'Delivered since v1.1.0:\n- DH-2 Task 2\n- DH-3 Task 3');
    assert.equal(notesOf(ok(p, { since: p.dh2 })), `Delivered since ${p.dh2}:\n- DH-3 Task 3`);
    // DH-3078: receipts larger together than one answer of git may be are all read, in parts; one that is not there is null.
    const ledger = git(p.project, 'rev-parse', 'origin/hb/backlog');
    const files = git(p.project, 'ls-tree', '-r', '--name-only', ledger, '--', 'receipts/').split('\n');
    const texts = files.map((f) => execFileSync('git', ['cat-file', 'blob', `${ledger}:${f}`], { cwd: p.project, encoding: 'utf8', windowsHide: true }));
    const partBytes = Math.max(...texts.map((t) => Buffer.byteLength(t))) + 200;
    assert.ok(Buffer.byteLength(texts.join('')) > 2 * partBytes, 'the receipts need several parts');
    const read = withAnswerLimit(partBytes, () => readReceipts(p.project, ledger, ['receipts/none.json', ...files], partBytes));
    assert.deepEqual(read, [null, ...texts.map((t) => JSON.parse(t))]);
    // An answer git could not finish is a cause that names the limit, never receipts left out.
    const [cause, ...rest] = withAnswerLimit(100, () => causes(p));
    assert.match(cause, /^cannot read the receipts of the delivered tasks: git cat-file failed: .*larger than the limit of \d+ bytes/);
    assert.deepEqual(rest, []);
    assert.equal(notesOf(ok(p, { since: 'v1.1.0' })).split('\n')[0], 'Delivered since v1.1.0:', 'a tag name is a --since too');
    // With no v tag on origin (the plain ones stay) and no --since there is no start.
    git(p.project, 'push', '-q', 'origin', ':refs/tags/v1.1.0', ':refs/tags/v1.0.0');
    git(p.project, 'tag', '-d', 'v1.1.0');
    assert.deepEqual(causes(p), ['origin has no published version (no v<x.y.z> tag); name the start of the notes with --since <commit-or-tag>']);
    assert.deepEqual(causes(p, { since: 'v1.1.0' }), ['--since v1.1.0 is not a commit or tag here']);
  });

  test('soak and urgent', () => {
    const p = built();
    fs.appendFileSync(path.join(p.state, 'runs.jsonl'), `${JSON.stringify({ ...run('b1', 'hornbook-task', 30), verdict: 'blocked' })}\n`);
    assert.deepEqual(causes(p), [`${REL} has not soaked; not met: no blocked run the harness may have caused`]);
    ok(p, { workFault: ['b1'] });
    const early = new Date(Date.parse(ACTIVATED) + 3_600_000);
    assert.deepEqual(causes(p, { workFault: ['b1'], now: early }), [`${REL} has not soaked; not met: 2 hours since the activation`]);
    const lines = ok(p, { workFault: ['b1'], now: early, urgent: 'fixes a data loss in hb clean' });
    assert.ok(notesOf(lines).startsWith('Urgent: fixes a data loss in hb clean\n\nDelivered since v1.1.0:'), notesOf(lines));
    assert.ok(lines.includes(`${REL} has not soaked; not met: 2 hours since the activation.`));

    // The command line passes --work-fault and --urgent on.
    assert.equal(hb(p, [p.commit]).status, 1);
    let res = hb(p, [p.commit, '--work-fault', 'b1']);
    assert.equal(res.status, 0, res.stderr);
    res = hb(p, [p.commit, '--work-fault', 'b1,nope']);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /--work-fault names nope,/);
    res = hb(p, [p.commit, '--urgent', 'a fix']);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^Urgent: a fix$/m);
  });

  test('publishes nothing', () => {
    const p = built();
    onGithub(p);
    const g = stub();
    const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .map((e) => { const f = path.join(e.parentPath, e.name); return `${path.relative(dir, f)} ${createHash('sha256').update(fs.readFileSync(f)).digest('hex')}`; }).sort();
    const snap = () => ({
      remote: git(p.remote, 'for-each-ref', '--format=%(refname) %(objectname)'),
      local: git(p.project, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/', 'refs/tags/'),
      head: git(p.project, 'rev-parse', 'HEAD', 'HEAD^{tree}'),
      tree: git(p.project, 'status', '--porcelain=v1', '--ignored', '-uall'),
      state: files(p.state),
    });
    // A tag origin has and this clone lacks, on a commit the clone holds: git's tag following would fetch it.
    git(p.project, 'push', '-q', 'origin', `${p.commit}:refs/tags/1.2.0`);
    const before = snap();
    assert.doesNotMatch(before.local, /refs\/tags\/1\.2\.0 /);
    const res = hb(p, [p.commit], { PATH: `${g.dir}${path.delimiter}${process.env.PATH}` });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^gh release create v1\.2\.0 /m);
    assert.match(res.stdout, /^not checked here; the coordinator does these before publishing:\n- the sweep of everything that becomes public .*\n- the cold-start trial: a fresh install from the commit to tag\n- the update trial: an existing project updated to the commit to tag\n- the owner's current instruction to publish\n$/m);
    assert.doesNotMatch(res.stdout, /(?:from|to) the tag/, 'the tag does not exist yet');
    assert.deepEqual(snap(), before);
    assert.equal(fs.existsSync(g.mark), false);
    assert.equal(readsOnly('cut', [p.commit], {}), true);
  });
});
