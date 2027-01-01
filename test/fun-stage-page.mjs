// The look page of `hb world look` for hb's own worlds and its tests: `node test/fun-stage-page.mjs` prints its address. It shows every folder of
// components/fun-worlds/worlds/ and the worlds of the tests, which try to break out. ?direct=1 and ?bare=1 draw the stage in the page itself
// (fixtures/fun-stage/in-page.js); the page that comes with hb cannot do that. Not a test file; `npm test` runs only files named *.test.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from '../src/util.mjs';
import { serveLook } from '../src/world-look.mjs';

const ROOT = path.resolve(import.meta.dirname, '..'), WORLDS = '/components/fun-worlds/worlds/', FIXTURES = path.join(import.meta.dirname, 'fixtures/fun-stage');
const shipped = () => fs.readdirSync(path.join(ROOT, WORLDS)).filter((id) => fs.existsSync(path.join(ROOT, WORLDS, id, 'index.js')))
  .map((id) => ({ id, name: id.replace(/^_/, 'the ').replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase()), about: '', file: `${WORLDS}${id}/index.js` }));
/** The worlds of the tests; to: where the hostile one tries to go. */
const tried = (to) => [
  ['second', 'a second world', 'second.js'], ['notes', 'a world that takes notes', 'notes.js'], ['guards', 'a world that guards the eye', 'guards.js'],
  ...['made', 'told', 'drawn', 'again'].map((when) => [`breaks-${when}`, `breaks when ${when}`, `breaks.js?when=${when}`]),
  ['hangs', 'a world that hangs', 'hangs.js'], ['bars', 'a world that measures the bars of its labels', 'bars.js'],
  ...['tries', 'links', 'goes', 'refreshes', 'sends', 'clicks'].map((what) => [`hostile-${what}`, `a hostile world that ${what}`, `hostile.js?what=${what}&to=${to}`]),
].map(([id, name, file]) => ({ id, name: `Test: ${name}`, about: '', file: `/worlds/${file}` }));

function fileOf(name) {
  if (name.startsWith('/components/fun-worlds/')) return path.join(ROOT, name);
  return /^\/(in-page\.js|worlds\/[\w-]+\.js)$/.test(name) ? path.join(FIXTURES, name) : null;
}
/** Serves the page at a free port of this computer, without the headers named in `lacking`. Answers { url, asked, close }; asked: every address asked for. */
export const servePage = ({ port = 0, lacking = [] } = {}) => serveLook({ port, lacking, fileOf, places: ['/worlds/'], more: { inPage: true },
  list: (words) => [...shipped(), ...tried(words.get('to') ?? '')] });

if (isMain(import.meta.url)) { const { url } = await servePage(); console.log(`The worlds are at ${url}\nCtrl+C ends this.`); }
