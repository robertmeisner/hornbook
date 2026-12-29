// Prepares what the agent of a first look sees, in a copy of the reviewed commit that lies outside the project: a page drawn
// window by window, frames and subtitles of a video, a picture, a text, or what a command printed. Only committed files are
// in the copy, and what the command writes stays in it.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { FRAMES, findBrowser, openBrowser, withPage } from './browser.mjs';

const WIDTHS = [[390, 'on a phone'], [1440, 'on a desktop']];
const MAX_WINDOWS = 6;
const MAX_FRAMES = 8;
const PICTURE_BYTES = 3.5 * 1024 * 1024;
const TEXT_START = 30000, TEXT_END = 10000;

export const VIDEO = /\.(?:mp4|webm|mov|mkv|m4v|gif)$/i;
const PAGE = /\.(?:html?|svg)$/i;
const PICTURE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const DRAWN_PICTURE = /\.(?:png|jpe?g|webp|avif|bmp)$/i;
const TYPES = { '.html': 'text/html', '.htm': 'text/html', '.svg': 'image/svg+xml', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.gif': 'image/gif', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain', '.xml': 'application/xml', '.webmanifest': 'application/manifest+json', ...PICTURE };

// Why there is nothing to show. Its message becomes the reason of a missing look.
export class Missing extends Error {}

const inside = (folder, file) => { const to = path.relative(folder, file); return !to || (!to.startsWith('..') && !path.isAbsolute(to)); };
const real = (file) => { try { return fs.realpathSync.native(file); } catch { return null; } };
const lastLine = (text) => text.trim().split('\n').at(-1).trim();

// The environment of git, ffmpeg and the task's command: this step's own without the variables that name the project, the run
// or an account of an agent, so a command cannot use those.
export function commandEnv(env, tmp) {
  const kept = Object.entries(env).filter(([name]) => !/^(?:GIT_|ARCHON_|HB_|HORNBOOK_|CLAUDE|ANTHROPIC|CODEX|OPENAI|ARTIFACTS_DIR$|WORKFLOW_ID$|PWD$|OLDPWD$)/i.test(name));
  return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: '0', TMPDIR: tmp, TMP: tmp, TEMP: tmp };
}

// A checkout of commit `head` in the new folder `copy`. It borrows the project's stored files instead of copying them and has
// no remote, no branch and no hook, and git writes nothing in the project.
export async function copyCommit({ source, head, copy, start, env }) {
  const git = async (args, cwd) => {
    const { code, stdout, stderr, error } = await start('git', args, { cwd, env });
    if (code !== 0) throw new Missing(`the reviewed commit could not be copied: ${error?.message ?? lastLine(stderr)}`);
    return stdout.trim();
  };
  const [objects, common, format] = (await git(['rev-parse', '--git-path', 'objects', '--git-common-dir', '--show-object-format'], source)).split('\n');
  fs.mkdirSync(copy);
  await git(['init', '-q', '--template=', `--object-format=${format}`], copy);
  fs.mkdirSync(path.join(copy, '.git', 'objects', 'info'), { recursive: true });
  fs.writeFileSync(path.join(copy, '.git', 'objects', 'info', 'alternates'), `${path.resolve(source, objects).replaceAll('\\', '/')}\n`);
  // Files kept in Git LFS come from the project's own store. One that is not there stays a pointer, which showing it reports.
  await git(['-c', `core.hooksPath=${path.join(copy, '.git', 'no-hooks')}`, '-c', `lfs.storage=${path.resolve(source, common, 'lfs')}`, '-c', 'filter.lfs.required=false',
    '-c', 'advice.detachedHead=false', 'checkout', '-q', '--detach', head], copy);
}

// Serves the copy to the browser on this machine only. An address that starts at the root is also looked up from the page's
// own folder, as a site built into a folder expects.
async function serve(copy, page) {
  const file = (from, url) => {
    const found = real(path.join(from, url));
    if (!found || !inside(copy, found) || inside(path.join(copy, '.git'), found)) return null;
    const at = fs.statSync(found).isDirectory() ? path.join(found, 'index.html') : found;
    return fs.statSync(at, { throwIfNoEntry: false })?.isFile() ? at : null;
  };
  const server = http.createServer((request, response) => {
    let found = null;
    try {
      const url = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      found = file(copy, url) ?? file(path.dirname(page), url);
    } catch { /* an address that cannot be read is not found */ }
    if (!found) return response.writeHead(404).end();
    const type = TYPES[path.extname(found).toLowerCase()] ?? 'application/octet-stream';
    response.writeHead(200, { 'content-type': /^text\/|javascript|json|xml/.test(type) ? `${type}; charset=utf-8` : type });
    fs.createReadStream(found).on('error', () => response.destroy()).pipe(response);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = path.relative(copy, page).split(path.sep).map(encodeURIComponent).join('/');
  return { url: `http://127.0.0.1:${server.address().port}/${address}`, close: () => { server.close(); server.closeAllConnections(); } };
}

// Runs in the page. What scrolls: the document, or else the largest scrolling box that fills at least half of the window.
const SCROLLER = `const scroller = (() => {
  const own = document.scrollingElement ?? document.documentElement;
  const hidden = [document.documentElement, document.body].some((e) => e && /hidden|clip/.test(getComputedStyle(e).overflowY));
  if (own.scrollHeight > innerHeight + 1 && !hidden) return own;
  const area = (e) => { const r = e.getBoundingClientRect(); return r.width * r.height; };
  const boxes = [...document.querySelectorAll('body *')].filter((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY) && area(e) >= innerWidth * innerHeight / 2);
  return boxes.sort((a, b) => area(b) - area(a))[0] ?? own;
})();`;
const measure = `(() => { ${SCROLLER} const own = scroller === (document.scrollingElement ?? document.documentElement); return { total: scroller.scrollHeight, window: own ? innerHeight : scroller.clientHeight }; })()`;
// Scrolls and waits, at most a second, for the pictures in the window and for animations that end.
const scrollTo = (top) => `(async () => { ${SCROLLER}
  scroller.scrollTo({ top: ${top}, behavior: 'instant' });
  await ${FRAMES};
  const seen = [...document.images].filter((i) => { const r = i.getBoundingClientRect(); return !i.complete && r.bottom > 0 && r.top < innerHeight; }).map((i) => new Promise((done) => { i.onload = i.onerror = done; }));
  const moving = document.getAnimations().filter((a) => a.effect && Number.isFinite(a.effect.getComputedTiming().endTime)).map((a) => a.finished.catch(() => {}));
  await Promise.race([Promise.all([...seen, ...moving]), new Promise((done) => setTimeout(done, 1000))]);
  await ${FRAMES};
})()`;

async function drawPage({ page, copy, root, seen, open, browserFor, widths = WIDTHS }) {
  const { binary } = browserFor();
  if (!binary) throw new Missing('no Chrome or Chromium was found on this machine to draw it with');
  const server = await serve(copy, page);
  const pictures = [], leftOut = [];
  try {
    const browser = await open(() => openBrowser(binary, { profileIn: root, prefix: 'browser-' }));
    // A message box of the page would hold every later command, so it is answered at once.
    browser.on((m) => { if (m.method === 'Page.javascriptDialogOpening') browser.send('Page.handleJavaScriptDialog', { accept: true }, m.sessionId).catch(() => {}); });
    for (const [width, where] of widths) {
      await withPage(browser, server.url, { width, scale: width <= 480 ? 1.5 : 1 }, async ({ sessionId, evaluate }) => {
        const { total, window } = await evaluate(measure);
        const count = Math.max(1, Math.ceil((total - 1) / window));
        // The top windows in order, then the lower end.
        const shown = Array.from({ length: Math.min(count, MAX_WINDOWS) }, (_, i) => (i === MAX_WINDOWS - 1 ? count - 1 : i));
        for (const n of shown) {
          await evaluate(scrollTo(n * window));
          const { data } = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, sessionId);
          const file = path.join(seen, `${pictures.length + 1}.jpg`);
          fs.writeFileSync(file, Buffer.from(data, 'base64'));
          pictures.push({ file, type: 'image/jpeg', label: `the page ${where}, ${width} pixels wide, window ${n + 1} of ${count}${count === 1 ? '' : n === 0 ? ' (the top)' : n === count - 1 ? ' (the lower end)' : ''}` });
        }
        if (count > MAX_WINDOWS) leftOut.push(`${where}, the windows ${MAX_WINDOWS} to ${count - 1} of ${count}`);
      });
    }
  } catch (e) {
    if (e instanceof Missing) throw e;
    throw new Missing(`the page could not be drawn: ${e.message.split('\n')[0]}`);
  } finally { server.close(); }
  return { pictures, leftOut };
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

async function framesOf({ file, seen, start, env }) {
  const ffmpeg = (args) => start('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], { env, cwd: seen });
  const probe = await ffmpeg(['-i', file]);
  if (probe.error) throw new Missing('no ffmpeg was found on this machine to take pictures from a video');
  const seconds = (text, name) => { const [, h, m, s] = [...text.matchAll(new RegExp(`${name}(\\d+):(\\d+):(\\d+(?:\\.\\d+)?)`, 'g'))].at(-1) ?? []; return h === undefined ? 0 : Number(h) * 3600 + Number(m) * 60 + Number(s); };
  if (!/Video:/.test(probe.stderr)) throw new Missing('ffmpeg found no moving picture in the file');
  // Some recordings do not carry their length, so they are read once to the end.
  const length = seconds(probe.stderr, 'Duration: ') || seconds((await ffmpeg(['-i', file, '-map', '0:v:0', '-f', 'null', '-'])).stderr, 'time=');
  const scale = ['-an', '-vf', "scale='min(1000,iw)':-2", '-q:v', '4'];
  const pictures = [];
  const add = (name, at, label) => { const out = path.join(seen, name); if (fs.existsSync(out)) pictures.push({ file: out, type: 'image/jpeg', at, label }); };
  const count = Math.min(MAX_FRAMES, Math.max(3, Math.ceil(length)));
  for (let i = 0; i < count - 1; i++) {
    const at = length * i / (count - 1);
    await ffmpeg(['-ss', at.toFixed(3), '-i', file, '-frames:v', '1', ...scale, `${i + 1}.jpg`]);
    add(`${i + 1}.jpg`, at, `the video at ${clock(at)} of ${clock(length)}${i ? '' : ' (its start)'}`);
  }
  // Every frame of the last second overwrites the one before, so the last one stays.
  await ffmpeg(['-ss', Math.max(0, length - 1).toFixed(3), '-i', file, ...scale, '-update', '1', 'last.jpg']);
  add('last.jpg', length, `the video at its end, ${clock(length)}`);
  if (!pictures.length) throw new Missing('ffmpeg could take no picture from the video');

  // Subtitles inside the video, else a file beside it with the same name, such as film.srt or film.en.vtt.
  let subtitles = (await ffmpeg(['-i', file, '-map', '0:s:0', '-f', 'srt', '-'])).stdout;
  if (!subtitles.trim()) {
    const stem = path.parse(file).name.toLowerCase();
    const beside = fs.readdirSync(path.dirname(file)).sort().find((name) => /\.(?:srt|vtt)$/i.test(name) && (path.parse(name).name.toLowerCase() === stem || path.parse(name).name.toLowerCase().startsWith(`${stem}.`)));
    subtitles = beside ? fs.readFileSync(path.join(path.dirname(file), beside), 'utf8') : '';
  }
  return { pictures, subtitles: subtitles.trim() };
}

function shorten(text) {
  if (text.length <= TEXT_START + TEXT_END) return { text, cut: 0 };
  const cut = text.length - TEXT_START - TEXT_END;
  return { text: `${text.slice(0, TEXT_START)}\n[${cut} characters left out here]\n${text.slice(-TEXT_END)}`, cut };
}

function readText(file) {
  const bytes = fs.readFileSync(file);
  const start = bytes.subarray(0, 8).toString('latin1');
  let text = null;
  if (!bytes.includes(0) && !/^(?:%PDF-|%!PS|\{\\rtf)/.test(start)) { try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* not a text */ } }
  if (text === null) throw new Missing(`a ${path.extname(file) || 'nameless'} file is a format a first look cannot show`);
  if (!text.trim()) throw new Missing('the file is empty');
  return text;
}

// The file `open` names in the copy. A folder stands for its index.html, as on a web server.
function fileIn(copy, open, note) {
  let file = real(path.join(copy, open));
  if (file && fs.statSync(file).isDirectory()) file = real(path.join(file, 'index.html'));
  if (!file) throw new Missing(`${open} is not in the reviewed commit${note}`);
  if (!inside(copy, file)) throw new Missing(`${open} leads out of the project`);
  if (!fs.statSync(file).isFile()) throw new Missing(`${open} is not a file`);
  // A pointer is a small text; the content it stands for is not.
  if (fs.statSync(file).size < 1024 && fs.readFileSync(file, 'latin1').startsWith('version https://git-lfs')) throw new Missing(`${open} is kept in Git LFS and its content is not on this machine`);
  return file;
}

// What the agent sees of `look` ({ open, run }): { what, pictures, texts: [{ label, text }], notJudged, leftOut, notes }. Throws
// Missing when there is nothing to show. `onStage` hears what is going on, for the reason when time runs out; `clean` takes
// the project's and the run's folders out of a text; `open` starts the browser and sees to its end.
export async function prepare({ look, source, head, root, env, start, onStage, open, clean, browserFor = () => findBrowser({ env, installed: true }) }) {
  const [copy, seen, tmp] = ['copy', 'seen', 'tmp'].map((name) => path.join(root, name));
  const quiet = commandEnv(env, tmp);
  onStage('the reviewed commit was copied');
  await copyCommit({ source, head, copy, start, env: quiet });
  const notes = [];
  let printed = null;
  if (look.run) {
    onStage('the command ran');
    const { code, signal, error, stdout } = await start(look.run, [], { shell: true, cwd: copy, env: quiet, merge: true, first: TEXT_START, last: TEXT_END });
    if (error) throw new Missing(`the command could not be started: ${error.message}`);
    if (code !== 0) notes.push(`The command ended with ${signal ? `the signal ${signal}` : `exit code ${code}`}.`);
    printed = clean(stripVTControlCharacters(stdout)).trim();
  }
  if (!look.open) {
    if (!printed) throw new Missing(`the command printed nothing${notes.length ? `. ${notes[0]}` : ''}`);
    return { what: 'what a program printed in a terminal', pictures: [], texts: [{ label: 'What the program printed', text: printed }], notJudged: [],
      leftOut: /^\[\d+ characters left out here\]$/m.test(printed) ? ['the middle of a long output'] : [], notes };
  }
  const file = fileIn(copy, look.open, look.run ? ' and the command did not make it' : '');
  if (VIDEO.test(file)) {
    onStage('pictures were taken from the video');
    const { pictures, subtitles } = await framesOf({ file, seen, start, env: quiet });
    const short = shorten(clean(subtitles));
    return { what: 'a video, as single pictures from its start to its end', pictures, texts: subtitles ? [{ label: 'Its subtitles', text: short.text }] : [],
      notJudged: ['the sound and the timing of the video, because only single pictures and the subtitles were shown'],
      leftOut: [...(short.cut ? ['the middle of the subtitles'] : [])], notes: [...notes, ...(subtitles ? [] : ['The video has no subtitles that could be read.'])] };
  }
  if (PAGE.test(file)) {
    onStage('the page was drawn');
    return { what: 'a page, window by window from its top to its lower end, on a phone and on a desktop', texts: [], notes, notJudged: [],
      ...await drawPage({ page: file, copy, root, seen, open, browserFor }) };
  }
  if (DRAWN_PICTURE.test(file)) {
    const type = PICTURE[path.extname(file).toLowerCase()];
    if (type && fs.statSync(file).size <= PICTURE_BYTES) return { what: 'a picture', pictures: [{ file, type, label: 'the picture' }], texts: [], notes, notJudged: [], leftOut: [] };
    onStage('the picture was drawn');
    const { pictures } = await drawPage({ page: file, copy, root, seen, open, browserFor, widths: WIDTHS.slice(1) });
    return { what: 'a picture', pictures: pictures.map((p) => ({ ...p, label: 'the picture, fitted into a desktop window' })), texts: [], notes, notJudged: ['fine detail, because the picture was shown smaller than it is'], leftOut: [] };
  }
  const short = shorten(clean(readText(file)));
  return { what: 'a text', pictures: [], texts: [{ label: 'The text', text: short.text }], notes, notJudged: [], leftOut: short.cut ? ['the middle of a long text'] : [] };
}
