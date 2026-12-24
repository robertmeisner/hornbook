// check-world.mjs <folder>: is this folder a world? It reads the files, then plays every sample moment to the world with a stand-in for the drawing,
// and says in plain words what to do. No browser, no network. It ends with 1 while something must be changed.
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

/** Every file from the folder on. What is no part of the world is named and not read. */
function filesOf(folder) {
  return fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
    const file = path.join(e.parentPath, e.name), name = path.relative(folder, file).split(path.sep).join('/');
    return { name, bytes: isAside(name) ? null : fs.readFileSync(file) };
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

const given = process.argv[2] && path.resolve(process.argv[2]);
if (!given || !fs.statSync(given, { throwIfNoEntry: false })?.isDirectory()) {
  console.log('Say which folder: node components/fun-worlds/tools/check-world.mjs components/fun-worlds/worlds/<your world>'); process.exit(2);
}
const folder = fs.realpathSync(given), name = path.basename(folder), files = filesOf(folder), read = readFiles(files);
const seen = read.runs ? await play(folder) : { must: [NOT_PLAYED], better: [] };
if (seen.unread) {
  const places = await grammar(files.filter((f) => f.name.endsWith('.js') && !isAside(f.name))); if (places.length) seen.must = places;
}
const must = [...read.must, ...seen.must], better = [...read.better, ...seen.better];
const list = (title, points) => { if (points.length) console.log(`\n${title}\n${points.map((p) => `  - ${p}`).join('\n')}`); };
console.log(`${name}: ${read.files} ${read.files === 1 ? 'file' : 'files'}, ${Math.round(read.bytes / 1024)} KB.${seen.told ? ` ${seen.told}` : ''}`);
list('This must be changed:', must); list('This would be better:', better);
console.log(must.length ? `\n“${name}” is not ready yet.`
  : `\n“${name}” keeps the rules. Now look at it in the closed frame: node test/fun-stage-page.mjs prints an address.`);
process.exitCode = must.length ? 1 : 0;
