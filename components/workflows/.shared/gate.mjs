// Deterministic gate for Archon bash nodes. Runs inside the run's worktree; uses Node built-ins only.
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { STOP_SIGNALS, endTree } from './process-tree.mjs';

const SHARED = '.archon/workflows/harness/.shared';
// Every process the gate starts hides its console window on Windows (DH-152); the caller's options pass through unchanged.
const spawnHidden = (command, args, options) => spawnSync(command, args, { ...options, windowsHide: true });
const sha256 = (d) => createHash('sha256').update(d).digest('hex');
const hashFile = (f) => sha256(fs.readFileSync(f).toString('latin1').replace(/\r\n/g, '\n'));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const die = (msg) => { console.error(`GATE FAILED: ${msg}`); process.exit(1); };
const on = (s) => typeof s === 'number' && s > 0;

function walk(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    return e.isDirectory() ? walk(path.join(dir, e.name), rel) : [rel];
  });
}

// The built-in hb-guide skill (skills/hb-guide in a release) is generated from the builder's documents, so the build
// leaves it out of the digest too; it stays in the drift check below.
function coreDigest() {
  const plugins = (fs.existsSync('.claude/skills') ? fs.readdirSync('.claude/skills', { withFileTypes: true }) : []).filter((e) => e.isDirectory() && e.name.startsWith('hb-') && e.name !== 'hb-guide');
  const paths = [
    ...plugins.flatMap((e) => walk(`.claude/skills/${e.name}`).map((f) => `.claude/skills/${e.name}/${f}`)),
    ...['.harness/bin', '.harness/rules'].flatMap((r) => walk(r).map((f) => `${r}/${f}`)),
    ...walk(SHARED).filter((f) => f !== 'jev.json').map((f) => `${SHARED}/${f}`),
  ].sort();
  return sha256(paths.map((p) => `${p}\0${hashFile(p)}\n`).join(''));
}

function verify(release, digest) {
  if (!fs.existsSync('.harness/ledger.json')) die('no .harness/ledger.json; activation is not committed and pushed');
  const ledger = readJson('.harness/ledger.json');
  if (ledger.release !== release) die(`worktree holds ${ledger.release}, workflow expects ${release}; activation not pushed`);
  const drift = Object.entries({ ...ledger.files, ...ledger.preexisting }).filter(([f, h]) => !fs.existsSync(f) || hashFile(f) !== h).map(([f]) => f);
  const roots = ['.archon/workflows/harness', '.harness/bin', ...(fs.existsSync('.harness/rules') ? fs.readdirSync('.harness/rules').map((d) => `.harness/rules/${d}`) : []), ...(fs.existsSync('.claude/skills') ? fs.readdirSync('.claude/skills', { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('hb-')).map((e) => `.claude/skills/${e.name}`) : [])];
  roots.push(...new Set(Object.keys({ ...ledger.files, ...ledger.preexisting }).map((f) => f.match(/^(\.(?:agents|claude)\/skills\/[^/]+)\//)?.[1]).filter(Boolean)));
  for (const root of roots) for (const f of walk(root)) { const rel = `${root}/${f}`; if (!ledger.files[rel] && !ledger.preexisting?.[rel]) drift.push(rel); }
  if (drift.length) die(`harness surfaces drifted: ${drift.join(', ')}`);
  if (coreDigest() !== digest) die('core digest differs from the digest built into this workflow');
  console.log(`harness ${release} verified`);
}

// The slow lines of one result, from its recorded fields and the budget recorded with them.
function slow(r) {
  const s = (ms) => (ms / 1000).toFixed(1);
  if (r.slowCheck) console.log(`slow check ${r.name}: ${s(r.durationMs)} s, budget ${String(r.testBudget?.suiteSeconds)} s`);
  for (const f of r.slowFiles ?? []) console.log(`slow test file ${f.file}: ${s(f.ms)} s, budget ${String(r.testBudget?.fileSeconds)} s`);
}

// The test cap a check's own record line names (DH-155: test/run-suite.mjs prints it before the tests start). The last such
// line decides; with no line, or one that is malformed or has a wrong key or type, the record is null.
const RECORD = '# hb-test-concurrency ';
function testConcurrencyOf(text) {
  const line = text.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.startsWith(RECORD)).pop();
  if (line === undefined) return null;
  let r;
  try { r = JSON.parse(line.slice(RECORD.length)); } catch { return null; }
  const count = (n) => Number.isInteger(n) && n >= 1;
  const ok = r !== null && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).sort().join() === 'cores,runningSuites,value'
    && count(r.runningSuites) && count(r.cores) && (r.runningSuites === 1 ? r.value === null : Number.isInteger(r.value) && r.value >= 2);
  return ok ? { value: r.value, runningSuites: r.runningSuites, cores: r.cores } : null;
}

// The child that runs now (a check, or the Jev launcher), and the signal that stopped the gate. Both run in this process's
// group, not detached, so a stop of the run's group ends them too (DH-154). A check whose output passes OUTPUT_CAP bytes on
// one stream is ended and fails.
const OUTPUT_CAP = 1 << 28;
let running = null;
// The options for ending running. The Jev launcher is in its own group, so the gate ends it with a shorter grace than the
// caller's 3 s: the caller's group kill would otherwise stop the gate while it still waits for the launcher (DH-154).
// shortcut: a fixed 1 s, upgrade if a launcher needs longer than that to stop after SIGTERM.
let runningGrace = {};
const JEV_GRACE = { graceMs: 1000 };
let stopped = null;
// setTimeout fires at once for a delay above this, so a longer limit is re-armed until its deadline (DH-166).
const TIMER_MAX = 2 ** 31 - 1;
const exited = (c) => c.exitCode !== null || c.signalCode !== null;
// Resolves when the child has exited, or after ms, whichever comes first.
const exitedWithin = (c, ms) => new Promise((resolve) => {
  if (exited(c)) return resolve();
  const t = setTimeout(resolve, ms);
  c.once('exit', () => { clearTimeout(t); resolve(); });
});

// The output a check wrote is kept as far as the gate has read it. After the check's own exit the gate reads what is
// already in its pipes for at most DRAIN_MS, because a process the check started can hold a pipe open.
// shortcut: 500 ms of reading after the exit, upgrade if a check's output still arrives after that.
const DRAIN_MS = 500;
// Resolves once both streams have ended, or after ms.
const drained = (streams, ms) => new Promise((resolve) => {
  const pending = streams.filter((s) => !s.readableEnded);
  const t = setTimeout(resolve, ms);
  let open = pending.length;
  const done = () => { clearTimeout(t); resolve(); };
  if (!open) return done();
  for (const s of pending) s.once('end', () => { if (--open === 0) done(); });
});

// Runs one check, with its limit in seconds. At the limit a check whose own process is still running is ended with its
// tree and recorded as timed out, with exit code null whatever the process reported. The gate waits for the check's own
// exit, not for its output to close. A check whose own process has already exited keeps its status, and the first exit
// (or failure to start) settles the result; the limit owns the end once it starts.
function runCheck(name, command, env, seconds) {
  return new Promise((resolve) => {
    const child = spawn(command, [], { shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
    running = child;
    runningGrace = {};
    const parts = { stdout: [], stderr: [] };
    const size = { stdout: 0, stderr: 0 };
    let capped = null;
    let timedOut = false;
    let ended = false;
    let timer;
    const deadline = Date.now() + seconds * 1000;
    const take = (stream) => (d) => {
      parts[stream].push(d);
      size[stream] += d.length;
      if (size[stream] > OUTPUT_CAP && !capped) { capped = stream; endTree(child); }
    };
    child.stdout.on('data', take('stdout'));
    child.stderr.on('data', take('stderr'));
    const settle = async (status, error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (running === child) running = null;
      await drained([child.stdout, child.stderr], DRAIN_MS);
      child.stdout.destroy();
      child.stderr.destroy();
      let stderr = Buffer.concat(parts.stderr).toString('utf8');
      if (capped) stderr += `\nhb: ${capped} passed ${OUTPUT_CAP} bytes; the check was ended\n`;
      if (timedOut) stderr += `\nhb: timed out after ${seconds} s; the check's process tree was ended\n`;
      if (error) stderr += `\n${error.message}\n`;
      resolve({ status: timedOut || capped || error ? null : status, timedOut, stdout: Buffer.concat(parts.stdout).toString('utf8'), stderr });
    };
    // A check that has exited on its own is not ended; the exit event that follows the tree's end settles the result.
    const limit = async () => {
      if (exited(child)) return;
      timedOut = true;
      await endTree(child);
      await exitedWithin(child, 5000);
      if (!exited(child)) die(`check ${name} (pid ${child.pid}) did not exit after its tree was ended; no further check runs`);
    };
    const arm = () => { timer = setTimeout(() => (Date.now() < deadline ? arm() : limit()), Math.min(Math.max(deadline - Date.now(), 0), TIMER_MAX)); };
    arm();
    child.on('error', (e) => settle(null, e));
    child.on('exit', (code) => settle(code));
  });
}

// A stop ends the running check and its tree, records no results and exits with 128 plus the signal number (DH-154).
function stopGate(signal) {
  if (stopped) return;
  stopped = signal;
  (running ? endTree(running, runningGrace) : Promise.resolve()).then(() => process.exit(128 + os.constants.signals[signal]));
}

// Installs the stop handlers until the returned function is called.
function stoppable() {
  const hooks = Object.fromEntries(STOP_SIGNALS.map((s) => [s, () => stopGate(s)]));
  for (const [s, h] of Object.entries(hooks)) process.on(s, h);
  return () => { for (const [s, h] of Object.entries(hooks)) process.off(s, h); };
}

// The limit of each check in seconds (DH-166): check-limit.json, which build writes from checkLimitSeconds, or else the
// same rule as src/manifest.mjs applied to suiteSeconds.
// shortcut: the rule is written twice, here and in src/manifest.mjs; upgrade: one shared module when paths may change.
function checkLimit(budget) {
  const file = `${SHARED}/check-limit.json`;
  if (!fs.existsSync(file)) return Math.max(3600, 15 * (on(budget.suiteSeconds) ? budget.suiteSeconds : 0));
  const s = readJson(file).seconds;
  if (!on(s)) die(`${file}: seconds must be a positive number`);
  return s;
}

// Affected runs (DH-55). A check runs only the tests its own changes reach, or its full command with the reason it cannot
// narrow. The files that differ from the merge base with the integration branch are the task's own changes.
const BUILTIN_FULL = ['**/package.json', '**/package-lock.json', '**/npm-shrinkwrap.json', '**/yarn.lock', '**/pnpm-lock.yaml', '**/pyproject.toml', '**/poetry.lock', '**/requirements*.txt', '**/Cargo.toml', '**/Cargo.lock', '**/go.mod', '**/go.sum', 'harness.json'];
const EXTS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx'];
const SOURCE = /\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx)$/;
const SAFE_PATH = /^[A-Za-z0-9._@+/ -]+$/;
const USAGE_CHECKS = 'usage: checks <outDir> [<step>] [--reuse] [--affected]';
// The key src/archon.mjs computes too (checksKey): affected null keeps DH-69's value.
const checksKeyOf = (tree, config, release, affected = null) => sha256(JSON.stringify(affected === null ? [tree, config, release] : [tree, config, release, affected])).slice(0, 32);

// A glob over repository paths: `**/` is zero or more folders, `*` and `?` stay within one, and an entry ending in `/` is a folder.
function globRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith('**/', i)) { re += '(?:.*/)?'; i += 2; }
    else if (glob.startsWith('**', i)) { re += '.*'; i += 1; }
    else if (glob[i] === '*') re += '[^/]*';
    else if (glob[i] === '?') re += '[^/]';
    else re += glob[i].replace(/[\\^$.|+()[\]{}]/g, '\\$&');
  }
  return new RegExp(`^${re}${glob.endsWith('/') ? '' : '$'}`);
}

const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const isDir = (f) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };

// The existing repository files, tracked or untracked and not ignored, sorted (one git call: each call is a process start).
function repoFiles() {
  const result = git('ls-files', '-z', '-co', '--exclude-standard');
  if (result.status !== 0) return null;
  return [...new Set(result.stdout.split('\0').filter(Boolean))].filter(isFile).sort();
}

// The untracked files of a porcelain status that lists every file (--untracked-files=all).
const untrackedOf = (st) => st.stdout.split('\0').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3));

// The files that differ from base, the working tree included; an untracked file counts as added. null when git cannot diff.
function changesFrom(base, untracked) {
  const diff = git('diff', '--name-status', '-z', '--no-renames', base);
  if (diff.status !== 0) return null;
  const changed = new Map();
  const parts = diff.stdout.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) changed.set(parts[i + 1], parts[i][0]);
  for (const file of untracked) changed.set(file, 'A');
  return [...changed].map(([file, status]) => ({ file, status })).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

// A relative specifier's file: the exact path, then with each extension, then its index file; null when none exists.
function resolveRel(from, spec) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  if (base === '..' || base.startsWith('../')) return null;
  return [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => `${base}/index${e}`)].map((c) => path.posix.normalize(c)).find(isFile) ?? null;
}

// A literal's file, or every file under its folder, read from the repository root or from the file's own folder.
// shortcut: a computed specifier (import(`./${x}`), require(p)) is not followed; a file only such a specifier reaches is missed.
function literalTargets(from, value, files) {
  if (!value) return [];
  const out = [];
  for (const p of new Set([path.posix.normalize(value), path.posix.normalize(path.posix.join(path.posix.dirname(from), value))])) {
    if (p === '.' || p === '..' || p.startsWith('../') || path.posix.isAbsolute(p)) continue;
    if (isFile(p)) out.push(p);
    else if (isDir(p)) out.push(...files.filter((f) => f.startsWith(`${p}/`)));
  }
  return out;
}

// The files a JavaScript or TypeScript file names: relative specifiers in import, export and require, then string literals.
const SPECIFIER = /\b(?:from|import|require)(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))*\(?(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))*(['"`])(\.\.?\/[^'"`\n]*)\1/g;
function decodeLiteral(s) {
  return s.replace(/\\(?:\r\n|[\n\r]|u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|([\s\S]))/g, (_, u, u4, x, c) => {
    if (u || u4 || x) { const n = parseInt(u || u4 || x, 16); return n <= 0x10ffff ? String.fromCodePoint(n) : ''; }
    return c === undefined ? '' : ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' }[c] ?? c);
  });
}
function namedBy(file, text, files) {
  const out = new Set();
  for (const m of text.matchAll(SPECIFIER)) {
    if (m[1] === '`' && m[2].includes('${')) continue;
    const t = resolveRel(file, decodeLiteral(m[2])); if (t) out.add(t);
  }
  let i = 0, uncertain = false;
  function scan(expression = false) {
    let depth = 0, afterControl = false;
    const parens = [];
    while (i < text.length) {
      const c = text[i++];
      const regexAfterControl = afterControl;
      if (!/\s/.test(c)) afterControl = false;
      if (c === '(') parens.push(/\b(?:if|while|for|with|switch|catch)\s*$/.test(text.slice(0, i - 1).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ')));
      if (c === ')') afterControl = parens.pop() ?? false;
      if (c === '/' && text[i] === '/') { i++; while (i < text.length && text[i] !== '\n') i++; }
      else if (c === '/' && text[i] === '*') { i++; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; }
      else if (c === '/' && (regexAfterControl || /(?:^|[=(:,!&|?;{}\[+*%~<>^-]|\b(?:return|throw|case|yield|await|typeof|void|delete|in|of|else))\s*$/.test(text.slice(0, i - 1)))) {
        let inClass = false;
        while (i < text.length) {
          const ch = text[i++];
          if (ch === '\\') i++;
          else if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) break;
          else if (ch === '\n' || ch === '\r') break;
        }
      }
      else if (c === '/') { uncertain = true; }
      else if (c === "'" || c === '"' || c === '`') {
        let value = '', interpolated = false;
        while (i < text.length) {
          const ch = text[i++];
          if (ch === '\\' && i < text.length) { value += ch + text[i++]; continue; }
          if (ch === c) break;
          if (c === '`' && ch === '$' && text[i] === '{') { i++; interpolated = true; scan(true); }
          else value += ch;
        }
        if (!interpolated) for (const t of literalTargets(file, decodeLiteral(value), files)) out.add(t);
      } else if (expression && c === '{') depth++;
      else if (expression && c === '}' && depth-- === 0) return;
    }
  }
  scan();
  return uncertain ? null : [...out];
}

// The selection's inputs for one base: the changed files, the test files and what each test reaches (itself included).
function contextFor(base, affected, status) {
  if (status.status !== 0) return { base, blocked: 'full: cannot enumerate untracked files' };
  const changed = changesFrom(base, untrackedOf(status)) ?? [];
  const files = repoFiles();
  if (!files) return { base, blocked: 'full: cannot enumerate repository files' };
  const testRes = (affected?.tests ?? []).map(globRe);
  const isTest = (f) => testRes.some((re) => re.test(f));
  const testFiles = files.filter(isTest);
  const memo = new Map();
  const named = (f) => {
    if (!memo.has(f)) memo.set(f, SOURCE.test(f) && isFile(f) ? namedBy(f, fs.readFileSync(f, 'utf8'), files) : []);
    return memo.get(f);
  };
  let uncertain = false;
  const reach = new Map(testFiles.map((t) => {
    const seen = new Set([t]);
    const stack = [t];
    while (stack.length) {
      const targets = named(stack.pop());
      if (!targets) { uncertain = true; continue; }
      for (const g of targets) if (!seen.has(g)) { seen.add(g); stack.push(g); }
    }
    return [t, seen];
  }));
  const reached = new Set([...reach.values()].flatMap((s) => [...s]));
  return { base, blocked: null, uncertain, changed, existing: changed.filter((c) => fs.existsSync(c.file)), isTest, testFiles, reach, reached };
}

// The tier and reason of one check (DH-55 Scope 2). ctx.blocked is the reason an affected run cannot start narrowing.
function selectCheck(name, fullCommand, affected, ctx) {
  const full = (reason) => ({ tier: 'full', reason, tests: null, base: ctx.base, command: fullCommand });
  if (ctx.blocked) return full(ctx.blocked);
  const cmd = affected?.commands?.[name];
  if (!cmd) return full(`full: no affected command for ${name}`);
  if (!ctx.changed.length) return full('full: no changed files');
  const globs = [...BUILTIN_FULL, ...(affected.full ?? [])];
  const usesTests = cmd.includes('{tests}');
  if (usesTests && ctx.uncertain) return full('full: ambiguous JavaScript syntax');
  for (const { file, status } of ctx.changed) {
    const test = ctx.isTest(file);
    if (status === 'D' && !test) return full(`full: ${file} was deleted`);
    const glob = globs.find((g) => globRe(g).test(file));
    if (glob) return full(`full: ${file} matches ${glob}`);
    if (!SAFE_PATH.test(file)) return full(`full: ${file} has characters the shell would change`);
    if (usesTests && !test && !ctx.reached.has(file)) return full(`full: no test reaches ${file}`);
  }
  const present = ctx.existing.map((c) => c.file);
  const have = new Set(present);
  const tests = usesTests ? ctx.testFiles.filter((t) => [...ctx.reach.get(t)].some((f) => have.has(f))) : null;
  if (tests?.length === 0) return full('full: no tests selected');
  // A selected test is interpolated into the command too, so one whose path the shell would change runs the full command.
  const unsafe = tests?.find((t) => !SAFE_PATH.test(t));
  if (unsafe) return full(`full: ${unsafe} has characters the shell would change`);
  if (cmd.includes('{files}') && !present.length) return full('full: no changed files');
  const quote = (list) => list.map((f) => `"${f}"`).join(' ');
  const command = cmd.replaceAll('{tests}', quote(tests ?? [])).replaceAll('{files}', quote(present)).replaceAll('{base}', ctx.base);
  if (command.length > 8000) return full('full: the affected command is longer than 8000 characters');
  const n = ctx.changed.length;
  return { tier: 'affected', reason: usesTests ? `affected: ${tests.length} test file(s) for ${n} changed file(s)` : `affected: ${n} changed file(s)`, tests, base: ctx.base, command };
}

// The affected object the run's release copy holds, or null when the file is missing or holds null.
const readAffected = () => { try { return readJson(`${SHARED}/affected.json`) ?? null; } catch { return null; } };

// The run's merge base with its integration branch, or the reason an affected run cannot narrow any check. The branch
// is the Integration line of the run message, which Archon exposes to a bash node as ARGUMENTS.
function mergeBase() {
  const branch = process.env.ARGUMENTS?.match(/^Integration: ([^\r\n]*)$/m)?.[1].trim() ?? '';
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) return { reason: 'full: no integration branch in the run message' };
  if (process.env.HB_INTEGRATION_FETCH_FAILED === '1') return { reason: `full: no merge base with origin/${branch}` };
  const r = git('merge-base', 'HEAD', `refs/remotes/origin/${branch}`);
  const base = r.status === 0 ? r.stdout.trim() : '';
  return base ? { base } : { reason: `full: no merge base with origin/${branch}` };
}

// The selection of every check from <base> to the working tree. It runs nothing (gate.mjs affected <base>).
function affectedPreview(base) {
  const sha = base ? git('rev-parse', '--verify', '--quiet', `${base}^{commit}`) : { status: 1 };
  if (sha.status !== 0) die('usage: affected <base>, a commit to compare the working tree with');
  const affected = readAffected();
  const ctx = contextFor(sha.stdout.trim(), affected, git('status', '--porcelain', '-z', '--untracked-files=all'));
  const rows = Object.entries(readJson(`${SHARED}/checks.json`)).map(([name, command]) => {
    const s = selectCheck(name, command, affected, ctx);
    return { name, tier: s.tier, reason: s.reason, tests: s.tests, command: s.command };
  });
  console.log(JSON.stringify(rows, null, 2));
}

// A result is reusable only for the same committed tree, checks, release and affected object, on a clean worktree, after a
// pass. An affected result is reused only for the same command; a full result covers any selection of the same tree.
async function checks(outDir, ...rest) {
  const switches = rest.filter((a) => a.startsWith('--'));
  const named = rest.filter((a) => !a.startsWith('--'));
  const step = named[0] ?? null;
  if (named.length > 1 || switches.some((f) => f !== '--reuse' && f !== '--affected') || (switches.length && !step)) die(USAGE_CHECKS);
  const revs = git('rev-parse', 'HEAD', 'HEAD^{tree}');
  const [head, tree] = revs.status === 0 ? revs.stdout.trim().split('\n') : [null, null];
  const st = git('status', '--porcelain', '-z', '--untracked-files=all');
  const clean = st.status === 0 && !st.stdout.trim();
  const release = fs.existsSync(`${SHARED}/identity.json`) ? readJson(`${SHARED}/identity.json`).release ?? null : null;
  const config = readJson(`${SHARED}/checks.json`);
  const list = Object.entries(config);
  const affectedRun = switches.includes('--affected');
  const affected = affectedRun ? readAffected() : null;
  const key = tree && clean && release ? checksKeyOf(tree, config, release, affected) : null;
  const file = path.join(outDir, 'checks.json');
  let prev = null;
  try { prev = readJson(file); } catch {}
  const found = affectedRun ? mergeBase() : { reason: 'full: not an affected run' };
  const ctx = found.reason ? { base: null, blocked: found.reason } : { base: found.base, blocked: null, ...(affected && contextFor(found.base, affected, st)) };
  const sel = new Map(list.map(([name, command]) => [name, selectCheck(name, command, affected, ctx)]));
  const reusable = (r) => {
    const s = sel.get(r?.name);
    return r?.exitCode === 0 && !!key && r.key === key && !!s && (r.tier === 'full' || r.command === s.command);
  };
  if (switches.includes('--reuse') && key && list.length && Array.isArray(prev) && prev.length === list.length && prev.every(reusable)) {
    fs.writeFileSync(file, JSON.stringify(prev.map((r) => ({ ...r, reused: true })), null, 2));
    console.log(`checks key ${key} reused from ${prev[0].step}`);
    for (const r of prev) { console.log(`reused ${r.name} (${r.command})`); console.log(`${r.name}: ${r.reason}, ${(r.durationMs / 1000).toFixed(1)}s`); slow(r); }
    return;
  }
  console.log(`checks key ${key ?? 'none'}`);
  // Time budgets only report; they never change an exit code or the key. test-budget.json is not in the key.
  let budget = {};
  try { budget = readJson(`${SHARED}/test-budget.json`); } catch {}
  const seconds = checkLimit(budget);
  console.log(`check limit ${seconds} s`);
  const timed = on(budget.fileSeconds);
  const reporter = pathToFileURL(path.join(import.meta.dirname, 'file-times.mjs')).href;
  const flags = `--test-reporter=spec --test-reporter-destination=stdout --test-reporter=${reporter} --test-reporter-destination=stdout`;
  const env = { ...process.env, ...(timed && { NODE_OPTIONS: [process.env.NODE_OPTIONS, flags].filter(Boolean).join(' ') }) };
  const results = [];
  const stopHandlers = stoppable();
  for (const [name] of list) {
    const s = sel.get(name);
    const t = performance.now();
    const res = await runCheck(name, s.command, env, seconds);
    if (stopped) return;
    const durationMs = Math.round(performance.now() - t);
    const log = path.join(outDir, `check-${name}.log`);
    const text = `${res.stdout ?? ''}${res.stderr ?? ''}`;
    fs.writeFileSync(log, text);
    // Read only the lines of the reporter the gate added; the last line for a path is the gate's own.
    const fileMs = {};
    if (timed) for (const m of text.matchAll(/^# hb-test-file (\d+) (.+)$/gm)) fileMs[m[2]] = Number(m[1]);
    const slowCheck = on(budget.suiteSeconds) && durationMs > budget.suiteSeconds * 1000;
    const slowFiles = on(budget.fileSeconds) ? Object.entries(fileMs).filter(([, ms]) => ms > budget.fileSeconds * 1000).sort((a, b) => b[1] - a[1]).map(([file, ms]) => ({ file, ms })) : [];
    const r = { name, command: s.command, exitCode: res.status, log, head, tree, key, step, reused: false, durationMs, ...(Object.keys(fileMs).length && { fileMs }), slowCheck, slowFiles, testConcurrency: testConcurrencyOf(text), tier: s.tier, reason: s.reason, tests: s.tests, base: s.base };
    // A slow result keeps the budget it was judged against, so a reused result prints the same lines.
    if (slowCheck || slowFiles.length) r.testBudget = { suiteSeconds: budget.suiteSeconds ?? null, fileSeconds: budget.fileSeconds ?? null };
    if (res.timedOut) Object.assign(r, { timedOut: true });
    results.push(r);
    console.log(`${res.status === 0 ? 'pass' : 'FAIL'} ${name} (${s.command})`);
    console.log(`${name}: ${s.reason}, ${(durationMs / 1000).toFixed(1)}s`);
    slow(r);
    if (res.status !== 0) console.log(text.replace(/^# hb-test-file .*\r?\n?/gm, '').slice(-2000));
  }
  stopHandlers();
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  if (!list.length) die('set checks in harness.json');
  if (results.some((r) => r.exitCode !== 0)) process.exit(1);
}

// The rule an honest build follows; the three violation messages below carry it.
const DURING = 'While the run is going, work only from the claim baseline; do not merge, rebase, pull or cherry-pick another branch into the task branch; the coordinator integrates afterwards.';

// The run's start commit: the baseline in its provenance.json, which must name a commit of this repository. A run
// that names none is refused, because nothing else says where its own work begins.
function startCommit(outDir) {
  const file = path.join(outDir, 'provenance.json');
  const fail = (reason) => die(`cannot read the run's start commit from ${file}: ${reason}`);
  if (!fs.existsSync(file)) fail('missing');
  let baseline;
  try { baseline = readJson(file).baseline; } catch (e) { fail(`unreadable: ${e.message}`); }
  if (baseline === undefined || baseline === null) fail('missing');
  if (typeof baseline !== 'string' || !/^[0-9a-f]{40}$/.test(baseline)) fail('not a 40-character hex value');
  const type = spawnHidden('git', ['cat-file', '-t', baseline], { encoding: 'utf8' });
  if (type.status !== 0 || type.stdout.trim() !== 'commit') fail('not a commit in this repository');
  return baseline;
}

// A build may only add its own work on the run's start commit, the claim baseline. The start commit comes from the
// run's own provenance.json, not from origin: an implementer's push moves origin's task branch, and must not fail
// this check. hb run sets HB_INTEGRATION_BRANCH from the task's integration field (main when empty); a node never sets it.
function commits(outDir) {
  if (!outDir) die('usage: commits <run artifacts folder>');
  const start = startCommit(outDir);
  const short = start.slice(0, 7);
  const git = (...a) => spawnHidden('git', ['rev-list', ...a], { encoding: 'utf8' });
  const ancestor = spawnHidden('git', ['merge-base', '--is-ancestor', start, 'HEAD'], { encoding: 'utf8' });
  if (ancestor.status === 1) die(`the run's start commit ${short} is no longer on this branch: the branch was reset or rewritten during the run. Keep the run's commits on top of that commit. ${DURING}`);
  if (ancestor.status !== 0) die(`cannot compare this branch with ${short}: ${ancestor.stderr.trim()}`);
  const res = git('--count', `${start}..HEAD`);
  if (res.status !== 0) die(`cannot compare with ${short}: ${res.stderr.trim()}`);
  const count = res.stdout.trim();
  if (Number(count) === 0) die(`no commits on this branch since the run started at ${short}`);
  const integration = (process.env.HB_INTEGRATION_BRANCH ?? '').trim();
  if (!integration) die("HB_INTEGRATION_BRANCH is not set: start the run through hb run harness-task --task <ID> --as <actor>, or set it to the task's integration branch");
  const ref = `origin/${integration}`;
  if (spawnHidden('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' }).status !== 0) {
    die(`cannot resolve ${ref}: push that branch or correct the task's integration field, then run again`);
  }
  const list = (...a) => {
    const r = git(...a);
    if (r.status !== 0) die(`cannot read this branch against ${short}: ${r.stderr.trim()}`);
    return r.stdout.trim().split('\n').filter(Boolean);
  };
  const sha = (c) => c.slice(0, 7);
  const merges = list('--merges', `${start}..HEAD`);
  if (merges.length) die(`this branch holds merge commit ${sha(merges[0])} since ${short}: another branch's commit came into this branch. ${DURING}`);
  const theirs = new Set(list(ref, '--not', start));
  const shared = list('HEAD', '--not', start).find((c) => theirs.has(c));
  if (shared) die(`this branch holds another branch's commit ${sha(shared)} from ${ref} beyond ${short}. ${DURING}`);
  // A cherry-picked commit has a new hash, so reachability misses it; git cherry finds the same patch. The start
  // commit limits the comparison to the run's own commits, so a commit made before the run is not compared.
  const cherry = spawnHidden('git', ['cherry', '-v', ref, 'HEAD', start], { encoding: 'utf8' });
  if (cherry.status !== 0) die(`cannot compare this branch with ${ref}: ${cherry.stderr.trim()}`);
  const copied = cherry.stdout.split('\n').find((l) => l.startsWith('- '));
  if (copied) die(`this branch holds ${sha(copied.split(/\s+/)[1])}, whose patch is already on ${ref}. ${DURING}`);
  console.log(`${count} commit(s) since the run started at ${short}`);
}

function provenance(outDir, runId, workflow, task) {
  const git = (...a) => spawnHidden('git', a, { encoding: 'utf8' }).stdout.trim();
  const identity = readJson(`${SHARED}/identity.json`);
  const active = readJson('.harness/active.json');
  if (active.release !== identity.release || active.lockFingerprint !== identity.lockFingerprint) die('active release does not match workflow identity');
  const record = {
    run: runId, workflow, task, baseline: git('rev-parse', 'HEAD'), branch: git('branch', '--show-current'),
    release: identity.release, lockFingerprint: identity.lockFingerprint, builder: active.builder,
    workflowDigest: hashFile(path.join('.archon/workflows/harness', workflow, `${workflow}.yaml`)),
    provider: identity.provider, requestedModel: identity.model, effort: identity.effort,
    node: process.version, startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDir, 'provenance.json'), JSON.stringify(record, null, 2));
  console.log(JSON.stringify({ release: record.release, baseline: record.baseline }));
}

const git = (...a) => spawnHidden('git', a, { encoding: 'utf8' });
const stdin = () => fs.readFileSync(0, 'utf8');
const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`); };
const MATERIAL = new Set(['blocker', 'should']);
// SIZE, SPLIT and GROWTH are the gate's own findings; one a model writes with these ids is dropped.
const GATE_FINDINGS = new Set(['SIZE', 'SPLIT', 'GROWTH']);
const notGate = (findings) => (findings ?? []).filter((f) => !GATE_FINDINGS.has(f.id));
// Raw bytes, no line-ending conversion: the host compares this with the hash it computes from the same file.
const hash32 = (f) => sha256(fs.readFileSync(f)).slice(0, 32);

// A round save must come from the workflow's own bash node for that round; Archon sets both variables for every node.
function roundCall(node, raw) {
  const run = process.env.WORKFLOW_ID;
  if (!run) die('caller: WORKFLOW_ID is not set');
  if (!process.env.ARCHON_NODE_EXECUTION) die('caller: ARCHON_NODE_EXECUTION is not set');
  let caller;
  try { caller = JSON.parse(process.env.ARCHON_NODE_EXECUTION); } catch { die('caller: ARCHON_NODE_EXECUTION is not JSON'); }
  if (caller?.runId !== run) die(`caller: run ${caller?.runId} is not ${run}`);
  if (!/^[1-9]\d*$/.test(raw ?? '')) die(`round: ${raw ?? 'missing'} is not a positive integer`);
  const n = Number(raw);
  if (caller.path !== `${node}-r${n}`) die(`caller: node ${caller.path} is not ${node}-r${n}`);
  return n;
}

function currentRound(outDir, n) {
  const file = path.join(outDir, 'round/round.json');
  if (!fs.existsSync(file)) die(`round: no round/round.json for round ${n}`);
  const round = readJson(file);
  if (round.n !== n) die(`round: round/round.json is round ${round.n}, not ${n}`);
  return round;
}

// The run's own baseline, recorded by the provenance node; Archon has no variable for it.
function untouched(outDir) {
  const { baseline } = readJson(path.join(outDir, 'provenance.json'));
  const res = git('diff', '--quiet', baseline, 'HEAD', '--', 'backlog');
  if (res.status !== 0) die(`this run changed backlog/ since ${baseline}; the backlog is written only by the task script on the host`);
  console.log('backlog untouched');
}

const page = (n) => String(n).padStart(2, '0');
const SEVERITIES = new Set(['blocker', 'should', 'nit']);
const oneLine = (s) => String(s).replace(/\r?\n/g, '\\n');
const roundFile = (outDir, dir, n) => path.join(outDir, dir, `${page(n)}.json`);

// A receipt of round n is well formed when it names that round, carries the named string fields and, when asked,
// a known verdict and findings that each carry an id, a severity and text. Returns null or a reason.
function receiptProblem(data, n, { strings = ['head', 'tree'], verdict, findings = false } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'is not an object';
  if (data.n !== n) return `names round ${data.n}, not ${n}`;
  for (const k of strings) if (typeof data[k] !== 'string') return `has no string ${k}`;
  if (verdict && !verdict.includes(data.verdict)) return `says ${data.verdict}, not ${verdict.join(' or ')}`;
  if (!findings) return null;
  if (!Array.isArray(data.findings)) return 'has no findings array';
  for (const f of data.findings) {
    if (!f || typeof f !== 'object' || typeof f.id !== 'string' || !SEVERITIES.has(f.severity) || typeof f.text !== 'string') return 'has a malformed finding';
  }
  return null;
}

// A name that is not a full commit id is refused, so HEAD and other names cannot stand in for the reviewed commit.
function commitOf(head) {
  const res = git('rev-parse', '--verify', `${head}^{commit}`);
  return res.status === 0 && res.stdout.trim() === head ? head : null;
}

function head(outDir, raw) {
  const n = roundCall('review-head', raw);
  const file = roundFile(outDir, 'review-heads', n);
  if (fs.existsSync(file)) die(`round: review head ${n} is already saved`);
  writeJson(file, { n, head: git('rev-parse', 'HEAD').stdout.trim(), tree: git('rev-parse', 'HEAD^{tree}').stdout.trim() });
}

function saveReview(outDir, raw) {
  const n = roundCall('save-review', raw);
  const file = (k) => roundFile(outDir, 'reviews', k);
  if (fs.existsSync(file(n))) die(`round: review ${n} is already saved`);
  if (n > 1 && !fs.existsSync(file(n - 1))) die(`round: review ${n - 1} is not saved`);
  const headFile = roundFile(outDir, 'review-heads', n);
  if (!fs.existsSync(headFile)) die(`round: review head ${n} is not captured`);
  const captured = readJson(headFile);
  const problem = receiptProblem(captured, n);
  if (problem) die(`round: review-heads/${page(n)}.json ${problem}`);
  const now = git('rev-parse', 'HEAD').stdout.trim();
  const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
  if (captured.head !== now || captured.tree !== tree) die(`round: review head ${n} was captured at ${captured.head}, but HEAD is ${now}`);
  const out = JSON.parse(stdin());
  const review = { n, head: now, tree, verdict: out.verdict, findings: out.findings ?? [] };
  const bad = receiptProblem(review, n, { verdict: ['approve', 'changes'], findings: true });
  if (bad) die(`round: the review output ${bad}`);
  writeJson(file(n), review);
  console.log(`review ${n}: ${review.verdict}, ${review.findings.length} finding(s)`);
}

// Fails when this round's fix left HEAD where the review saw it; the findings and the summary stay in stderr's tail.
function fixed(outDir, raw) {
  const n = roundCall('fix-check', raw);
  const receipt = roundFile(outDir, 'fixes', n);
  fs.rmSync(receipt, { force: true });
  const reviewFile = roundFile(outDir, 'reviews', n);
  if (!fs.existsSync(reviewFile)) die(`round: review ${n} is not saved`);
  let review;
  try { review = readJson(reviewFile); } catch (e) { die(`round: reviews/${page(n)}.json is not readable: ${e.message}`); }
  const problem = receiptProblem(review, n, { verdict: ['changes'], findings: true });
  if (problem) die(`round: reviews/${page(n)}.json ${problem}`);
  if (!commitOf(review.head)) die(`round: reviews/${page(n)}.json head ${review.head} is not a commit`);
  const now = git('rev-parse', 'HEAD').stdout.trim();
  if (now === review.head) {
    for (const f of review.findings) console.error(`${oneLine(f.id)} ${f.severity}: ${oneLine(f.text)}`);
    die(`round ${n}: fix-r${n} committed nothing; HEAD is still ${review.head}; findings in reviews/${page(n)}.json`);
  }
  writeJson(receipt, { n, reviewed: review.head, head: now, tree: git('rev-parse', 'HEAD^{tree}').stdout.trim() });
  console.log(`round ${n}: fix moved HEAD from ${review.head} to ${now}`);
}

// Every round's evidence must agree, and a fix must have moved HEAD; an unreadable or malformed file fails closed.
function roundsOk(outDir) {
  const nums = (dir) => {
    const p = path.join(outDir, dir);
    return fs.existsSync(p) ? fs.readdirSync(p).filter((f) => /^\d{2,}\.json$/.test(f)).map((f) => Number(f.slice(0, f.indexOf('.')))) : [];
  };
  const reviews = nums('reviews');
  const max = Math.max(0, ...reviews, ...nums('review-heads'));
  const latest = Math.max(0, ...reviews);
  const now = git('rev-parse', 'HEAD').stdout.trim();
  const failRound = (n, review, reason) => {
    if (Array.isArray(review?.findings)) for (const f of review.findings) {
      if (f && typeof f.id === 'string' && SEVERITIES.has(f.severity) && typeof f.text === 'string') console.error(`${oneLine(f.id)} ${f.severity}: ${oneLine(f.text)}`);
    }
    die(`round ${n} failed: ${reason}`);
  };
  const read = (dir, n, opts, review, onOk) => {
    const rel = `${dir}/${page(n)}.json`;
    let data;
    try { data = readJson(path.join(outDir, dir, `${page(n)}.json`)); } catch (e) { failRound(n, review, `${rel} is not readable: ${e.message}`); }
    const problem = receiptProblem(data, n, opts);
    if (problem) failRound(n, dir === 'reviews' ? data : review, `${rel} ${problem}`);
    return onOk(data);
  };
  for (let n = 1; n <= max; n++) {
    const hasReview = reviews.includes(n);
    const hasHead = nums('review-heads').includes(n);
    if (!hasReview && !hasHead) failRound(n, null, `no review or captured head for round ${n}`);
    const review = hasReview ? read('reviews', n, { verdict: ['approve', 'changes'], findings: true }, null, (d) => d) : null;
    const captured = hasHead ? read('review-heads', n, {}, review, (d) => d) : null;
    if (!captured) failRound(n, review, `reviews/${page(n)}.json has no review-heads/${page(n)}.json`);
    if (!review) failRound(n, null, `review-heads/${page(n)}.json has no reviews/${page(n)}.json`);
    if (captured.head !== review.head || captured.tree !== review.tree) failRound(n, review, `review-heads/${page(n)}.json does not match reviews/${page(n)}.json`);
    if (review.verdict !== 'changes') continue;
    if (!nums('fixes').includes(n)) failRound(n, review, `review ${n} says changes but fixes/${page(n)}.json is missing`);
    const fix = read('fixes', n, { strings: ['reviewed', 'head', 'tree'] }, review, (d) => d);
    if (fix.reviewed !== review.head) failRound(n, review, `fixes/${page(n)}.json was made from ${fix.reviewed}, not review head ${review.head}`);
    if (fix.head === fix.reviewed) failRound(n, review, `fixes/${page(n)}.json did not move HEAD from ${fix.reviewed}`);
    if (n === latest && fix.head !== now) failRound(n, review, `fixes/${page(n)}.json head ${fix.head} is not the current HEAD ${now}`);
  }
}

// Quiet exit code for until_bash: the latest review approved the current HEAD.
function approved(outDir) {
  const dir = path.join(outDir, 'reviews');
  const last = fs.existsSync(dir) ? fs.readdirSync(dir).sort().pop() : null;
  if (!last) process.exit(1);
  const r = readJson(path.join(dir, last));
  const now = git('rev-parse', 'HEAD').stdout.trim();
  if (r.verdict !== 'approve' || r.head !== now) process.exit(1);
  console.log(`review ${r.n} approved ${now}`);
}

const refLock = () => import(pathToFileURL(path.resolve('.harness/bin/lib/ref-lock.mjs')).href);
// A fetch that loses a ref-lock race with another git process in this repository is tried again, as hb task does.
async function fetchRefs(fail, refspec) {
  const { isLockRace, lockRetry, LOCK_ATTEMPTS } = await refLock();
  const res = lockRetry(() => { const r = git('fetch', '-q', 'origin', refspec); return { ok: r.status === 0, err: (r.stderr ?? '').trim() }; });
  if (!res.ok) die(isLockRace(res.err) ? `${fail} after ${LOCK_ATTEMPTS} attempts: ${res.err}` : `${fail}: ${res.err}`);
}

async function loadTask(outDir, args) {
  const id = String(args).trim().split(/\s+/)[0];
  if (!id) die('message must start with the task id');
  await fetchRefs('cannot fetch the ledger', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
  const res = spawnHidden(process.execPath, ['.harness/bin/task.mjs', 'show', id, '--ref', 'origin/hb/backlog', '--json'], { encoding: 'utf8' });
  if (res.status !== 0) die(`cannot load ${id}: ${res.stderr.trim()}`);
  fs.writeFileSync(path.join(outDir, 'task.json'), res.stdout);
  const task = JSON.parse(res.stdout);
  console.log(`${id} version ${task.version.slice(0, 12)} at ledger ${task.ledger.slice(0, 12)}`);
}

const format = () => import(pathToFileURL(path.resolve('.harness/bin/lib/format.mjs')).href);
const byNumber = (a, b) => parseInt(a, 10) - parseInt(b, 10) || (a < b ? -1 : 1);
const draftNames = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort(byNumber) : []);
// The split drafts 1.md..m.md in order, each by its raw-byte hash; the host recomputes it from rounds/<n>/split/.
const splitHash = (dir, names) => sha256(names.map((f) => `${f}\0${hash32(path.join(dir, f))}\n`).join('')).slice(0, 32);

// The run-text budget load-task recorded with the task.
function budgetOf(outDir) {
  const budget = readJson(path.join(outDir, 'task.json')).size?.budget;
  if (!Number.isInteger(budget) || budget <= 0) die('task.json has no size budget');
  return budget;
}

// The run-text size and size class of round n's proposal and of each of its split drafts.
async function roundSizes(outDir, n) {
  const maxRunChars = budgetOf(outDir);
  const { parseTask, taskVersion, taskSize } = await format();
  const dir = path.join(outDir, 'rounds', String(n));
  const files = [['proposal.md', 'proposal'], ...draftNames(path.join(dir, 'split')).map((f) => [`split/${f}`, `split ${parseInt(f, 10)}`])];
  return files.map(([name, label]) => {
    const p = parseTask(fs.readFileSync(path.join(dir, name), 'utf8'));
    return { name, label, size: taskSize({ id: p.meta.id, version: taskVersion(p), title: p.meta.title, meta: p.meta, sections: p.sections, paths: p.meta.paths, integration: p.meta.integration }, { maxRunChars }) };
  });
}

// Each round starts when a proposal passes the format check; reviews of that round attach to it.
async function proposal(outDir, raw) {
  const n = roundCall('check-proposal', raw);
  const { parseTask, taskVersion, proposalProblems } = await format();
  const task = readJson(path.join(outDir, 'task.json'));
  budgetOf(outDir);
  const file = path.join(outDir, 'proposal.md');
  if (!fs.existsSync(file)) die('the drafter wrote no proposal.md');
  const text = fs.readFileSync(file, 'utf8');
  let parsed;
  try { parsed = parseTask(text); } catch (e) { die(`proposal.md is not a task file: ${e.message}`); }
  if (parsed.meta.id !== task.id) die(`proposal.md has id ${parsed.meta.id}, expected ${task.id}`);
  if (parsed.meta.po !== task.meta.po || parsed.meta.owner !== task.meta.owner) die('the proposal must keep the task\'s po and owner');
  // A proposal that would lose text when read back is refused before anything is written.
  const problems = proposalProblems(text);
  if (problems.length) die(`proposal.md refused: ${problems.join('; ')}`);
  // Split drafts are the children of a task too large to fit its budget: split/1.md, split/2.md, ...
  const split = path.join(outDir, 'split');
  const drafts = draftNames(split);
  drafts.forEach((f, i) => {
    if (f !== `${i + 1}.md` || !fs.statSync(path.join(split, f)).isFile()) die(`split/${f}: drafts are files named 1.md, 2.md, ... without gaps, and ${i + 1}.md is not there`);
    let child;
    try { child = parseTask(fs.readFileSync(path.join(split, f), 'utf8')); } catch (e) { die(`split/${f}: not a task file: ${e.message}`); }
    if (child.meta.id !== `${task.id}.${i + 1}`) die(`split/${f}: id ${child.meta.id}, expected ${task.id}.${i + 1}`);
    if (child.meta.po !== task.meta.po || child.meta.owner !== task.meta.owner) die(`split/${f}: a draft must keep the task's po and owner`);
  });
  const rounds = path.join(outDir, 'rounds');
  const dir = path.join(rounds, String(n));
  if (fs.existsSync(path.join(dir, 'round.json'))) die(`round: round ${n} is already saved`);
  if (n > 1 && !fs.existsSync(path.join(rounds, String(n - 1), 'round.json'))) die(`round: round ${n - 1} is not saved`);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, 'proposal.md'));
  // The drafts belong to this round only; a later round has drafts only if its drafter writes them again.
  fs.rmSync(path.join(dir, 'split'), { recursive: true, force: true });
  if (drafts.length) fs.renameSync(split, path.join(dir, 'split'));
  else fs.rmSync(split, { recursive: true, force: true });
  fs.rmSync(path.join(outDir, 'round'), { recursive: true, force: true });
  writeJson(path.join(outDir, 'round/round.json'), { n, version: taskVersion(parsed) });
  writeJson(path.join(dir, 'round.json'), { n, version: taskVersion(parsed) });
  // The host reads the first two lines from Archon's 200-character output preview; the size lines may be cut off.
  console.log(`round ${n}: proposal version ${taskVersion(parsed)} sha256 ${hash32(path.join(dir, 'proposal.md'))}`);
  if (drafts.length) console.log(`round ${n}: split ${drafts.length} sha256 ${splitHash(path.join(dir, 'split'), drafts)}`);
  for (const { label, size } of await roundSizes(outDir, n)) console.log(`round ${n}: ${label} size ${size.chars} of ${size.budget} characters, class ${size.class}`);
}

function saveGrill(outDir, node, raw) {
  const round = currentRound(outDir, roundCall('save-grills', raw));
  const out = JSON.parse(stdin());
  const data = { node, round: round.n, version: round.version, findings: notGate(out.findings) };
  const saved = path.join(outDir, 'rounds', String(round.n), `${node}.json`);
  writeJson(path.join(outDir, 'round', `${node}.json`), data);
  writeJson(saved, data);
  console.log(`${node} round ${round.n} sha256 ${hash32(saved)}`);
}

async function saveSynthesis(outDir, raw) {
  const round = currentRound(outDir, roundCall('save-synthesis', raw));
  const out = JSON.parse(stdin());
  const data = { round: round.n, version: round.version, findings: notGate(out.findings) };
  const sizes = await roundSizes(outDir, round.n);
  const over = sizes.filter((x) => x.size.over);
  if (over.length) {
    const files = over.map(({ name, size }) => `${name} is ${size.chars} characters, over the budget of ${size.budget}; largest sections: ${size.largest.map((s) => `${s.section} ${s.chars}`).join(', ')}`);
    data.findings.push({ id: 'SIZE', severity: 'blocker', text: `${files.join('. ')}. Tighten or replace text, or split the task.` });
  }
  // Nits: the proposal is XL by the size classes, or it grew past 1.5 times the size the task started from. Round 1
  // of a stub has no growth, because its baseline is its own proposal.
  const { size: proposal } = sizes[0];
  if (proposal.class === 'XL') {
    data.findings.push({ id: 'SPLIT', severity: 'nit', text: `proposal.md is XL: ${proposal.chars} characters, ${proposal.criteria} criteria, ${proposal.steps} plan steps, ${proposal.paths} paths; consider splitting` });
  }
  const task = readJson(path.join(outDir, 'task.json'));
  const { NORMATIVE_SECTIONS, SECTIONS } = await format();
  const complete = NORMATIVE_SECTIONS.every((k) => (SECTIONS[k].list ? task.sections[k].length > 0 : !!task.sections[k]));
  const [base, from] = complete ? [task.size.chars, 'the task'] : [(await roundSizes(outDir, 1))[0].size.chars, 'the round 1 proposal'];
  if (2 * proposal.chars > 3 * base) {
    data.findings.push({ id: 'GROWTH', severity: 'nit', text: `proposal.md is ${proposal.chars} characters, ${(proposal.chars / base).toFixed(1)} times ${from} of ${base} characters; the grooming grew the task` });
  }
  writeJson(path.join(outDir, 'synthesis.json'), data);
  writeJson(path.join(outDir, 'rounds', String(round.n), 'synthesis.json'), data);
  const material = data.findings.filter((f) => MATERIAL.has(f.severity)).length;
  console.log(`round ${round.n}: ${material} material finding(s)`);
}

// Quiet exit code for until_bash: the latest round's reviewers and synthesis left nothing material,
// and its proposal and split drafts fit the budget. Size is decided from the round's own files, never a saved SIZE finding.
async function settled(outDir) {
  const file = path.join(outDir, 'synthesis.json');
  if (!fs.existsSync(file)) process.exit(1);
  const s = readJson(file);
  const round = readJson(path.join(outDir, 'round/round.json'));
  const grills = ['grill-structure', 'grill-risk'].map((n) => readJson(path.join(outDir, 'round', `${n}.json`)));
  const material = [s, ...grills].flatMap((x) => x.findings).filter((f) => MATERIAL.has(f.severity) && !GATE_FINDINGS.has(f.id));
  if (s.round !== round.n || material.length) process.exit(1);
  if ((await roundSizes(outDir, round.n)).some((x) => x.size.over)) process.exit(1);
  console.log(`round ${round.n} settled`);
}

const adjudicate = () => import(pathToFileURL(path.resolve('.harness/bin/lib/adjudicate.mjs')).href);

// Snapshots the open material findings for "<id> <subject>" and copies each source receipt, checking its hash.
async function loadFindings(outDir, args) {
  const [id, subject] = String(args).trim().split(/\s+/);
  if (!id || !subject) die('message must be "<task id> <task|code>"');
  await fetchRefs('cannot fetch', '+refs/heads/*:refs/remotes/origin/*');
  const res = spawnHidden(process.execPath, ['.harness/bin/task.mjs', 'findings', id, '--subject', subject, '--ref', 'origin/hb/backlog', '--json'], { encoding: 'utf8' });
  if (res.status !== 0) die(`cannot load findings for ${id}: ${res.stderr.trim()}`);
  const selection = JSON.parse(res.stdout);
  if (selection.condition === 'PAUSED') die(`${id} is paused`);
  if (!selection.findings.length) die(`${id} has no open material ${subject} findings`);
  for (const receipt of new Set(selection.findings.map((f) => f.receipt))) {
    const blob = spawnHidden('git', ['cat-file', 'blob', `${selection.ledger}:${receipt}`], { maxBuffer: 1 << 28 });
    if (blob.status !== 0) die(`source receipt ${receipt} is unavailable at ledger ${selection.ledger}`);
    if (sha256(blob.stdout) !== selection.findings.find((f) => f.receipt === receipt).hash) die(`source receipt ${receipt} does not match its hash`);
    fs.mkdirSync(path.dirname(path.join(outDir, 'evidence', receipt)), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'evidence', receipt), blob.stdout);
  }
  // Code findings are judged at the head they describe, so each head must be readable here.
  for (const h of new Set(selection.findings.map((f) => f.head).filter(Boolean))) if (git('cat-file', '-e', `${h}^{commit}`).status !== 0) die(`reviewed head ${h} is not available`);
  writeJson(path.join(outDir, 'selection.json'), selection);
  const show = spawnHidden(process.execPath, ['.harness/bin/task.mjs', 'show', id, '--ref', selection.ledger, '--json'], { encoding: 'utf8' });
  if (show.status !== 0) die(`cannot load ${id}: ${show.stderr.trim()}`);
  fs.writeFileSync(path.join(outDir, 'evidence', 'task.json'), show.stdout);
  // The task file itself, byte for byte, so the proposer can read and cite it as evidence/<file>.
  const { file } = JSON.parse(show.stdout);
  const taskBlob = spawnHidden('git', ['cat-file', 'blob', `${selection.ledger}:${file}`], { maxBuffer: 1 << 28 });
  if (taskBlob.status !== 0) die(`task file ${file} is unavailable at ledger ${selection.ledger}`);
  fs.mkdirSync(path.dirname(path.join(outDir, 'evidence', file)), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'evidence', file), taskBlob.stdout);
  console.log(`${id} ${subject}: ${selection.findings.length} open material finding(s) at ledger ${selection.ledger.slice(0, 12)}`);
}

async function checkAdjudication(outDir, bytes) {
  const { checkProposal, evidenceProblems } = await adjudicate();
  const selection = readJson(path.join(outDir, 'selection.json'));
  const { run } = readJson(path.join(outDir, 'provenance.json'));
  const { proposal, digest, problems } = checkProposal(bytes, { run, task: selection.id, subject: selection.subject, taskVersion: selection.taskVersion, selection: selection.findings });
  if (proposal && !problems.length) problems.push(...evidenceProblems(proposal, { artifacts: outDir, repo: '.' }));
  if (problems.length) die(`proposal refused: ${problems.join('; ')}`);
  return digest;
}

// Turns the proposer's output into proposal.json; nothing is written unless every check passes.
async function saveAdjudication(outDir) {
  const { buildProposal } = await adjudicate();
  const file = path.join(outDir, 'proposal.json');
  fs.rmSync(file, { force: true });
  let output;
  try { output = JSON.parse(stdin()); } catch (e) { die(`the proposer output is not JSON: ${e.message}`); }
  const bytes = buildProposal(readJson(path.join(outDir, 'selection.json')), output, readJson(path.join(outDir, 'provenance.json')).run);
  const digest = await checkAdjudication(outDir, bytes);
  fs.writeFileSync(file, bytes);
  console.log(`proposal sha256 ${digest}`);
}

async function finalAdjudication(outDir) {
  const file = path.join(outDir, 'proposal.json');
  if (!fs.existsSync(file)) die('no proposal.json');
  console.log(`proposal sha256 ${await checkAdjudication(outDir, fs.readFileSync(file))}`);
}

const jev = () => import(pathToFileURL(path.resolve('.harness/bin/lib/jev.mjs')).href);

// The optional Jev path of harness-adjudicate. It answers `jev` only with a converted proposal that the
// same save-adjudication checks accept; every other outcome answers `agent`, records its cause and never
// fails the run. Gates and receipts never read jev/; only this node and the run's route line do.
async function jevStep(outDir) {
  const dir = path.join(outDir, 'jev');
  fs.rmSync(dir, { recursive: true, force: true });
  // `requests` is read from progress, so every path, including an exception after a call, records the calls started.
  const progress = { requests: 0 };
  const route = (data) => writeJson(path.join(dir, 'route.json'), { ...data, requests: progress.requests });
  const fallback = (cause) => {
    console.error(`jev: ${cause}`);
    route({ route: 'agent', cause });
    console.log('agent');
  };
  try {
    const J = await jev();
    const selection = readJson(path.join(outDir, 'selection.json'));
    const taskFile = readJson(path.join(outDir, 'evidence/task.json')).file;
    const task = { ref: `evidence/${taskFile}`, text: fs.readFileSync(path.join(outDir, 'evidence', taskFile), 'utf8') };
    const receipts = new Map();
    for (const f of selection.findings) if (!receipts.has(f.receipt)) receipts.set(f.receipt, fs.readFileSync(path.join(outDir, 'evidence', f.receipt), 'utf8'));
    const input = selection.findings.map((f) => {
      const cites = [task, { ref: `evidence/${f.receipt}`, text: receipts.get(f.receipt) }];
      if (selection.subject === 'code') {
        const files = J.codeFilesAt('.', f.head, f.text);
        if (!files.length) throw Object.assign(new Error(`code finding ${f.finding} names no file at its head`), { fallback: true });
        for (const x of files) cites.push({ ref: `${f.head}:${x.path}`, text: x.text });
      }
      return { receipt: f.receipt, finding: f.finding, severity: f.severity, text: f.text, cites };
    });
    const outcome = await J.askAdjudicationAsync({ task, findings: input, dir, env: process.env, stopOnReview: true, progress, track: (c) => { running = c; runningGrace = JEV_GRACE; } });
    // A stop ends the launcher and exits the gate; nothing is written after it.
    if (stopped) return;
    if (!outcome.ok) return fallback(outcome.cause);
    const run = readJson(path.join(outDir, 'provenance.json')).run;
    const { buildProposal, checkProposal, evidenceProblems } = await adjudicate();
    const bytes = buildProposal(selection, J.toProposalOutput(input, outcome.decisions, { model: outcome.model }), run);
    const { proposal, problems } = checkProposal(bytes, { run, task: selection.id, subject: selection.subject, taskVersion: selection.taskVersion, selection: selection.findings });
    if (proposal && !problems.length) problems.push(...evidenceProblems(proposal, { artifacts: outDir, repo: '.' }));
    if (problems.length) return fallback(`the Jev proposal failed the proposal checks: ${problems.join('; ')}`);
    fs.writeFileSync(path.join(dir, 'output.json'), bytes);
    route({ route: 'jev', model: outcome.model });
    console.log('jev');
  } catch (e) {
    fallback(e.fallback ? e.message : `Jev step failed: ${e.message}`);
  }
}

// The Jev step, with the stop handlers in place while its launcher runs (DH-154).
async function jevAdjudicate(outDir) {
  const release = stoppable();
  try { await jevStep(outDir); } finally { release(); }
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'verify') verify(...args);
else if (cmd === 'checks') await checks(...args);
else if (cmd === 'commits') commits(...args);
else if (cmd === 'provenance') provenance(...args);
else if (cmd === 'untouched') untouched(...args);
else if (cmd === 'head') head(...args);
else if (cmd === 'save-review') saveReview(...args);
else if (cmd === 'fixed') fixed(...args);
else if (cmd === 'rounds-ok') roundsOk(...args);
else if (cmd === 'approved') approved(...args);
else if (cmd === 'load-task') await loadTask(args[0], args.slice(1).join(' '));
else if (cmd === 'proposal') await proposal(...args);
else if (cmd === 'save-grill') saveGrill(...args);
else if (cmd === 'save-synthesis') await saveSynthesis(...args);
else if (cmd === 'settled') await settled(...args);
else if (cmd === 'load-findings') await loadFindings(args[0], args.slice(1).join(' '));
else if (cmd === 'save-adjudication') await saveAdjudication(...args);
else if (cmd === 'check-adjudication') await finalAdjudication(...args);
else if (cmd === 'jev-adjudicate') await jevAdjudicate(...args);
else if (cmd === 'affected') affectedPreview(args[0]);
else die(`unknown command ${cmd}`);
