// What the tests of the first look share (DH-3098): a project with a task, a stand-in for the agent program, which records what
// it was given, so no model is called, and a reader of the pictures the agent got.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { withPage } from '../components/workflows/.shared/browser.mjs';
import { look, read } from '../components/workflows/.shared/first-look.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';

export const SHARED = path.resolve(import.meta.dirname, '../components/workflows/.shared');
export const POSIX = process.platform !== 'win32';
export const scratch = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
export const run = (cmd, args, options = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...options, windowsHide: true });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.error ?? r.stderr}`);
  return r.stdout.trim();
};
export const git = (cwd, ...args) => run('git', args, { cwd });
export const noFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).error ? 'ffmpeg is not on PATH' : false;
export let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
export const noBrowser = lookup.reason ?? false;

// Words that only the task and the project know.
export const TITLE = 'Sell tickets without a queue', DESCRIPTION = 'Visitors order on the way to the hall', CRITERION = 'The order arrives at the box office', DIFF = 'const boxOffice';
const SITE = { 'tickets.txt': 'Two tickets for tonight\n', 'office.mjs': `${DIFF} = 1;\n`, 'docs/guide/tickets.md': '# Tickets\n' };

// A project with one commit holding `files`, and a run's folder whose task has `line` in its Scope.
export function project(line, files = {}) {
  // The space is written as %20 in a file address.
  const dir = scratch('box office');
  for (const [name, content] of Object.entries({ ...SITE, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', TITLE);
  const art = scratch('run-folder');
  fs.writeFileSync(path.join(art, 'message.md'), `Task: DH-1 ${TITLE}\n\nOutcome:\n${DESCRIPTION}\n\nScope:\nA page that sells tickets.\n${line}\n\nExcluded:\n- none\n\nAcceptance criteria:\n1. ${CRITERION}\n`);
  reviewHead(art, dir, 1);
  return { dir, art };
}
// Commits what the test changed in the project and makes that commit the one of the first review.
export function commit(dir, art) {
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'more');
  reviewHead(art, dir, 1);
}
export function reviewHead(art, dir, round) {
  fs.mkdirSync(path.join(art, 'review-heads'), { recursive: true });
  fs.writeFileSync(path.join(art, 'review-heads', `0${round}.json`), JSON.stringify({ n: round, head: git(dir, 'rev-parse', 'HEAD') }));
}

// The stand-in program with a folder of its own for what it records.
export function standIn(behaviour) {
  const dir = scratch('program');
  const file = path.join(dir, 'agent.mjs');
  fs.copyFileSync(path.join(import.meta.dirname, 'fixtures/first-look/agent.mjs'), file);
  fs.writeFileSync(path.join(dir, 'behaviour.json'), JSON.stringify(behaviour));
  return { file, calls: () => fs.readdirSync(dir).filter((n) => n.startsWith('call-')).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'))) };
}
export const programs = (agent, more = {}) => ({ ...process.env, CLAUDE_BIN_PATH: agent.file, CODEX_BIN_PATH: agent.file, ...more });
// An installed Chrome on Windows does not start in the home folder of a test, so the browser gets the person's own there.
const REAL_HOME = POSIX ? {} : { USERPROFILE: process.env.HB_TEST_REAL_HOME };
export const quiet = { log: () => {} };
export const claudeText = (call) => JSON.parse(call.input).message.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
export const claudePictures = (call) => JSON.parse(call.input).message.content.filter((c) => c.type === 'image').map((c) => Buffer.from(c.source.data, 'base64'));
export const until = async (done, what) => {
  for (const end = performance.now() + 30000; !done(); await new Promise((resolve) => setTimeout(resolve, 20))) assert.ok(performance.now() < end, `${what} did not happen`);
};

// A clock that stands still until a test moves it.
export function handClock() {
  let now = 1000;
  const waiting = new Set();
  const after = (ms, fn) => { const entry = { at: now + ms, fn }; waiting.add(entry); return () => waiting.delete(entry); };
  return {
    now: () => now, after, sleep: (ms) => new Promise((resolve) => after(ms, resolve)),
    move(ms) { now += ms; for (const entry of [...waiting]) if (entry.at <= now) { waiting.delete(entry); entry.fn(); } },
  };
}

const NAMES = { 100: 'red', '010': 'green', '001': 'blue', 101: 'magenta', 110: 'yellow', '011': 'cyan' };
// What each picture shows, read back by the browser: its size, and how high the highest unbroken piece of each colour is.
export async function inPictures(pictures) {
  const browser = await openBrowser(lookup.binary);
  try {
    return await withPage(browser, 'about:blank', { width: 1440 }, ({ evaluate }) => evaluate(`Promise.all(${JSON.stringify(pictures.map((p) => p.toString('base64')))}.map(async (data) => {
      const image = new Image(); image.src = 'data:image/jpeg;base64,' + data; await image.decode();
      const { width, height } = image, canvas = Object.assign(document.createElement('canvas'), { width, height });
      const c = canvas.getContext('2d'); c.drawImage(image, 0, 0);
      const all = c.getImageData(0, 0, width, height).data, names = ${JSON.stringify(NAMES)}, high = {};
      const name = (x, y) => names[[0, 1, 2].map((i) => Number(all[(y * width + x) * 4 + i] > 200)).join('')];
      for (let x = 0; x < width; x += 5) for (let y = 0, run = 0, last; y < height; y++) {
        const now = name(x, y); run = now === last ? run + 1 : 1; last = now;
        if (now) high[now] = Math.max(high[now] ?? 0, run);
      }
      return { width, height, high, first: name(0, 0), last: name(width - 1, height - 1), corner: [...all.slice(0, 3)] };
    }))`));
  } finally { await browser.close(); }
}

// Lets the agent look at the page `open` of a project with `files`. `whole(where, height)` names the colours that are in one of
// the pictures from there ("phone", "desktop") over at least `height` CSS pixels in one piece. `prepareProject(folder)` adds
// to the project what no list of files can say.
export async function lookAt(files, open, { prepareProject } = {}) {
  if (lookup.error) throw lookup.error;
  const { dir, art } = project(`First look: open: ${open} | who: a visitor`, files);
  prepareProject?.(dir);
  if (git(dir, 'status', '--porcelain')) commit(dir, art);
  const agent = standIn({ answer: 'Strips.' });
  await look(art, 1, 'claude', 'm', { source: dir, env: programs(agent, REAL_HOME), browserFor: () => lookup, ...quiet });
  const answer = await read(art, 1), [call] = agent.calls();
  assert.ok(call, answer);
  const text = claudeText(call), pictures = claudePictures(call), labels = text.match(/^\d+\. the page on a .*$/gm) ?? [];
  const seen = await inPictures(pictures);
  const whole = (where, height = 95) => {
    const high = {};
    seen.forEach((picture, i) => { if (labels[i]?.includes(where)) for (const [name, n] of Object.entries(picture.high)) high[name] = Math.max(high[name] ?? 0, n / (where === 'phone' ? 1.5 : 1)); });
    return Object.keys(high).filter((name) => high[name] >= height).sort();
  };
  return { answer, text, labels, seen, whole };
}
