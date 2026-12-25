// check-world.mjs: is this folder a world? It reads the files, then plays every sample moment to the world with a stand-in for the drawing, and says in
// plain words what to do. No browser, no network. `hb world check <folder>` runs check(), which answers 1 while something must be changed; hb validate
// asks checkWorld() about the worlds a project added.
//
// The code of a stranger runs here outside the frame. So it runs only when its text reaches for nothing, in a process of its own that may read the
// worlds' code and nothing else, write nothing and start nothing. That is a fence and not the wall that the frame is: check only what you would run.
import fs from 'node:fs';
import path from 'node:path';
import { playCommand } from './play-command.mjs';
import { runChild } from './run-child.mjs';
import { isAside, readFiles } from './world-text.mjs';

const SHARED = path.dirname(fs.realpathSync(import.meta.dirname)), PATIENCE = 60e3;
const NOT_PLAYED = 'It was not played yet, because of the points above. Change them first and check again.';

/** Every file from the folder on. What is no part of the world is named and not read, and neither is what a link leads to. */
function filesOf(folder) {
  return fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() || e.isSymbolicLink()).map((e) => {
    const file = path.join(e.parentPath, e.name), name = path.relative(folder, file).split(path.sep).join('/'), link = e.isSymbolicLink() && !isAside(name);
    return { name, link, bytes: link || isAside(name) ? null : fs.readFileSync(file) };
  });
}
/** Where three.js lies: as the import map of frame.html says. */
const threeFile = () => path.resolve(SHARED, /"three":\s*"([^"]+)"/.exec(fs.readFileSync(path.join(SHARED, 'frame.html'), 'utf8'))[1]);

async function play(folder) {
  const { file, args, options } = playCommand({ node: process.execPath, shared: SHARED, folder, three: threeFile(), env: process.env, patience: PATIENCE });
  const { stdout, stderr, late } = await runChild(file, args, options);
  const line = stdout.split('\n').findLast((l) => l.startsWith('{"must"')); if (line) return JSON.parse(line);
  const why = late ? `It did not come to an end within ${PATIENCE / 1000} seconds: look for a loop that never ends.`
    : `It broke off: ${/^\w*Error.*$/m.exec(stderr)?.[0] ?? 'nobody knows why'}`;
  return { must: [why], better: [] };
}
/** The browser's engine does not say where a mistake of grammar is when it loads a file for another one. Asked for one file alone, node says the line. */
async function grammar(files) {
  const found = [];
  for (const { name, bytes } of files) {
    const { stderr } = await runChild(process.execPath, ['--check', '--input-type=module', '-'], { input: bytes, timeout: PATIENCE });
    const line = /^\[stdin\]:(\d+)/m.exec(stderr), words = /^SyntaxError: (.+)$/m.exec(stderr);
    if (line && words) found.push(`${name}:${line[1]}: ${words[1]}. The file cannot be read as JavaScript: look at this line and the one before.`);
  }
  return found;
}

/**
 * Everything the check has to say about the world in `folder`: { must, better, files, bytes, told }. Its code is played only when its text is clean and
 * `play` allows it, which is for a world somebody here answers for; files: what is known of it already, as filesOf() answers it.
 */
export async function checkWorld(folder, { play: may = true, files = filesOf(folder) } = {}) {
  const links = files.filter((f) => f.link).map((f) => `${f.name} is a link to another place and is not taken along. Put the file itself into the folder.`);
  const known = files.filter((f) => !f.link), read = readFiles(known), runs = read.runs && !links.length;
  // Bun has no fence around a program, so under it a world is only read.
  const seen = !may || process.versions.bun ? { must: [], better: [] } : runs ? await play(folder) : { must: [NOT_PLAYED], better: [] };
  if (seen.unread) {
    const places = await grammar(known.filter((f) => f.name.endsWith('.js') && !isAside(f.name))); if (places.length) seen.must = places;
  }
  return { must: [...links, ...read.must, ...seen.must], better: [...read.better, ...seen.better], files: read.files, bytes: read.bytes, told: seen.told };
}

/** The command: says all of that about the folder `given` and answers how it ends. */
export async function check(given) {
  if (!given || !fs.statSync(given, { throwIfNoEntry: false })?.isDirectory()) { console.log('Say which folder: hb world check <the folder of your world>'); return 2; }
  const folder = fs.realpathSync(given), name = path.basename(folder), { must, better, files, bytes, told } = await checkWorld(folder);
  const list = (title, points) => { if (points.length) console.log(`\n${title}\n${points.map((p) => `  - ${p}`).join('\n')}`); };
  console.log(`${name}: ${files} ${files === 1 ? 'file' : 'files'}, ${Math.round(bytes / 1024)} KB.${told ? ` ${told}` : ''}`);
  list('This must be changed:', must); list('This would be better:', better);
  console.log(must.length ? `\n“${name}” is not ready yet.` : `\n“${name}” keeps the rules. Now look at it in the closed frame: hb world look ${given}`);
  return must.length ? 1 : 0;
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(import.meta.filename)) process.exitCode = await check(process.argv[2]);
