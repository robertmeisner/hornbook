// check-world.mjs <folder>: is this folder a world? It reads the files, then plays every sample moment to the world with a stand-in for the drawing,
// and says in plain words what to do. No browser, no network. It ends with 1 while something must be changed.
//
// The code of a stranger runs here outside the frame. So it runs only when its text reaches for nothing, in a process of its own that may read the
// worlds' code and nothing else, write nothing and start nothing. That is a fence and not the wall that the frame is: check only what you would run.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { playCommand } from './play-command.mjs';
import { readFiles } from './world-text.mjs';

const SHARED = path.dirname(fs.realpathSync(import.meta.dirname)), PATIENCE = 60e3;
const NOT_PLAYED = 'It was not played yet, because of the points above. Change them first and check again.';

function filesOf(folder) {
  return fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
    const file = path.join(e.parentPath, e.name); return { name: path.relative(folder, file).split(path.sep).join('/'), bytes: fs.readFileSync(file) };
  });
}
/** Where three.js lies: as the import map of frame.html says. */
const threeFile = () => path.resolve(SHARED, /"three":\s*"([^"]+)"/.exec(fs.readFileSync(path.join(SHARED, 'frame.html'), 'utf8'))[1]);

function play(folder) {
  const { file, args, options } = playCommand({ node: process.execPath, shared: SHARED, folder, three: threeFile(), env: process.env, patience: PATIENCE });
  return new Promise((ok) => {
    execFile(file, args, { ...options, windowsHide: true }, (error, out) => {
      const line = out.split('\n').findLast((l) => l.startsWith('{"must"')); if (line) { ok(JSON.parse(line)); return; }
      const why = error?.killed ? `It did not come to an end within ${PATIENCE / 1000} seconds: look for a loop that never ends.`
        : `It broke off: ${/^\w*Error.*$/m.exec(String(error?.message))?.[0] ?? 'nobody knows why'}`;
      ok({ must: [why], better: [] });
    });
  });
}

const given = process.argv[2] && path.resolve(process.argv[2]);
if (!given || !fs.statSync(given, { throwIfNoEntry: false })?.isDirectory()) {
  console.log('Say which folder: node components/fun-worlds/tools/check-world.mjs components/fun-worlds/worlds/<your world>'); process.exit(2);
}
const folder = fs.realpathSync(given), name = path.basename(folder), read = readFiles(filesOf(folder));
const seen = read.runs ? await play(folder) : { must: [NOT_PLAYED], better: [] };
const must = [...read.must, ...seen.must], better = [...read.better, ...seen.better];
const list = (title, points) => { if (points.length) console.log(`\n${title}\n${points.map((p) => `  - ${p}`).join('\n')}`); };
console.log(`${name}: ${read.files} ${read.files === 1 ? 'file' : 'files'}, ${Math.round(read.bytes / 1024)} KB.${seen.told ? ` ${seen.told}` : ''}`);
list('This must be changed:', must); list('This would be better:', better);
console.log(must.length ? `\n“${name}” is not ready yet.`
  : `\n“${name}” keeps the rules. Now look at it in the closed frame: node test/fun-stage-page.mjs prints an address.`);
process.exitCode = must.length ? 1 : 0;
