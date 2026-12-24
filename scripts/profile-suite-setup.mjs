// Counts the setup processes a sample of the suite's test files starts (DH-2293): git processes by subcommand and Node
// processes by the script they run, per test file and in total, with each file's test, pass and fail counts, its summed
// top-level test time and the load average at the start and end of its batch.
//   node scripts/profile-suite-setup.mjs [--files <file>... | --files-from <earlier output.json>] [--out <file.json>]
// Without --files the sample is every 20th file of the sorted list the whole suite runs. The files run through
// test/run-suite.mjs in batches of at most MAX_NAMED, never with HB_ALLOW_FULL_SUITE; the runner's own output goes to
// stderr and the JSON to --out or stdout. The exit code is 0 when every batch ran, whatever its tests did.
//
// POSIX uses a temporary PATH shim. Windows counts direct Git launches from instrumented Node processes,
// including explicit paths to the selected git.exe. Shell and non-Node descendants can bypass those hooks.
// NODE_OPTIONS loads this counter and the reporter. HB_TEST_SETUP_FILE links descendants to their test file.
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread } from 'node:worker_threads';

const LOG = 'HB_TEST_SETUP_LOG';
const GIT = 'HB_TEST_SETUP_GIT';
const FILE = 'HB_TEST_SETUP_FILE';
const SELF = fileURLToPath(import.meta.url);
// Resolved, because Node resolves links in import.meta.url but not in argv[1]; built-ins only, because every counted process loads this file.
const isMain = (() => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF); } catch { return false; } })();
const ROOT = path.resolve(path.dirname(SELF), '..');
const MARK = '# hb-suite-setup-file ';
const EVERY = 20;
// test/run-suite.mjs MAX_NAMED: a model step's runner refuses a longer list as the whole suite again.
const BATCH = 12;
const USAGE = 'usage: node scripts/profile-suite-setup.mjs [--files <file>... | --files-from <output.json>] [--out <file.json>]';

const counted = (env, shimDir) => {
  const missing = [];
  if (!env[LOG]) return ['git', 'node'];
  if (process.platform !== 'win32' && !String(env.PATH ?? '').split(path.delimiter).includes(shimDir)) missing.push('git');
  if (!String(env.NODE_OPTIONS ?? '').includes(import.meta.url)) missing.push('node');
  if (process.platform === 'win32' && (missing.length || !env[GIT])) missing.unshift('git');
  return missing;
};

// ---- Counter: runs in every Node process that loads this file through NODE_OPTIONS while the log folder is set.
function count(log) {
  const file = process.env[FILE];
  // A test file's own process: node --test starts it with NODE_TEST_CONTEXT and the file as its script.
  if (!file && process.env.NODE_TEST_CONTEXT && process.argv[1]) process.env[FILE] = path.resolve(process.argv[1]);
  const script = process.execArgv.includes('--test') ? '(node --test)'
    : process.execArgv.some((a) => a === '-e' || a === '--eval' || a.startsWith('--eval=')) || !process.argv[1] ? '(eval)'
      : path.resolve(process.argv[1]);
  fs.appendFileSync(path.join(log, 'node.log'), `${JSON.stringify({ file: process.env[FILE] ?? null, script })}\n`);
  const shimDir = path.join(log, 'bin');
  const note = (command, env) => {
    const missing = counted(env, shimDir);
    if (missing.length) fs.appendFileSync(path.join(log, 'uncounted.log'), `${JSON.stringify({ file: process.env[FILE] ?? null, command: path.basename(String(command)), missing })}\n`);
  };
  const git = process.platform === 'win32' && process.env[GIT];
  const started = (command, args, options, env) => {
    if (env) note(command, env);
    if (!git || options?.shell || !isWindowsGit(git, command, env ?? process.env, options?.cwd)) return;
    fs.appendFileSync(path.join(log, 'git.log'), `${process.env[FILE] ?? '-'}\t${gitSubcommand(args)}\n`);
  };
  // Async starts have the final executable, argv (including argv[0]) and environment here.
  const proto = cp.ChildProcess.prototype;
  const spawnChild = proto.spawn;
  proto.spawn = function spawn(options) {
    const result = spawnChild.call(this, options);
    if (this.pid && Array.isArray(options.envPairs)) {
      const env = Object.fromEntries(options.envPairs.map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]));
      started(options.file, options.args.slice(1), options, env);
    }
    return result;
  };
  for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
    const original = cp[name];
    const wrapped = function (command, ...rest) {
      const options = rest.find((a) => a && typeof a === 'object' && !Array.isArray(a));
      const record = () => {
        if (name === 'execSync') {
          if (options?.env) note(options.shell || (process.platform === 'win32' ? 'cmd.exe' : 'sh'), options.env);
        } else started(command, Array.isArray(rest[0]) ? rest[0] : [], options, options?.env);
      };
      let result;
      try { result = original.call(this, command, ...rest); }
      catch (error) {
        if (error.pid) record(); // execFileSync also throws for a launched program with a nonzero exit.
        throw error;
      }
      if (name !== 'spawnSync' || result.pid) record();
      return result;
    };
    Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original));
    cp[name] = wrapped;
  }
  syncBuiltinESMExports();
}

if (isMainThread && process.env[LOG] && !isMain) count(process.env[LOG]);

// ---- Reporter: one MARK line per test file with its counts, read back from the runner's stdout.
export default async function* report(source) {
  const files = new Map();
  for await (const { type, data } of source) {
    if ((type !== 'test:pass' && type !== 'test:fail') || !data.file) continue;
    const f = files.get(data.file) ?? { tests: 0, pass: 0, fail: 0, ms: 0, failures: [] };
    files.set(data.file, f);
    if (data.nesting === 0) f.ms += data.details?.duration_ms ?? 0;
    if (data.details?.type === 'suite') continue;
    f.tests++;
    if (type === 'test:pass') f.pass++;
    else { f.fail++; f.failures.push(data.name); }
  }
  for (const [file, f] of files) yield `${MARK}${JSON.stringify({ file, ...f, ms: Math.round(f.ms) })}\n`;
}

// ---- Profiler.
// A script inside the checkout by its path there; one outside it (a test's scratch project) by its file name after `…/`.
const rel = (p) => {
  if (!path.isAbsolute(p)) return p;
  const r = path.relative(ROOT, p);
  return r.startsWith('..') || path.isAbsolute(r) ? `…/${path.basename(p)}` : r.replaceAll('\\', '/');
};
const load = () => Math.round(os.loadavg()[0] * 100) / 100;
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const tally = (names) => {
  const by = {};
  for (const n of names) by[n] = (by[n] ?? 0) + 1;
  return Object.fromEntries(Object.entries(by).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
};

// The whole suite's files as test/run-suite.mjs's pattern finds them, sorted; every EVERY-th from the first.
export function defaultSample(root = ROOT) {
  const all = fs.globSync('test/**/*.test.mjs', { cwd: root }).map((f) => f.replaceAll('\\', '/'))
    .filter((f) => !f.split('/').some((x) => x.startsWith('.') || x === 'node_modules')).sort();
  return all.filter((_, i) => i % EVERY === 0);
}

function windowsPath(env) {
  const key = Object.keys(env).sort().find((k) => k.toUpperCase() === 'PATH');
  return key && String(env[key]).split(';').filter(Boolean).map((dir) => dir.replace(/^"(.*)"$/, '$1'));
}

function executable(dirs, names, cwd) {
  for (const dir of dirs) {
    for (const name of names) {
      const file = path.resolve(cwd, dir, name);
      try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch { /* not here */ }
    }
  }
  return null;
}

export function isWindowsGit(git, command, env, cwd = process.cwd()) {
  if (cwd instanceof URL) cwd = fileURLToPath(cwd);
  const base = path.basename(command).toLowerCase();
  if (base !== 'git' && base !== 'git.exe') return false;
  const dirs = command === path.basename(command)
    ? ['.', ...(windowsPath(env) ?? windowsPath(process.env) ?? [])] : [path.dirname(command)];
  const found = executable(dirs, base === 'git' ? ['git.com', 'git.exe'] : ['git.exe'], String(cwd));
  return found?.toLowerCase() === git.toLowerCase();
}

export function gitSubcommand(args) {
  for (let i = 0; i < args.length; i++) {
    if (/^(-C|-c|--git-dir|--work-tree|--namespace|--config-env|--super-prefix|--exec-path|--list-cmds)$/.test(args[i])) i++;
    else if (!String(args[i]).startsWith('-')) return String(args[i]);
  }
  return '(none)';
}

// The git shim: shell builtins only, then exec of the real git, so the process tree and timing stay git's own.
const shim = (git, log) => `#!/bin/sh
sub=
skip=
for a in "$@"; do
  if [ -n "$skip" ]; then skip=; continue; fi
  case $a in
    -C|-c|--git-dir|--work-tree|--namespace|--config-env|--super-prefix|--exec-path|--list-cmds) skip=1 ;;
    -*) ;;
    *) sub=$a; break ;;
  esac
done
if [ -n "$${LOG}" ]; then printf '%s\\t%s\\n' "\${${FILE}:--}" "\${sub:-(none)}" >> '${log.replaceAll("'", "'\\''")}/git.log'; fi
exec '${git.replaceAll("'", "'\\''")}' "$@"
`;

function parseArgs(argv) {
  const opts = { files: null, from: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--files') { opts.files = []; while (argv[i + 1] && !argv[i + 1].startsWith('--')) opts.files.push(argv[++i]); }
    else if (a === '--files-from' && argv[i + 1]) opts.from = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else throw new Error(`unknown or incomplete argument ${a}; ${USAGE}`);
  }
  if (opts.files && opts.from) throw new Error(`--files and --files-from exclude each other; ${USAGE}`);
  if (opts.files && !opts.files.length) throw new Error(`--files names no file; ${USAGE}`);
  return opts;
}

export function profile(argv, { env = process.env, stderr = process.stderr, platform = process.platform } = {}) {
  const opts = parseArgs(argv);
  const files = opts.files ?? (opts.from ? JSON.parse(fs.readFileSync(opts.from, 'utf8')).sample.files : defaultSample());
  const missing = files.filter((f) => !fs.statSync(path.resolve(ROOT, f), { throwIfNoEntry: false })?.isFile());
  if (missing.length) throw new Error(`not a file: ${missing.join(', ')}`);
  const windows = platform === 'win32';
  const git = windows ? executable(windowsPath(env) ?? [], ['git.exe'], ROOT)
    : executable(String(env.PATH ?? '').split(path.delimiter).filter(Boolean), ['git'], process.cwd());
  if (!git) throw new Error('git is not on PATH');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-suite-setup-'));
  try {
    const log = path.join(dir, 'log');
    const childEnv = { ...env, [LOG]: log };
    fs.mkdirSync(log);
    if (windows) childEnv[GIT] = git;
    else {
      const bin = path.join(log, 'bin');
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'git'), shim(git, log), { mode: 0o755 });
      childEnv.PATH = [bin, env.PATH].join(path.delimiter);
    }
    // Our own NODE_OPTIONS, not an inherited one (a gate's reporters would print twice); the reporters as the gate adds them.
    childEnv.NODE_OPTIONS = `--import=${import.meta.url} --test-reporter=spec --test-reporter-destination=stdout --test-reporter=${import.meta.url} --test-reporter-destination=stdout`;
    for (const k of ['NODE_TEST_CONTEXT', FILE, 'HB_TEST_RESULTS', 'HB_ALLOW_FULL_SUITE']) delete childEnv[k];
    const counts = new Map();
    const batches = [];
    for (let i = 0; i < files.length; i += BATCH) {
      const names = files.slice(i, i + BATCH);
      const loadStart = load();
      const start = performance.now();
      const res = cp.spawnSync(process.execPath, [path.join(ROOT, 'test/run-suite.mjs'), ...names], { cwd: ROOT, env: childEnv, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
      const batch = { files: names, exitCode: res.status, wallMs: Math.round(performance.now() - start), loadStart, loadEnd: load() };
      batches.push(batch);
      stderr.write(res.stdout ?? '');
      stderr.write(res.stderr ?? '');
      if (res.error) throw new Error(`cannot run test/run-suite.mjs: ${res.error.message}`);
      const own = names.map((n) => path.resolve(ROOT, n));
      for (const line of (res.stdout ?? '').split('\n')) {
        if (!line.startsWith(MARK)) continue;
        const row = JSON.parse(line.slice(MARK.length));
        // A nested run a test starts prints its own lines; only the sample's files count.
        if (own.includes(row.file)) counts.set(row.file, row);
      }
    }
    return summarize(files, counts, batches, log);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function summarize(files, counts, batches, log) {
  const sample = new Map(files.map((f) => [path.resolve(ROOT, f), f]));
  const owner = (f) => (f === '-' || f === null ? null : sample.get(f) ?? null);
  const gits = lines(path.join(log, 'git.log')).map((l) => { const [f, sub] = l.split('\t'); return { file: owner(f), sub }; });
  const nodes = lines(path.join(log, 'node.log')).map((l) => JSON.parse(l)).map((n) => ({ file: owner(n.file), script: sample.has(n.script) ? '(test file)' : rel(n.script) }));
  const blind = lines(path.join(log, 'uncounted.log')).map((l) => JSON.parse(l));
  const kinds = (rows) => ({
    git: { count: rows.gits.length, subcommands: tally(rows.gits.map((g) => g.sub)) },
    node: { count: rows.nodes.length, scripts: tally(rows.nodes.map((n) => n.script)) },
  });
  const perFile = {};
  for (const f of files) {
    const c = counts.get(path.resolve(ROOT, f));
    const batch = batches.find((b) => b.files.includes(f));
    perFile[f] = {
      tests: c?.tests ?? 0, pass: c?.pass ?? 0, fail: c?.fail ?? 0, ms: c?.ms ?? 0, ...(c?.failures?.length && { failures: c.failures }),
      ...(!c && { reported: false }),
      ...kinds({ gits: gits.filter((g) => g.file === f), nodes: nodes.filter((n) => n.file === f) }),
      loadStart: batch.loadStart, loadEnd: batch.loadEnd,
    };
  }
  const sum = (k) => Object.values(perFile).reduce((t, r) => t + r[k], 0);
  const uncounted = Object.values(blind.reduce((acc, b) => {
    const key = `${b.missing.join('+')} ${b.command}`;
    (acc[key] ??= { kinds: b.missing, command: b.command, starts: 0 }).starts++;
    return acc;
  }, {}));
  return {
    sample: { files, every: EVERY, batchSize: BATCH },
    batches,
    total: {
      tests: sum('tests'), pass: sum('pass'), fail: sum('fail'), ms: sum('ms'),
      ...kinds({ gits, nodes }),
      loadStart: batches[0]?.loadStart ?? null, loadEnd: batches.at(-1)?.loadEnd ?? null,
    },
    // Processes outside any sampled test file: the runner's own, or under a child whose environment dropped the file name.
    unattributed: kinds({ gits: gits.filter((g) => !g.file), nodes: nodes.filter((n) => !n.file) }),
    files: perFile,
    // The final blind spot cannot be quantified.
    uncounted: [...uncounted, { kinds: ['git'], command: process.platform === 'win32' ? 'git outside direct Node launches' : 'git by absolute path', starts: null }],
  };
}

if (isMain) {
  try {
    const out = profile(process.argv.slice(2));
    const opts = parseArgs(process.argv.slice(2));
    const text = `${JSON.stringify(out, null, 2)}\n`;
    if (opts.out) fs.writeFileSync(opts.out, text); else process.stdout.write(text);
    const t = out.total;
    process.stderr.write(`sample: ${out.sample.files.length} files, ${t.tests} tests, ${t.pass} passed, ${t.fail} failed; git ${t.git.count}, node ${t.node.count}; load ${t.loadStart} to ${t.loadEnd}\n`);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}
