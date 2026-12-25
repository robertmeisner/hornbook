// What a 3D world of Fun mode may be (DH-2936): its files, its size, what it says about itself, and the names that are taken. The build, hb validate, the
// panel and the check in components/fun-worlds/tools take the rules from here. Pure, and without an import: the part of the check in which a world runs may
// read this one file of src/ and no other.

/** The worlds that come with hb. Their names stay taken while a project has them off; test/fun-worlds-own.test.mjs compares them with the folder. */
export const SHIPPED = ['_template', 'city', 'first-light', 'marbles', 'planet', 'popup', 'reef'];
/** The backgrounds a world can name in world.json, each a file of components/fun-worlds/sounds. A world keeps its name for good, so none is ever renamed. */
export const BACKGROUNDS = ['water', 'paper', 'city', 'space', 'wood', 'morning'];
/** Letters of a name and of a sentence, as they fit where a world is chosen, and how much a world may weigh. */
const NAME = 24, ABOUT = 90, KB = 1024;
export const WHOLE = 1024 * KB;
const LOADED = /\.(js|jpg|png)$/, SAFE = /^([\w-][\w.-]*\/)*[\w-][\w.-]*$/;
/** What an author keeps beside a world and a page never loads: notes, a licence, tests, pictures from trying it out, and what begins with a dot. */
const ASIDE = /(^|\/)((pics|critic)\/|\.|licen[cs]e[^/]*$)|\.(md|txt)$|\.test\.mjs$/i;

/** Lies this file only beside the world? It is not counted, so the world may not load it either. */
export const isAside = (name) => ASIDE.test(name);

/** Why this file cannot be a part of a world, as a sentence that says what to do, or null. `name` counts from the folder of the world on. */
export function fileFault(name) {
  if (name === 'world.json') return null;
  if (!LOADED.test(name)) return `${name}: only .js, .jpg and .png are loaded. Take it out, or write what it holds into a .js file.`;
  return SAFE.test(name) ? null : `${name}: a file name may hold the letters a to z, digits, dots, - and _. Give the file another name.`;
}

/** Why a world of so many bytes is too large, or null. */
export const sizeFault = (bytes) => (bytes > WHOLE ? `The folder holds ${Math.round(bytes / KB)} KB. Bring it under ${WHOLE / KB} KB: draw with shapes instead of pictures.` : null);

/** The worlds among these files: the folder itself when index.js lies in it, or else each folder in it that has one. Answers { id, folder, files } each. */
export function worldsIn(id, files) {
  const inside = files.flatMap((name) => /^([^/]+)\/index\.js$/.exec(name)?.[1] ?? []).filter((name) => !isAside(`${name}/index.js`));
  const found = files.includes('index.js') ? [[id, '']] : inside.map((name) => [name, `${name}/`]);
  return found.map(([own, folder]) => ({ id: own, folder, files: files.filter((f) => f.startsWith(folder)).map((f) => f.slice(folder.length)).filter((f) => !isAside(f)) }));
}

/** Why no added world may have this name, or null. `plain` is what the address of Fun mode calls the page without a world. */
export function nameFault(id) {
  if (!/^[\w-]+$/.test(id)) return `the name of a world may hold the letters a to z, digits, - and _, and “${id}” has something else; rename its folder`;
  if (SHIPPED.includes(id)) return `the world ${id} comes with hb, so its name is taken; give your world another one`;
  return id === 'plain' ? 'plain is the name of the page without a world; give your world another one' : null;
}

/**
 * What world.json says: { name, about, sound, better, wrong }. wrong are sentences that say what to do, and the panel offers no world with one of them;
 * better are such sentences about a world that is offered all the same. sound is the background, null for none or one this hb does not know.
 */
export function readAbout(bytes) {
  let said = null; try { said = JSON.parse(Buffer.from(bytes ?? '').toString('utf8')); } catch { /* the sentence below says it */ }
  if (!said || typeof said !== 'object') return { name: '', about: '', sound: null, better: [], wrong: [bytes ? 'world.json cannot be read. Write it as { "name": "…", "about": "…" }.'
    : 'There is no world.json. Write down the name of your world and one sentence about it: { "name": "…", "about": "…" }.'] };
  const text = (key) => (typeof said[key] === 'string' ? said[key].trim() : ''), name = text('name'), about = text('about'), wrong = [];
  for (const [key, value, most] of [['name', name, NAME], ['about', about, ABOUT]]) {
    if (!value) wrong.push(`world.json: \`${key}\` is missing. Write ${key === 'name' ? 'what your world is called' : 'one sentence about your world'}.`);
    else if (value.length > most) wrong.push(`world.json: \`${key}\` has ${value.length} letters. Bring it to ${most} or fewer.`);
  }
  const known = said.sound === undefined || BACKGROUNDS.includes(said.sound);
  return { name, about, sound: known ? said.sound ?? null : null, wrong,
    better: known ? [] : [`world.json: \`sound\` names the background “${said.sound}”, which this hb does not know, so your world has none. Known are ${BACKGROUNDS.join(', ')}.`] };
}
