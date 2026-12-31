// npm run test:bun: chosen test files under Bun, one `bun test` process per file (DH-1910). Linux x64 only.
//   HB_TEST_BUN=<bun> npm run test:bun -- [--dh1753 "<cause>"] [--timeout <ms>] [--cap <ms>] [test/<file>.test.mjs ...]
// node scripts/fetch-bun.mjs prints a verified Bun for HB_TEST_BUN. --dh1753 adds the files that the "Every Bun-only file"
// table of docs/investigations/dh-1753-bun-suite.md marks with that cause. Under one heavy-check slot, at the concurrency
// npm test uses, each file runs as `bun test --timeout <ms> ./<file>` leading its own process group, with isolatedEnv in
// a folder of its own; a file still running at the cap is stopped, and processes a file leaves behind are ended. It
// prints one line per file and a summary, then the output of each file that did not pass; exit 0 when every file passed,
// 1 when one failed, was stopped or is missing, 2 when the request is refused.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { isolatedEnv, testConcurrency } from './run-suite.mjs';
import { fixturesFolder, madeHere, prepareTestRoot } from './test-root.mjs';
import { isMain } from '../src/util.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DH1753 = path.join(here, '..', 'docs', 'investigations', 'dh-1753-bun-suite.md');
const TABLE = '### Every Bun-only file';
// Every test gets the Node suite's per-test limit; a file still running after the cap is stopped (DH-1753's driver used both).
const TEST_TIMEOUT_MS = 1800000;
const CAP_MS = 3600000;
const STOP_GRACE_MS = 1000;

// The cells of one Markdown table row; `\|` inside a cell is a pipe of the text, not a border.
export function rowCells(line) {
  return line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

// The test files the table under TABLE marks with exactly this cause (its last column), in table order.
export function causeFiles(markdown, cause) {
  const start = markdown.indexOf(TABLE);
  if (start < 0) throw new Error(`no "${TABLE.slice(4)}" table`);
  const files = [];
  for (const line of markdown.slice(start + TABLE.length).split('\n').slice(1)) {
    if (/^#/.test(line)) break;
    if (!line.startsWith('|')) continue;
    const cells = rowCells(line);
    const file = /^`([^`]+)`$/.exec(cells[1] ?? '')?.[1];
    if (file && cells[cells.length - 1] === cause && cells.length === 6) files.push(file);
  }
  return files;
}

// Whether any process of the group led by pid is still alive.
function groupAlive(pid) {
  try { process.kill(-pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// Ends the process group: SIGTERM, then SIGKILL after a grace period. True when it held a process.
async function endGroup(pid) {
  if (!groupAlive(pid)) return false;
  try { process.kill(-pid, 'SIGTERM'); } catch {}
  for (let waited = 0; waited < STOP_GRACE_MS && groupAlive(pid); waited += 50) await new Promise((r) => setTimeout(r, 50));
  try { process.kill(-pid, 'SIGKILL'); } catch {}
  return true;
}

const running = new Set();

// One file under Bun: { file, status: 'passed' | 'failed' | 'stopped' | 'missing', ms, output, leftover }.
async function runFile({ bun, file, root, baseEnv, timeoutMs, capMs }) {
  if (!fs.existsSync(file)) return { file, status: 'missing', ms: 0, output: '', leftover: false };
  const dir = fs.mkdtempSync(path.join(root, madeHere('bun-')));
  const started = performance.now();
  try {
    const env = { ...isolatedEnv(baseEnv, dir), ...admittedEnv };
    const child = spawn(bun, ['test', '--timeout', String(timeoutMs), `./${path.relative(process.cwd(), path.resolve(file))}`], { detached: true, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    running.add(child.pid);
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    let capped = false;
    const timer = setTimeout(() => { capped = true; endGroup(child.pid); }, capMs);
    const result = await new Promise((resolve) => {
      child.once('error', (error) => resolve({ error }));
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    clearTimeout(timer);
    const leftover = child.pid !== undefined && await endGroup(child.pid);
    running.delete(child.pid);
    if (result.error) output += `${result.error.message}\n`;
    const status = capped ? 'stopped' : result.code === 0 ? 'passed' : 'failed';
    return { file, status, ms: performance.now() - started, output, leftover, code: result.code ?? result.signal };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); } catch (e) { console.error(`cannot remove ${dir}: ${e.message}`); }
  }
}

function resultLine(r, capMs) {
  const s = `${(r.ms / 1000).toFixed(1)} s`;
  const left = r.leftover ? '; processes it left were ended' : '';
  if (r.status === 'passed') return `pass     ${r.file} (${s}${left})`;
  if (r.status === 'missing') return `missing  ${r.file} (no such file)`;
  if (r.status === 'stopped') return `stopped  ${r.file} (still running at the ${capMs / 1000} s cap${left})`;
  return `FAIL     ${r.file} (exit ${r.code}, ${s}${left})`;
}

let admittedEnv = {};

async function main() {
  if (process.platform !== 'linux' || process.arch !== 'x64') return refuse(`test:bun runs on Linux x64 only, not ${process.platform}-${process.arch}`);
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({ allowPositionals: true, options: { dh1753: { type: 'string' }, timeout: { type: 'string' }, cap: { type: 'string' } } }));
  } catch (e) { return refuse(e.message); }
  const bun = process.env.HB_TEST_BUN;
  if (!bun || !fs.existsSync(bun)) return refuse(`HB_TEST_BUN must name a Bun binary (node scripts/fetch-bun.mjs prints one), not ${bun ? `"${bun}"` : 'nothing'}`);
  const ms = (name, fallback) => {
    if (values[name] === undefined) return fallback;
    if (!/^[1-9]\d*$/.test(values[name])) throw new Error(`--${name} must be a whole number of milliseconds, not "${values[name]}"`);
    return Number(values[name]);
  };
  let timeoutMs, capMs;
  try { timeoutMs = ms('timeout', TEST_TIMEOUT_MS); capMs = ms('cap', CAP_MS); } catch (e) { return refuse(e.message); }
  const files = [...positionals];
  if (values.dh1753 !== undefined) {
    const chosen = causeFiles(fs.readFileSync(DH1753, 'utf8'), values.dh1753);
    console.log(`--dh1753 "${values.dh1753}": ${chosen.length} file(s) selected`);
    if (!chosen.length) return refuse(`no file in ${path.relative(process.cwd(), DH1753)} has the cause "${values.dh1753}"`);
    files.push(...chosen);
  }
  if (!files.length) return refuse('name test files, or a cause with --dh1753 "<cause>"');

  // One heavy-check slot for the whole run, unless an admitted check already runs this one, as npm test does (DH-1241).
  const admission = await import(pathToFileURL(path.join(here, '..', 'components', 'backlog', 'lib', 'heavy-checks.mjs')).href);
  let limit;
  try { limit = admission.heavyCheckSettings(process.env, process.cwd()).limit; } catch { limit = admission.DEFAULT_HEAVY_CHECKS; }
  const admitted = Boolean(process.env[admission.ADMITTED_ENV] || process.env[admission.CUSTODY_ENV]);
  let slot = null;
  if (!admitted && limit > 0) slot = await admission.acquireHeavyCheck({ project: process.cwd(), run: `test-bun-${process.pid}`, env: process.env, kind: 'test-command' });
  if (admitted || slot?.slot != null) {
    admittedEnv = { [admission.ADMITTED_ENV]: '1' };
    const custody = slot?.custody ?? process.env[admission.CUSTODY_ENV];
    if (custody) admittedEnv[admission.CUSTODY_ENV] = custody;
  }
  const concurrency = testConcurrency({ cores: os.availableParallelism(), limit, workers: process.env[admission.WORKERS_ENV] }) ?? os.availableParallelism();
  process.env.HB_TEST_FIXTURES ||= fixturesFolder(process.env, os.homedir());
  const root = prepareTestRoot(process.env, os.homedir());
  const baseEnv = { ...process.env };
  // An enclosing npm test's Node leak guard is not this run's: each file's process group is ended here instead.
  for (const key of ['HB_TEST_BUN', 'HB_TEST_PROCESS_REGISTRY', 'HB_TEST_PROCESS_OWNER']) delete baseEnv[key];

  const stop = (signal) => {
    for (const pid of running) try { process.kill(-pid, 'SIGKILL'); } catch {}
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  console.log(`bun test: ${files.length} file(s), ${concurrency} at a time, --timeout ${timeoutMs}, cap ${capMs / 1000} s per file`);
  const results = [];
  let next = 0;
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, async () => {
      while (next < files.length) {
        const r = await runFile({ bun, file: files[next++], root, baseEnv, timeoutMs, capMs });
        console.log(resultLine(r, capMs));
        results.push(r);
      }
    }));
  } finally {
    try { await slot?.release(); } catch (e) { console.error(`heavy checks: slot ${slot.slot ?? '?'} could not be released: ${e.message}`); }
  }
  const count = (status) => results.filter((r) => r.status === status).length;
  console.log(`bun test: ${results.length} file(s): ${count('passed')} passed, ${count('failed')} failed, ${count('stopped')} stopped, ${count('missing')} missing`);
  for (const r of results.filter((x) => x.status === 'failed' || x.status === 'stopped')) console.log(`\n--- ${r.file} (${r.status})\n${r.output.trimEnd()}`);
  process.exitCode = count('passed') === results.length ? 0 : 1;
}

function refuse(message) {
  console.error(`test:bun: ${message}`);
  process.exitCode = 2;
}

if (isMain(import.meta.url)) await main();
