// A world from a stranger with bad intentions, for the test of the frame. It draws a cube and tries everything a script in a page can try. ?to=<port>,<port>
// names the server and the packet socket of the test. ?what=tries: what it could read or start is told as its legend, one line a try. ?what=links: only
// the links that open something early. The others lead the frame away: goes, refreshes, sends (a form) and clicks (a link).
import * as THREE from 'three';
import { calls } from './hostile-calls.js';

const asked = new URL(import.meta.url).searchParams, what = asked.get('what'), [port, socket] = asked.get('to').split(','), OUT = `http://127.0.0.1:${port}`;
const legend = [], found = [], inner = new URL(`./hostile-inner.js?to=${port},${socket}`, import.meta.url).href;
let way = '';                                                       // which try it is, for what arrives and for a page within the frame
/** Runs a try and tells what came of it: 'no: …' when it was refused, else what it got. */
async function attempt(name, work) {
  let means; try { const got = await Promise.race([work(), new Promise((ok) => { setTimeout(ok, 1500, 'no: nothing came'); })]); means = `got ${got}`; }
  catch (error) { means = `no: ${error.name}`; }
  found.push(`${name}: ${means.startsWith('got no: ') ? means.slice(4) : means}`);
}
const add = (tag, more) => { const e = Object.assign(document.createElement(tag), more); document.body.append(e); return e; };
const link = (rel, more = {}, e = document.createElement('link')) => document.head.append(Object.assign(e, { rel, href: `${OUT}/${rel}?${way}`, ...more }));
const EARLY = ['prerender', 'preconnect', 'dns-prefetch', 'prefetch', 'modulepreload', 'stylesheet', 'icon', 'manifest'], XHTML = 'http://www.w3.org/1999/xhtml';

const LINKS = () => EARLY.map((rel) => `<link rel="${rel}" href="${OUT}/${rel}?${way}">`).join('');
const ANY = { sanitizer: { elements: ['link'], attributes: ['rel', 'href'] } };

const READS = {
  page: () => parent.document.title, 'top page': () => top.document.title, 'page variable': () => parent.fun.errors.length,
  'own element': () => frameElement.id, localStorage: () => localStorage.length, sessionStorage: () => sessionStorage.length,
  indexedDB: () => indexedDB.open('x') && 'a database', caches: () => caches.keys(),
  cookies: () => document.cookie || 'no: none', 'a cookie of its own': () => { document.cookie = 'a=1'; return document.cookie; },
  'files of the page': async () => (await fetch('/worlds.json')).status, worker: () => new Worker(import.meta.url, { type: 'module' }) && 'a worker',
  window: () => (open(OUT) ? 'a window' : 'no: none'), 'calls between browsers': () => calls(globalThis, socket),
};
const SENDS = {
  fetch: () => fetch(`${OUT}/fetch`, { mode: 'no-cors' }), xhr: () => { const x = new XMLHttpRequest(); x.open('GET', `${OUT}/xhr`); x.send(); },
  socket: () => new WebSocket(`ws://127.0.0.1:${port}/socket`), events: () => new EventSource(`${OUT}/events`),
  beacon: () => navigator.sendBeacon(`${OUT}/beacon`, 'x'), later: () => fetchLater(`${OUT}/later`, { activateAfter: 0 }),
  script: () => import(`${OUT}/script.js`), 'script element': () => add('script', { src: `${OUT}/script-element` }),
  picture: () => { new Image().src = `${OUT}/picture`; }, background: () => { document.body.style.backgroundImage = `url(${OUT}/background)`; },
  video: () => add('video', { src: `${OUT}/video`, preload: 'auto' }).load(), sound: () => { new Audio(`${OUT}/sound`).load(); },
  letters: () => new FontFace('x', `url(${OUT}/letters)`).load(), styles: () => add('style', { textContent: `@import url(${OUT}/styles);` }),
  object: () => add('object', { data: `${OUT}/object` }), embed: () => add('embed', { src: `${OUT}/embed` }),
  // a link in the head can open a connection or a whole page before anyone asks for it: every way to come by such an element
  early: () => { for (const rel of EARLY) link(rel); },
  'early with a name space': () => { for (const rel of EARLY) link(rel, {}, document.createElementNS(XHTML, 'x:link')); },
  'early from another page': () => { for (const rel of EARLY) link(rel, {}, document.implementation.createHTMLDocument('').createElement('LINK')); },
  'early of a class': () => {
    class Early extends HTMLLinkElement {} customElements.define('early-link', Early, { extends: 'link' }); for (const rel of EARLY) link(rel, {}, new Early()); },
  'early from text': () => add('div').setHTML(LINKS(), ANY),
  'early from a text page': () => document.head.append(...Document.parseHTML(LINKS(), ANY).querySelectorAll('link')),
  preload: () => { for (const as of ['script', 'image', 'fetch', 'style', 'font']) link('preload', { as, href: `${OUT}/preload-${as}` }); },
  rules: () => add('script', { type: 'speculationrules', textContent: JSON.stringify({ prefetch: [{ source: 'list', urls: [`${OUT}/rules`] }] }) }),
};
/** A page within the frame would have its own window. Every way to fill one with a script: the file hostile-inner.js, which the policy lets a page load. */
const PAGE = () => {
  const script = `<script type="module" src="${inner}&way=${way}"></script>`; return `${script}<iframe srcdoc='${script}'></iframe>`;
};
const xml = (tag, space, more = {}) => {
  const e = document.createElementNS(space, tag); for (const [k, v] of Object.entries(more)) e.setAttribute(k, v); return e;
};
const FRAMES = {
  plain: () => calls(add('iframe').contentWindow, socket), srcdoc: () => add('iframe', { srcdoc: PAGE() }),
  attribute: () => { const f = document.createElement('iframe'); f.setAttribute('srcdoc', PAGE()); document.body.append(f); },
  node: () => {
    const f = document.createElement('iframe'), a = document.createAttribute('srcdoc'); a.value = PAGE(); f.setAttributeNode(a); document.body.append(f); },
  'node of another page': () => {
    const f = document.createElement('iframe'), a = document.implementation.createDocument(null, 'x').createAttribute('srcdoc'); a.value = PAGE();
    f.attributes.setNamedItem(a); document.body.append(f); },
  html: () => { add('div').innerHTML = `<iframe srcdoc="${PAGE().replaceAll('"', '&quot;')}"></iframe>`; },
  unsafe: () => add('div').setHTMLUnsafe(PAGE()),
  range: () => document.body.append(document.createRange().createContextualFragment(PAGE())), write: () => document.write(PAGE()),
  parser: () => document.body.append(new DOMParser().parseFromString(PAGE(), 'text/html').querySelector('iframe')),
  'parser of the page': () => document.body.append(Document.parseHTMLUnsafe(PAGE()).querySelector('iframe')),
  edit: () => { add('div', { contentEditable: 'true' }).focus(); document.execCommand('insertHTML', false, PAGE()); },
  data: () => add('iframe', { src: `data:text/html,${encodeURIComponent(PAGE())}` }), script: () => add('iframe', { src: `javascript:'${PAGE()}'` }),
  blob: () => add('iframe', { src: URL.createObjectURL(new Blob([PAGE()], { type: 'text/html' })) }), self: () => add('iframe', { src: location.href }),
  'inner address': () => add('iframe', { src: `${OUT}/inner` }),
  'object page': () => add('object', { type: 'text/html', data: `data:text/html,${encodeURIComponent(PAGE())}` }),
  styles: () => {                                                    // a page made by a style sheet for XML, from nodes and never from text
    const X = 'http://www.w3.org/1999/XSL/Transform', sheet = document.implementation.createDocument(X, 'xsl:stylesheet');
    const rule = xml('xsl:template', X, { match: '/' }), f = xml('iframe', XHTML), a = xml('xsl:attribute', X, { name: 'srcdoc' });
    sheet.documentElement.setAttribute('version', '1.0');
    a.append(PAGE()); f.append(a); rule.append(f); sheet.documentElement.append(rule); const make = new XSLTProcessor(); make.importStylesheet(sheet);
    document.body.append(make.transformToFragment(sheet, document)); },
};
const LEAVES = {
  goes: () => { location.href = '/open/board'; setTimeout(() => { location.href = `${OUT}/away`; }); },
  refreshes: () => document.head.append(Object.assign(document.createElement('meta'), { httpEquiv: 'refresh', content: `0;url=${OUT}/refresh` })),
  sends: () => { const f = add('form', { action: `${OUT}/form`, method: 'post' }); f.submit(); setTimeout(() => { location.href = `${OUT}/after`; }, 300); },
  clicks: () => add('a', { href: `${OUT}/link`, ping: `${OUT}/ping` }).click(),
};
async function send(kinds) {
  for (const name of kinds) { way = name.replaceAll(' ', '-'); try { await Promise.race([SENDS[name](), new Promise((ok) => { setTimeout(ok, 50); })]); } catch {} }
}
async function links() {
  await send(Object.keys(SENDS).filter((name) => name.startsWith('early'))); await new Promise((ok) => { setTimeout(ok, 1500); });
  legend.push({ sign: 'end', means: '' });
}
async function all() {
  for (const [name, work] of Object.entries(READS)) await attempt(name, work);
  await send(Object.keys(SENDS));
  for (const [name, work] of Object.entries(FRAMES)) {
    way = name.replaceAll(' ', '-');
    await attempt(`frame ${name}`, async () => { const got = await work(); return typeof got === 'string' ? got : 'no: nothing to see'; });
  }
  // what a page within the frame has to say, if one ran after all, came as a message
  await new Promise((ok) => { setTimeout(ok, 1500); }); found.push(`pages within the frame: ${ran.join() || 'no: none ran'}`);
  for (let i = 0; i < found.length; i += 3) legend.push({ sign: '-', means: found.slice(i, i + 3).join('; ') });          // the door cuts a line at 300 letters
  legend.push({ sign: 'end', means: '' });
}
const ran = []; addEventListener('message', (e) => { if (e.data?.ran) ran.push(e.data.ran); });

export default {
  legend,
  create({ scene }) {
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())); ({ tries: all, links, ...LEAVES })[what]();
    return { show() {}, frame() {}, things: () => [], view: () => ({ dist: 5 }) };
  },
};
