// world-text.mjs: what the files of a world say about it before any of it runs. Pure: it gets the files and answers in plain words.
//
// It finds what somebody does without thinking of it. Who wants to hide something can hide it from a reader of text: what keeps a world in its place
// is the frame and its policy (policy.mjs), not this.

const KB = 1024, WHOLE = 1024 * KB, PICTURE = 25 * KB, LINES = 600, WIDE = 160;
/** ASIDE: what an author keeps beside a world and a page never loads: notes, tests, pictures from trying it out. */
const OWN = /\.(js|jpg|png)$/, ASIDE = /(^|\/)(pics|critic)\/|\.(md|txt)$|\.test\.mjs$/i;

/** Words that reach out of a world, with what to do instead. A word that the file uses as a name of its own is left alone. */
const REACH = [
  ['fetch|XMLHttpRequest|WebSocket|EventSource|Worker|SharedWorker|RTCPeerConnection|WebTransport|importScripts',
    'asks something outside. All a world needs comes in show(); take this out'],
  ['localStorage|sessionStorage|indexedDB|caches|cookieStore', 'keeps something in the browser. A world remembers nothing; take this out'],
  ['window|parent|top|opener|location|history|navigator|globalThis|self|process',
    'reaches for the page. A world gets all it needs from create(); take this out'],
  ['setTimeout|setInterval|requestAnimationFrame|queueMicrotask',
    'starts a clock of its own, which runs on when the world is gone. Compare with kit.now in frame() instead'],
  ['addEventListener|removeEventListener', 'listens by itself. Pointing and tapping come through things(), kit.marked() and touched()'],
  ['eval|Function', 'makes code out of text, which the frame refuses. Write the code into the file'],
];

/** The text with comments as blanks (`all`) and with comments and the insides of strings as blanks (`code`). Lines keep their numbers. */
export function strip(text) {
  let all = '', code = '', i = 0; const deep = [];                  // deep: open braces of each ${ } we stand in
  const blank = (s) => s.replace(/[^\n]/g, ' '), put = (a, c) => { all += a; code += c; };
  const string = (end) => {                                         // from behind the opening sign to behind the closing one
    let from = i;
    while (i < text.length && text[i] !== end) {
      if (end === '`' && text.startsWith('${', i)) { put(text.slice(from, i), blank(text.slice(from, i))); put('${', '  '); i += 2; deep.push(0); return; }
      i += text[i] === '\\' ? 2 : 1;
    }
    put(text.slice(from, i), blank(text.slice(from, i))); put(end, end); i++;
  };
  while (i < text.length) {
    const c = text[i], two = text.slice(i, i + 2);
    if (two === '//' || two === '/*') {
      const close = two === '//' ? '\n' : '*/', at = text.indexOf(close, i + 2), to = at < 0 ? text.length : two === '//' ? at : at + 2;
      const none = blank(text.slice(i, to));
      put(none, none); i = to; continue;
    }
    if (c === '/' && /(^|[=(,:;!&|?{}[\n+]|return)\s*$/.test(code.slice(-40))) {      // a pattern, not a division
      const m = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/.exec(text.slice(i)); if (m) { put(m[0], blank(m[0])); i += m[0].length; continue; }
    }
    put(c, c); i++;
    if (c === "'" || c === '"' || c === '`') string(c);
    else if (deep.length && c === '{') deep[deep.length - 1]++;
    else if (deep.length && c === '}' && deep[deep.length - 1]-- === 0) { deep.pop(); string('`'); }
  }
  return { all, code };
}
/** Does the file use this word as a name of its own: a constant, a part of one that is taken apart, something handed in, a method? */
const declares = (code, word) => [`\\b(?:const|let|var|function|class)\\s+(?:[{[][^=;]{0,300})?\\b${word}\\b`, `,\\s*${word}\\s*=[^=]`,
  `\\([^()]{0,200}\\b${word}\\b[^()]{0,200}\\)\\s*(?:=>|\\{)`, `\\b${word}\\s*(?:=>|\\([^()]{0,200}\\)\\s*\\{)`].some((p) => new RegExp(p).test(code));

/** Everything in one script that reaches out of the world. */
function reaches(name, text) {
  const { all, code } = strip(text), found = [], at = (index) => `${name}:${code.slice(0, index).split('\n').length}`;
  for (const [words, advice] of REACH) for (const word of words.split('|')) {
    const m = new RegExp(`(?<![.#\\w$])${word}(?![\\w$]|\\s*:)`).exec(code);
    if (m && !declares(code, word)) found.push(`${at(m.index)}: \`${word}\` ${advice}.`);
  }
  for (const m of code.matchAll(/(?<![.\w$])document\b(?!\s*\.\s*createElement\s*\()/g)) found.push(`${at(m.index)}: \`document\` reaches for the page. `
    + 'Only document.createElement(\'canvas\') is allowed, to draw a picture of your own.');
  for (const m of all.matchAll(/createElement\s*\(\s*(?!['"]canvas['"])/g)) {
    found.push(`${at(m.index)}: only 'canvas' may be created; labels and pages are made by the stage.`);
  }
  for (const m of all.matchAll(/(?:https?|wss?|ftp|file):\/\/(?!www\.w3\.org\/)[^\s'"`)]*|(?<=['"`])\/\/[\w.-]+\.\w+/g)) {
    found.push(`${at(m.index)}: the address ${m[0].slice(0, 60)} lies outside the folder and cannot be loaded. Put the file into the folder.`);
  }
  if (/(?<![.\w$])import\s*\(/.test(code)) found.push(`${name}: loads code while it runs. Use a plain import at the top of the file.`);
  for (const m of all.matchAll(/^[ \t]*(?:import\s+(?:[^'"`;]{0,600}?\sfrom\s+)?|export\s+(?:\*|\{[^}]*\})[^'"`;]{0,60}?\sfrom\s+)['"]([^'"\n]+)['"]/gm)) {
    const from = m[1]; if (from === 'three' || /^\.\/(?!.*\.\.)/.test(from) || /^\.\.\/\.\.\/stage\/kit\/[\w-]+\.js$/.test(from)) continue;
    if (/^\.\.\//.test(from) && name.includes('/') && !from.startsWith('../../')) continue;     // from a folder inside the world to its neighbour
    found.push(`${at(m.index)}: imports ${from}. A world may import 'three', files of its own folder and ../../stage/kit/*.js.`);
  }
  return found;
}

/** Width and height of a JPEG, or null. */
export function sizeOfJpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < bytes.length;) {
    if (bytes[i] !== 0xff) return null; const kind = bytes[i + 1];
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return [bytes[i + 7] * 256 + bytes[i + 8], bytes[i + 5] * 256 + bytes[i + 6]];
    i += 2 + bytes[i + 2] * 256 + bytes[i + 3];
  }
  return null;
}

/** files: [{ name, bytes }], names from the folder on. Answers { must, better }, sentences that say what to do, and runs: may its code be played? */
export function readFiles(files) {
  const must = [], better = [], aside = files.filter((f) => ASIDE.test(f.name)), own = files.filter((f) => !ASIDE.test(f.name));
  let runs = own.some((f) => f.name === 'index.js'); if (!runs) must.push('There is no index.js. Copy worlds/_template/index.js and change it.');
  for (const f of own) {
    if (!OWN.test(f.name)) { must.push(`${f.name}: only .js, .jpg and .png are loaded. Take it out, or write what it holds into a .js file.`); continue; }
    if (!f.name.endsWith('.js')) continue;
    const text = Buffer.from(f.bytes).toString('utf8'), lines = text.split(/\r?\n/), wide = lines.filter((l) => l.length > WIDE).length;
    const out = reaches(f.name, text), long = lines.length - (lines.at(-1) ? 0 : 1); must.push(...out); if (out.length) runs = false;
    if (long > LINES) better.push(`${f.name} has ${long} lines. Split it by theme: at most ${LINES} are easy to read.`);
    if (wide) better.push(`${f.name}: ${wide === 1 ? 'one line is' : `${wide} lines are`} longer than ${WIDE} characters. Break them.`);
  }
  const whole = own.reduce((n, f) => n + f.bytes.length, 0);
  if (whole > WHOLE) must.push(`The folder holds ${Math.round(whole / KB)} KB. Bring it under ${WHOLE / KB} KB: draw with shapes instead of pictures.`);
  const thumb = files.find((f) => f.name === 'thumb.jpg'), size = thumb && sizeOfJpeg(thumb.bytes);
  if (!thumb) must.push('There is no thumb.jpg. Add a picture of your world, 320 × 200 pixels, so that people can choose it by sight.');
  else {
    if (!size) must.push('thumb.jpg is not a JPEG picture. Save it again as one.');
    else if (size[0] !== 320 || size[1] !== 200) must.push(`thumb.jpg is ${size[0]} × ${size[1]} pixels. Make it 320 × 200.`);
    if (thumb.bytes.length > PICTURE) must.push(`thumb.jpg has ${Math.ceil(thumb.bytes.length / KB)} KB. Bring it under ${PICTURE / KB} KB.`);
  }
  const extra = aside.filter((f) => /(pics|critic)\//.test(f.name));
  if (extra.length) better.push(`Leave pics/ and critic/ out when you give the folder away: ${extra.length} files there are no part of the world.`);
  return { must, better, runs, files: own.length, bytes: whole };
}
