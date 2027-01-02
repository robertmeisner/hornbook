// Prepares what the agent of a first look sees, in a copy of the reviewed commit that lies outside the project: a page
// (first-look-page.mjs), frames and subtitles of a video, a picture (first-look-picture.mjs), a text, or what a command printed.
// Only committed files are in the copy, and what the command writes stays in it.
import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { findBrowser } from './browser.mjs';
import { Missing, drawPage, inside, own, real } from './first-look-page.mjs';
import { PICTURE, drawPicture } from './first-look-picture.mjs';
import { manifestPath, statePath } from './names.mjs';

export { Missing };
const MAX_FRAMES = 8;
const TEXT_START = 30000, TEXT_END = 10000;

export const VIDEO = /\.(?:mp4|webm|mov|mkv|m4v|gif)$/i;
const PAGE = /\.html?$/i;
// A GIF with one picture is no video. Each picture of a GIF begins with these bytes.
const moves = (file) => VIDEO.test(file) && (!/\.gif$/i.test(file) || (fs.readFileSync(file, 'latin1').match(/\x00\x21\xf9\x04[^]{4}\x00[\x2c\x21]/g) ?? []).length > 1);
const lastLine = (text) => text.trim().split('\n').at(-1).trim();

// The environment of git, ffmpeg and the task's command: this step's own without the variables that name the project, the run
// or an account of an agent, so a command cannot use those. `keys` holds the names the project's settings give the keys of
// agents. The engine names the variables it adds, inputs of the run among them; the list here is for an engine that does not.
// Python holds back its lines, but not its warnings, unless somebody sees them.
const RUN = /^(?:GIT_|ARCHON_|HB_|HORNBOOK_|CLAUDE|ANTHROPIC|CODEX|OPENAI|DEEPSEEK|GEMINI|LOOP_|(?:ARTIFACTS_DIR|STATE_DIR|LOG_DIR|ADOPTED_RUN_DIR|PACK_DIR|NODE_SCRATCH_DIR|WORKFLOW_ID|BASE_BRANCH|USER_MESSAGE|ARGUMENTS|TYPED_ARTIFACTS_FILE|NODE_OUTCOMES_FILE|PWD|OLDPWD)$)/i;
function commandEnv(env, tmp, keys) {
  let named = [];
  try { named = JSON.parse(env.ARCHON_RUN_ENV_KEYS); } catch { /* an engine that names none */ }
  // Windows takes both spellings for one name.
  const spelled = (name) => (process.platform === 'win32' ? String(name).toUpperCase() : name);
  const added = new Set([...(Array.isArray(named) ? named : []), ...keys].map(spelled));
  const kept = Object.entries(env).filter(([name]) => !RUN.test(name) && !added.has(spelled(name)));
  return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: '0', PYTHONUNBUFFERED: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp };
}

// The variables the project's settings name for the keys of agents. What a shared harness adds to them is read from the installed
// release, which holds it for the profiles the project allows and for the vendors its steps use. In a project with a manifest a
// record that is missing stops the look like one that cannot be read, because no one can tell which keys it named (DH-3189).
// shortcut: an inherited vendor that no step uses is not found; read it from the release once a build records the merged settings.
async function accountKeys(source, start, env) {
  const read = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
      if (e.code === 'ENOENT' && !fs.existsSync(manifestPath(source))) return {};
      throw new Missing(`${path.basename(file)} cannot be read, and it names the keys a command must not get`);
    }
  };
  const texts = (value) => (typeof value === 'string' ? [value] : Object.values(value ?? {}).flatMap(texts));
  const under = (value, name) => (value && typeof value === 'object' ? Object.entries(value).flatMap(([key, v]) => (key === name ? texts(v) : under(v, name))) : []);
  const settings = read(manifestPath(source)), { release } = read(statePath(source, 'active.json'));
  const record = (dir) => statePath(dir, 'releases', release, 'release.json');
  let checkout = source;
  if (release && !fs.existsSync(record(source))) {
    // A linked worktree may lack the copy its active.json names. Keep that id even if the main checkout has moved on.
    const { code, stdout } = await start('git', ['rev-parse', '--git-common-dir'], { cwd: source, env });
    const common = code === 0 && path.resolve(source, stdout.trim());
    if (common && path.basename(common) === '.git') checkout = path.dirname(common);
  }
  const built = release ? read(record(checkout)) : {};
  return [...under(settings.providers, 'keys'), ...under(settings.providerProfiles, 'apiKeyEnv'), ...under(built.providerProfiles, 'apiKeyEnv'), ...under(built.archon?.models, 'key')];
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

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

async function framesOf({ file, copy, seen, start, env }) {
  const ffmpeg = (args) => start('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], { env, cwd: seen });
  const probe = await ffmpeg(['-i', file]);
  if (probe.error) throw new Missing('no ffmpeg was found on this machine to take pictures from a video');
  const seconds = (text, name) => { const [, h, m, s] = [...text.matchAll(new RegExp(`${name}(\\d+):(\\d+):(\\d+(?:\\.\\d+)?)`, 'g'))].at(-1) ?? []; return h === undefined ? 0 : Number(h) * 3600 + Number(m) * 60 + Number(s); };
  if (!/Video:/.test(probe.stderr)) throw new Missing('ffmpeg found no moving picture in the file');
  // Some recordings do not carry their length, so they are read once to the end.
  const named = seconds(probe.stderr, 'Duration: '), length = named || seconds((await ffmpeg(['-i', file, '-map', '0:v:0', '-f', 'null', '-'])).stderr, 'time=');
  // A file that was cut off still names its whole length. Going over it without decoding says so, and how far it goes.
  const { stderr: over } = await ffmpeg(['-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-']);
  const damaged = named > 0 && /partial file|ended prematurely/i.test(over), end = damaged ? Math.min(length, seconds(over, 'time=')) : length;
  const scale = ['-an', '-vf', "scale='min(1000,iw)':-2", '-q:v', '4'];
  const pictures = [];
  // The picture that is on the screen at a time is the last one before it, which may have come long before. So the search
  // begins a second back, then further; every picture found overwrites the one before.
  const add = async (at, label) => {
    const out = path.join(seen, `${pictures.length + 1}.jpg`);
    for (const back of [1, 10, 60, Infinity]) {
      const from = Math.max(0, at - back);
      await ffmpeg([...(from ? ['-ss', from.toFixed(3)] : []), '-i', file, ...(at < end ? ['-t', (at - from + 0.001).toFixed(3)] : []), ...scale, '-update', '1', out]);
      // The last pictures of a damaged video may not be readable, and what comes then is the one before again.
      if (damaged && pictures.length && fs.existsSync(out) && fs.readFileSync(out).equals(fs.readFileSync(pictures.at(-1).file))) return fs.rmSync(out);
      if (fs.existsSync(out)) return pictures.push({ file: out, type: 'image/jpeg', label });
      if (!from) return null;
    }
  };
  const count = Math.min(MAX_FRAMES, Math.max(3, Math.ceil(end)));
  for (let i = 0; i < count - 1; i++) {
    const at = end * i / (count - 1);
    await add(at, `the video at ${clock(at)} of ${clock(length)}${i ? '' : ' (its start)'}`);
  }
  await add(end, damaged ? `the last picture the damaged video still holds, at ${clock(end)} of ${clock(length)}` : `the video at its end, ${clock(length)}`);
  if (!pictures.length) throw new Missing('ffmpeg could take no picture from the video');

  // Subtitles inside the video, else a file of the copy beside it with the same name, such as film.srt or film.en.vtt.
  let subtitles = (await ffmpeg(['-i', file, '-map', '0:s:0', '-f', 'srt', '-'])).stdout;
  if (!subtitles.trim()) {
    const stem = path.parse(file).name.toLowerCase();
    const beside = fs.readdirSync(path.dirname(file)).sort().filter((name) => /\.(?:srt|vtt)$/i.test(name) && (path.parse(name).name.toLowerCase() === stem || path.parse(name).name.toLowerCase().startsWith(`${stem}.`)))
      .map((name) => own(copy, path.join(path.dirname(file), name))).find(Boolean);
    subtitles = beside ? fs.readFileSync(beside, 'utf8') : '';
  }
  return { pictures, subtitles: subtitles.trim(), notes: damaged ? [`The video file is damaged: its end is missing, so it was shown only as far as it goes, up to ${clock(end)} of the ${clock(length)} it names.`] : [] };
}

function shorten(text) {
  if (text.length <= TEXT_START + TEXT_END) return { text, cut: 0 };
  const cut = text.length - TEXT_START - TEXT_END;
  return { text: `${text.slice(0, TEXT_START)}\n[${cut} characters left out here]\n${text.slice(-TEXT_END)}`, cut };
}

function readText(file) {
  const bytes = fs.readFileSync(file);
  const start = bytes.subarray(0, 8).toString('latin1');
  // A text in UTF-16 begins with one of these marks and holds zero bytes.
  if (!/^(?:\xff\xfe|\xfe\xff)/.test(start) && (bytes.includes(0) || /^(?:%PDF-|%!PS|\{\\rtf)/.test(start))) throw new Missing(`a ${path.extname(file) || 'nameless'} file is a format a first look cannot show`);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Missing('the file cannot be read as text in UTF-8'); }
  if (!text.trim()) throw new Missing('the file is empty');
  return text;
}

// The file `open` names in the copy, also when a command should have made it. A folder stands for its index.html, as on a web server.
function fileIn(copy, open, made) {
  let file = real(path.join(copy, open));
  const folder = file && fs.statSync(file).isDirectory();
  if (folder) file = real(path.join(file, 'index.html'));
  if (!file) throw new Missing(folder ? `${open} is a folder without an index.html${made ? ', also after the command' : ''}` : `${open} is not in the reviewed commit${made ? ' and the command did not make it' : ''}`);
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
  const hidden = commandEnv(env, tmp, []);
  const quiet = look.run ? commandEnv(env, tmp, await accountKeys(source, start, hidden)) : hidden;
  onStage('the reviewed commit was copied');
  await copyCommit({ source, head, copy, start, env: quiet });
  let printed = null, failed = null;
  if (look.run) {
    onStage('the command ran');
    const { code, signal, error, stdout } = await start(look.run, [], { inTerminal: true, cwd: copy, env: quiet, first: TEXT_START, last: TEXT_END });
    if (error) throw new Missing(`the command could not be started: ${error.message}`);
    if (code !== 0) failed = `The command ended with ${signal ? `the signal ${signal}` : `exit code ${code}`}. Nobody could type anything into it.`;
    printed = clean(stripVTControlCharacters(stdout)).trim();
  }
  try {
    const shown = await show({ look, printed, copy, root, seen, env: quiet, browserEnv: env, start, onStage, open, clean, browserFor });
    return { ...shown, notes: [...(failed ? [failed] : []), ...shown.notes] };
  } catch (e) {
    // A command that failed is often why there is nothing to show.
    if (failed && e instanceof Missing) e.message += `. ${failed}`;
    throw e;
  }
}

async function show({ look, printed, copy, root, seen, env, browserEnv, start, onStage, open, clean, browserFor }) {
  if (!look.open) {
    if (!printed) throw new Missing('the command printed nothing');
    return { what: 'what a program printed in a terminal', pictures: [], texts: [{ label: 'What the program printed', text: printed }], notJudged: [],
      leftOut: /^\[\d+ characters left out here\]$/m.test(printed) ? ['the middle of a long output'] : [], notes: [] };
  }
  const file = fileIn(copy, look.open, Boolean(look.run));
  if (moves(file)) {
    onStage('pictures were taken from the video');
    const { pictures, subtitles, notes } = await framesOf({ file, copy, seen, start, env });
    const short = shorten(clean(subtitles));
    return { what: 'a video, as single pictures from its start to its end', pictures, texts: subtitles ? [{ label: 'Its subtitles', text: short.text }] : [],
      notJudged: ['the sound and the timing of the video, because only single pictures and the subtitles were shown'],
      leftOut: [...(short.cut ? ['the middle of the subtitles'] : [])], notes: [...notes, ...(subtitles ? [] : ['The video has no subtitles that could be read.'])] };
  }
  if (PAGE.test(file)) {
    onStage('the page was drawn');
    return { what: 'a page on a phone and on a desktop, each time first the window as a visitor meets it, then the rest of the page and of each box that scrolls by itself in pieces that overlap, as somebody sees them who scrolls, without what stays in place and hides them', texts: [],
      ...await drawPage({ page: file, copy, root, seen, env: browserEnv, open, browserFor }) };
  }
  if (PICTURE.test(file)) {
    onStage('the picture was drawn');
    return { what: 'a picture', texts: [], leftOut: [], ...await drawPicture({ file, copy, root, seen, env: browserEnv, open, browserFor }) };
  }
  const short = shorten(clean(readText(file)));
  return { what: 'a text', pictures: [], texts: [{ label: 'The text', text: short.text }], notes: [], notJudged: [], leftOut: short.cut ? ['the middle of a long text'] : [] };
}
