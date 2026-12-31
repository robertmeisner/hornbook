// Runs inside a page a first look draws (first-look-page.mjs), put there before the page's own scripts. It looks at the page as a
// visitor does: it scrolls the window and each box that scrolls by itself and changes the size, the place and the overflow of
// nothing. It only takes away what stays in place and hides what scrolls. For everything that scrolls it keeps which part the
// pictures showed, so the next picture begins at the first gap and what is left has a name also on a page nobody thought of.
export const KEY = '__hbFirstLook';

export function inPage(key) {
  // A web component may close its inside to others; here each one stays open to be looked at.
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (options) { return attach.call(this, { ...options, mode: 'open' }); };
  if (window !== window.top) return;

  // What listens for the wheel of a mouse, and for which events each target listens.
  const wheel = new Set(), kinds = new WeakMap(), hear = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, ...how) {
    const target = this ?? window;
    if (!kinds.has(target)) kinds.set(target, new Set());
    kinds.get(target).add(type);
    if (/^(?:mousewheel|wheel|DOMMouseScroll)$/.test(type)) wheel.add(target);
    return hear.call(target, type, ...how);
  };

  // Two pictures of the page share OVERLAP pixels and two of a box BOX_OVERLAP, so no line of text is cut in both. A head that
  // stays in place and is no higher than OVERLAP stays; below it one LINE is shown twice. When at most NEAR pixels would be left,
  // a picture goes straight to the end. The last window before each stop is scrolled in STEPS, as pages change on the way.
  const OVERLAP = 64, BOX_OVERLAP = 32, LINE = 24, NEAR = 40, STEPS = 10;
  const REPLACED = new Set(['IMG', 'svg', 'CANVAS', 'VIDEO', 'IFRAME', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'OBJECT', 'EMBED']);
  // The height of the slices a picture or an area of colour is looked at in, and how much may be in no picture without a name.
  const SLICE = 20, LITTLE = 8;
  const stays = new Set(), hidden = new Set(), late = new Map(), cut = new Map();
  // The parts of everything that scrolls that were in a picture, as pixels from its beginning, and what did not move when asked.
  const ranges = new Map(), stuck = new Set();
  // What a visitor can reach and what a picture showed, as the parts (lines of a text, slices of a picture) of each text or element.
  const met = new Map(), pictured = new Map(), ids = new WeakMap();
  // The highest opacity each element had where a visitor met it, and what the first picture showed.
  const clearest = new WeakMap(), first = [];
  // How far the page can be moved sideways, how far a picture reaches to the right, and what the next one is taken of.
  let across = Infinity, limit = 0, target = null, inFront = false;
  let before = new Map(), count = 0;

  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const css = (e) => getComputedStyle(e);
  const set = (e, styles) => { for (const [name, value] of Object.entries(styles)) e.style.setProperty(name, value, 'important'); };
  const html = () => document.documentElement;
  // The document of a frame that can be looked into, and the frame an element lies in.
  const docOf = (e) => (e.tagName === 'IFRAME' ? e.contentDocument : null);
  const frameOf = (e) => e.ownerDocument.defaultView?.frameElement ?? null;
  const up = (e) => e.assignedSlot ?? e.parentElement ?? e.getRootNode().host ?? frameOf(e);
  const within = (e, outer) => { for (; e; e = up(e)) if (e === outer) return true; return false; };
  function* all(from = document) { for (const e of from.querySelectorAll('*')) { yield e; if (e.shadowRoot) yield* all(e.shadowRoot); } }
  // The same with what lies in frames.
  function* every(from) { for (const e of all(from)) { yield e; const doc = docOf(e); if (doc) yield* every(doc); } }
  // Where an element lies in the window, also one in a frame.
  function rect(e) {
    let r = e.getBoundingClientRect();
    for (let f = frameOf(e); f; f = frameOf(f)) { const o = f.getBoundingClientRect(); r = new DOMRect(r.x + o.x + f.clientLeft, r.y + o.y + f.clientTop, r.width, r.height); }
    return r;
  }
  const shown = (e) => { for (; e; e = frameOf(e)) if (!e.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false; return true; };
  const inWindow = (r) => r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
  // A closed menu waits beside the page, where nobody can move it.
  const aside = (r) => r.right <= 0 || r.left >= across;
  // The boxes that can cut off `e`, the innermost first. What is placed on its own is cut off only from the element it is placed in
  // outwards. A mere wrapper has no box that could cut.
  function* cutters(e) {
    let { position } = css(e);
    for (let p = up(e); p && p !== document.body && p !== html(); p = up(p)) {
      const s = css(p), { body, documentElement } = p.ownerDocument;
      if (p === body || p === documentElement) { position = 'static'; continue; }
      if (s.display === 'contents' || position === 'fixed' || (position === 'absolute' && s.position === 'static')) continue;
      if (p.tagName === 'IFRAME' || s.overflowX !== 'visible' || s.overflowY !== 'visible') yield p;
      ({ position } = s);
    }
  }
  // Whether `e` lies in a closed part, one without height or width that cuts off what it holds, or has no width itself.
  const shut = (e) => !e.getBoundingClientRect().width || [...cutters(e)].some((p) => { const { width, height } = p.getBoundingClientRect(); return !(width && height); });
  const plain = (text) => text.replace(/\s+/g, ' ').trim();
  const begins = (text) => `begins with "${text.length > 60 ? `${text.slice(0, 60)}…` : text}"`;
  const quote = (e) => { const text = plain((docOf(e)?.body ?? e).innerText ?? e.textContent ?? ''); return text ? `, which ${begins(text)}` : ''; };

  // Everything can be found by its place, also what lets a click through to what lies under it. A picture that does so, such as
  // a grain over the page, hides nothing.
  const sheet = (rules) => { const made = new CSSStyleSheet(); made.replaceSync(`* { ${rules} }`); return made; };
  const FOUND = sheet('pointer-events: auto !important'), FREE = sheet('scroll-snap-type: none !important; scroll-behavior: auto !important');
  const adopt = (rules) => { for (const root of [document, ...[...all()].map((e) => e.shadowRoot).filter(Boolean)]) if (!root.adoptedStyleSheets.includes(rules)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, rules]; };
  let letsThrough;

  // Where an element shows words or a picture of its own.
  function words(e) {
    if (REPLACED.has(e.tagName)) return [e.getBoundingClientRect()];
    const range = document.createRange();
    return [...e.childNodes].filter((n) => n.nodeType === 3 && n.data.trim()).flatMap((n) => { range.selectNodeContents(n); return [...range.getClientRects()]; });
  }
  const alpha = (color) => (color === 'transparent' ? 0 : Number(/^(?:rgba\(.*,|.*\/)\s*([\d.]+)\)$/.exec(color)?.[1] ?? 1));
  const painted = (e, least = 0) => { const s = css(e); return s.backgroundImage !== 'none' || alpha(s.backgroundColor) > least; };
  // An empty area of colour is content of its own.
  const isArea = (e) => !e.firstElementChild && !e.shadowRoot && painted(e);
  // Where an element is seen at all: its own area when it has a background, else that of what it holds. A layer over the
  // whole window that holds one small bar is seen only there.
  const area = (e) => (!shown(e) ? [] : painted(e) && e.getBoundingClientRect().height ? [e.getBoundingClientRect()]
    : [...words(e), ...[...(e.shadowRoot ?? e).children].flatMap(area)]);

  // The elements at a point of the window, the uppermost first, also those inside web components.
  const stack = (x, y, root = document) => root.elementsFromPoint(x, y).filter((e) => e.getRootNode() === root).flatMap((e) => (e.shadowRoot ? [...stack(x, y, e.shadowRoot), e] : [e]));
  const opacity = (e) => { let all = 1; for (; e; e = up(e)) all *= css(e).opacity; return all; };
  // Whether nobody sees what lies under `e`.
  const hides = (e) => (/^(?:IMG|VIDEO|IFRAME)$/.test(e.tagName) || (e instanceof SVGGeometryElement && css(e).fill !== 'none') || (letsThrough.has(e) ? alpha(css(e).backgroundColor) > 0.5 : painted(e, 0.5))) && opacity(e) > 0.5;
  const standsStill = (e) => { for (; e; e = up(e)) if (stays.has(e) || /fixed|sticky/.test(css(e).position)) return true; return false; };
  // What lies on the content `e` at a point: an element, null for nothing, or undefined where `e` is not there at all, because a
  // box cuts it off or it is hidden. `through` looks past what stays in place while the page moves.
  function on(e, x, y, through) {
    for (const s of stack(x, y)) {
      if (within(s, e)) return null;
      if (!within(e, s) && hides(s) && !(through && standsStill(s))) return s;
    }
    return undefined;
  }
  // What the window, or the whole page, holds that somebody would miss: words, pictures, and an area of colour without anything in it.
  function content(everywhere = false) {
    const out = [];
    for (const e of all()) {
      if (!e.checkVisibility({ visibilityProperty: true })) continue;
      const rects = words(e);
      if (!rects.length && isArea(e)) rects.push(e.getBoundingClientRect());
      for (const r of rects) if (everywhere || inWindow(r)) out.push({ e, r });
    }
    return out;
  }
  const closed = (value) => /hidden|clip/.test(value);
  // The element that hands its overflow to the window of a document: the root or, where that says nothing, the body.
  function sourceOf(doc) {
    const { overflowX, overflowY } = css(doc.documentElement);
    return doc.body && overflowX === 'visible' && overflowY === 'visible' ? doc.body : doc.documentElement;
  }
  // The same questions for all that scrolls, the window (as the root element), a frame, which is asked inside its document, and a
  // box: how high it is inside and how much of that it shows, where it stands, and whether a visitor can move it.
  function ask(e) {
    const doc = e === html() ? document : docOf(e), root = doc ? doc.scrollingElement ?? doc.documentElement : e, s = css(doc ? sourceOf(doc) : e);
    const view = doc ? doc.defaultView.innerHeight : e.clientHeight, rest = Math.max(0, root.scrollHeight - view);
    // Such a box counts its places from its end.
    const begin = !doc && /flex/.test(s.display) && s.flexDirection === 'column-reverse' ? -rest : 0;
    return {
      view, rest, height: view + rest, at: (doc ? doc.defaultView.scrollY : e.scrollTop) - begin,
      moves: rest > 0 && (doc ? !closed(s.overflowY) && e.scrolling !== 'no' : /auto|scroll/.test(s.overflowY)),
      to: (y) => (doc ? doc.defaultView : e).scrollTo({ top: y + begin, behavior: 'instant' }),
    };
  }
  async function move(e, y) {
    const { at, view, rest } = ask(e), to = Math.min(Math.max(0, y), rest), way = Math.max(-view, Math.min(view, to - at));
    if (Math.abs(way) >= 1) for (let i = 0; i <= STEPS; i++) { ask(e).to(to - way * (1 - i / STEPS)); await new Promise(requestAnimationFrame); }
    await frames();
  }
  const scrollsBox = (e, side) => (e.tagName === 'IFRAME' || (/auto|scroll/.test(css(e)[side]) && !/^(?:TEXTAREA|SELECT|INPUT)$/.test(e.tagName)))
    && e !== e.ownerDocument.documentElement && e !== sourceOf(e.ownerDocument) && shown(e);
  // The boxes and frames a visitor can scroll.
  const boxes = () => [...every(document)].filter((e) => scrollsBox(e, 'overflowY') && ask(e).moves && !aside(rect(e)) && !shut(e));
  // What a visitor sees of a box in the window, and how many pixels of its height lie above that.
  function seen(e) {
    if (e === html()) return { left: 0, top: 0, right: limit, bottom: innerHeight, above: 0, whole: true };
    const r = rect(e), whole = { left: r.left + e.clientLeft, top: r.top + e.clientTop, right: r.left + e.clientLeft + e.clientWidth, bottom: r.top + e.clientTop + e.clientHeight };
    const v = { ...whole };
    for (const o of [{ left: 0, top: 0, right: limit, bottom: innerHeight }, ...[...cutters(e)].map(rect)]) {
      Object.assign(v, { left: Math.max(v.left, o.left), top: Math.max(v.top, o.top), right: Math.min(v.right, o.right), bottom: Math.min(v.bottom, o.bottom) });
    }
    return { ...v, above: v.top - whole.top, whole: v.bottom >= whole.bottom - 1 };
  }
  // Whether something that hides it lies in front of the whole box.
  function behind(e) {
    let outer = e;
    while (frameOf(outer)) outer = frameOf(outer);
    const { left, top, right, bottom } = seen(e), parted = [0.1, 0.5, 0.9];
    return parted.every((i) => parted.every((j) => { const x = left + (right - left) * i, y = top + (bottom - top) * j; return x < innerWidth && on(outer, x, y) !== null; }));
  }
  // The box `e` moves in, the root element for the window, or null for what cannot move at all or stays in place itself.
  function mover(e) {
    for (let p = e; p && p !== document.body && p !== html(); p = up(p)) {
      if (p !== e && scrollsBox(p, 'overflowY') && ask(p).moves) return p;
      if (stays.has(p) || /fixed|sticky/.test(css(p).position)) return null;
    }
    return html();
  }
  // Whether a page that does not scroll on its own box holds the page: the largest one that is not much higher than the window.
  function main() {
    const page = ask(html());
    if (page.moves && page.rest > page.view / 2) return null;
    let most = innerWidth * innerHeight * 0.3, found = null;
    for (const e of boxes()) {
      const { view, rest } = ask(e), { left, top, right, bottom } = seen(e), size = Math.max(0, right - left) * Math.max(0, bottom - top);
      if (rest > NEAR && view < innerHeight * 1.5 && size > most) { most = size; found = e; }
    }
    return found;
  }
  // Whether `e` is placed over `big`, the box that holds the page, and does not move with it.
  function laidOver(e, big) {
    if (!big || css(e).position !== 'absolute') return false;
    const r = e.getBoundingClientRect(), v = seen(big);
    return r.left < v.right - 1 && r.right > v.left + 1 && r.top < v.bottom - 1 && r.bottom > v.top + 1 && !within(big, e) && mover(e) === html();
  }

  // Keeps that a picture showed a part of what scrolls, or takes such a part back.
  function show(e, from, to) {
    const out = [];
    for (const [a, b] of [...(ranges.get(e) ?? []), [from, to]].sort((p, q) => p[0] - q[0])) { if (out.length && a <= out.at(-1)[1]) out.at(-1)[1] = Math.max(out.at(-1)[1], b); else out.push([a, b]); }
    ranges.set(e, out);
  }
  const lose = (e, from, to) => ranges.set(e, (ranges.get(e) ?? []).flatMap(([a, b]) => [[a, Math.min(b, from)], [Math.max(a, to), b]].filter(([p, q]) => q > p)));
  // What was in no picture yet, as pixels from the beginning.
  function gaps(e) {
    const { height, view, moves } = ask(e), out = [];
    let at = 0;
    for (const [a, b] of [...(ranges.get(e) ?? []), [moves ? height : view, Infinity]]) { if (a - at > LITTLE) out.push([at, a]); at = Math.max(at, b); }
    return out;
  }
  // Where the next picture of `e` begins when `from` is the first pixel that was in none.
  function place(e, from, high) {
    const { height } = ask(e), at = from ? from - (e === html() ? OVERLAP : BOX_OVERLAP) : 0;
    return Math.max(0, height - (at + high) <= NEAR ? height - high : at);
  }
  // How many pictures `e` still needs.
  function need(e) {
    if (!e || stuck.has(e)) return 0;
    const { top, bottom } = seen(e), high = bottom - top;
    let n = 0, at = 0;
    if (high > OVERLAP) for (const [a, b] of gaps(e)) for (let from = Math.max(a, at); b - from > LITTLE && n < 99; from = at) { at = place(e, from, high) + high; n++; }
    return n;
  }
  // How far heads that stay in place reach into what is seen of `e`.
  function head(e) {
    const { top, left, right } = seen(e);
    const ends = [...stays].filter((bar) => !hidden.has(bar) && bar.isConnected && !within(e, bar)).flatMap(area)
      .filter((a) => a.top < top + OVERLAP && a.bottom > top && a.bottom <= top + OVERLAP && a.left < right && a.right > left).map((a) => a.bottom - top);
    return Math.max(0, ...ends);
  }
  // Goes on in `e` to the first part that was in no picture or, with the last picture there is for it, to its end.
  async function advance(e, last) {
    const { top, bottom, above } = seen(e), high = bottom - top, left = gaps(e), [from] = left[0], end = left.at(-1)[1];
    let y = place(e, from, high), clip = from ? from - OVERLAP : 0;
    const jump = last && end - (y + high) > LITTLE;
    if (jump) y = end - high;
    await move(e, y - above);
    const over = head(e), under = over && over + LINE;
    // A line under such a head would be cut in the picture before and hidden in this one.
    if (!jump && from && y + under > from) { y = Math.max(0, from - under); clip = Math.min(clip, y); await move(e, y - above); }
    return { e, from: jump ? y : Math.max(y, clip), high, left: String(left) };
  }

  // Whether nobody can go on while `bar` is there: it lies over half the window or more.
  const fills = (bar) => area(bar).some((a) => (Math.min(a.right, innerWidth) - Math.max(a.left, 0)) * (Math.min(a.bottom, innerHeight) - Math.max(a.top, 0)) >= innerWidth * innerHeight / 2);
  const isText = (e) => !REPLACED.has(e.tagName) && !isArea(e);
  // Whether `e` holds words that were in no picture.
  const fresh = (e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim() && !pictured.has(id(n)));
  // Whether `bar` covers one of `things` that moves under it, or words nobody else shows. What a box cuts off is not there, a low
  // head at the top edge covers only what the picture before showed, and words that stay in place too may have been shown already.
  function covers(bar, things) {
    const all = fills(bar);
    for (const a of area(bar)) for (const { e, r } of things) {
      const left = Math.max(a.left, r.left, 0), right = Math.min(a.right, r.right, innerWidth), top = Math.max(a.top, r.top, 0), bottom = Math.min(a.bottom, r.bottom, innerHeight);
      if (right - left < 2 || bottom - top < 2 || within(e, bar)) continue;
      const there = stack((left + right) / 2, (top + bottom) / 2), upper = there.findIndex((s) => within(s, bar)), lower = there.findIndex((s) => within(s, e));
      if (upper < 0 || lower < upper) continue;
      if (letsThrough.has(there[upper]) && !hides(there[upper]) && !words(there[upper]).length) continue;
      const box = mover(e);
      if (all ? box || (isText(e) && fresh(e)) : box && (ask(box).rest > LITTLE ? a.bottom > seen(box).top + OVERLAP : isText(e))) return true;
    }
    return false;
  }

  // The parts of texts, pictures and areas of colour that lie wholly between two heights of the window.
  function* parts(top, bottom) {
    const range = document.createRange(), whole = (r) => r.width > 0 && r.height > 0 && r.top >= top - 1 && r.bottom <= bottom + 1;
    for (const e of all()) {
      const box = e.getBoundingClientRect();
      if (box.bottom < top - innerHeight || box.top > bottom + innerHeight) continue;
      const texts = [...e.childNodes].filter((n) => n.nodeType === 3 && n.data.trim());
      for (const key of texts) {
        range.selectNodeContents(key);
        for (const [i, r] of [...range.getClientRects()].entries()) if (whole(r)) yield { e, key, i, r };
      }
      if (!texts.length && box.width && (REPLACED.has(e.tagName) || isArea(e))) for (let i = Math.max(0, Math.floor((top - box.top) / SLICE)), at; (at = box.top + i * SLICE) < Math.min(bottom, box.bottom); i++) {
        const r = new DOMRect(box.left, at, box.width, Math.min(SLICE, box.bottom - at));
        if (whole(r)) yield { e, key: e, i, r };
      }
    }
  }
  // A text that changed is another one, unless only its numbers did, as while they count up.
  const id = (key) => { if (!ids.has(key)) ids.set(key, ++count); return `${ids.get(key)} ${wordsOf(key)}`; };
  // Asked for each line of a text, and a text may be long.
  const read = new WeakMap();
  function wordsOf(key) {
    if (key.nodeType !== 3) return '';
    if (read.get(key)?.data !== key.data) read.set(key, { data: key.data, words: plain(key.data).replace(/\d[\d.,]*/g, '0') });
    return read.get(key).words;
  }
  // Keeps each part with the opacity it had.
  function keep(map, { e, key, i }) {
    const at = id(key);
    if (!map.has(at)) map.set(at, { e, key, words: wordsOf(key), text: key.nodeType === 3 ? plain(key.data) : '', parts: new Map() });
    map.get(at).parts.set(i, opacity(e));
  }
  // What a visitor can reach. A menu that is closed has no opacity at all; what fades in has a little.
  function reach(part) {
    const now = opacity(part.e);
    if (now <= 0.02) return;
    clearest.set(part.e, Math.max(now, clearest.get(part.e) ?? 0));
    keep(met, part);
  }
  // Whether a picture showed that part of what was `kept` as clearly as a visitor meets it. Some words are always faint.
  const clear = ({ e, parts: kept }, i) => kept.get(i) >= Math.min(0.3, clearest.get(e) ?? 0.3);
  // Asked for once for each text, because a browser works them all out anew every time.
  const linesOf = (text) => { const range = document.createRange(); range.selectNodeContents(text); return range.getClientRects(); };
  const middle = (r) => [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
  // Keeps in mind what a visitor meets where the page stands now, also behind a bar, which the page moves out from under.
  function meet() { for (const part of parts(0, innerHeight)) if (on(part.e, ...middle(part.r), true) === null) reach(part); }
  // The parts that lie in `clip`, a part of the window. No point beyond the window can be asked for what lies there; a wide page is
  // only checked for what cuts it off.
  function* visible(clip) {
    for (const part of parts(clip.top, clip.bottom)) {
      const [x, y] = middle(part.r);
      if (x >= clip.left && x <= clip.right && (x < innerWidth && y < innerHeight ? on(part.e, x, y) === null : uncut(part.e, x, y))) yield part;
    }
  }
  const windowEnds = () => { const { at, view, height, moves } = ask(html()); return !moves || at + view >= height - 1; };
  // Keeps in mind what a picture showed: what was there before it was taken and is there still. What came or went meanwhile may
  // not be in it. A box is shown to its end only when its lower edge was there, or when the page goes no further.
  function picture(clip) {
    const now = new Map();
    for (const { e, key, i } of visible(clip)) now.set(key, (now.get(key) ?? new Map()).set(i, opacity(e)));
    for (const [at, entry] of before) {
      const both = [...entry.parts].filter(([i]) => now.get(entry.key)?.has(i));
      if (!both.length) continue;
      const shown = new Map(pictured.get(at)?.parts);
      for (const [i, was] of both) shown.set(i, Math.max(shown.get(i) ?? 0, Math.min(was, now.get(entry.key).get(i))));
      pictured.set(at, { ...entry, parts: shown });
    }
    for (const e of boxes()) {
      const { at, view, height } = ask(e), v = seen(e), top = Math.max(v.top, clip.top), bottom = Math.min(v.bottom, clip.bottom);
      if (bottom <= top || v.left < clip.left - 1 || v.right > clip.right + 1) continue;
      const from = at + v.above + top - v.top;
      show(e, from, at + view >= height - 1 && bottom >= v.bottom - 1 && (v.whole || windowEnds()) ? height : from + bottom - top);
    }
  }
  // Whether no box cuts off that point of `e`.
  const uncut = (e, x, y) => e.checkVisibility({ visibilityProperty: true })
    && [...(css(e).overflow === 'visible' ? [] : [e]), ...cutters(e)].every((p) => { const r = rect(p); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
  // The parts of something a visitor can reach that are in no picture. A text that is there no longer, or that a page wrote anew
  // after its picture was taken, counts by its words.
  const there = ([at, { key }]) => key.isConnected && id(key) === at;
  function missing(entry) {
    const [at, { words, parts: reached }] = entry, now = there(entry);
    if (now && pictured.has(at)) return [...reached.keys()].filter((i) => !clear(pictured.get(at), i));
    const shown = (p) => p[1].words.includes(words) && [...p[1].parts.keys()].some((i) => clear(p[1], i)) && !(now && there(p));
    return (now || words) && !(words && [...pictured].some(shown)) ? [...reached.keys()] : [];
  }

  const unstick = (e) => { set(e, { position: 'relative', inset: 'auto' }); stays.delete(e); };
  // Ends the scroll lock that came with a dialog or a cover. The frame of an application, in which a box scrolls, has no other.
  function unlock() {
    if (main() || !closed(css(sourceOf(document)).overflowY)) return;
    // Only one of the two may scroll, the root where both were closed.
    if (sourceOf(document) === html()) { set(html(), { 'overflow-y': 'auto' }); if (closed(css(document.body).overflowY)) set(document.body, { overflow: 'visible' }); } else set(document.body, { 'overflow-y': 'auto' });
    if (css(document.body).position === 'fixed') set(document.body, { position: 'static' });
  }
  const size = () => {
    const root = document.scrollingElement ?? html(), { height, view, moves } = ask(html());
    return { width: closed(css(sourceOf(document)).overflowX) ? innerWidth : Math.max(innerWidth, root.scrollWidth), height: moves ? height : view, window: innerHeight, across: visualViewport.width };
  };
  // Where the next picture is taken, in the window.
  function clipOf() {
    // The pictures of what lies in front of the page show the whole window, as the first one does.
    if (!target || inFront) return { left: 0, top: 0, right: visualViewport.width, bottom: visualViewport.height };
    if (target[0].e === html()) return { left: 0, top: target[0].from - scrollY, right: limit, bottom: Math.min(ask(html()).height, target[0].from + target[0].high) - scrollY };
    const all = target.map(({ e }) => seen(e));
    return { left: Math.min(...all.map((v) => v.left)), top: Math.min(...all.map((v) => v.top)), right: Math.max(...all.map((v) => v.right)), bottom: Math.max(...all.map((v) => v.bottom)) };
  }
  const listens = () => [...wheel].some((e) => kinds.get(e).size < 30 && (!(e instanceof Element) || (e.isConnected && shown(e)))) || [window, document, ...all()].some((e) => e.onwheel);

  // Keeps in mind what no picture will show of `e` and all it holds. Boxes of one kind share a line.
  function name(e) {
    const missed = gaps(html()), told = [];
    for (const box of [e, ...every(docOf(e) ?? e.shadowRoot ?? e)]) {
      if (!shown(box) || aside(rect(box))) continue;
      const say = (one, many, words = quote(box)) => {
        if (shut(box)) return;
        const kind = [one, box.tagName, box.getAttribute('class')].join(' ');
        if (!cut.has(kind)) cut.set(kind, { one, many, words, boxes: [] });
        cut.get(kind).boxes.push(box);
      };
      const { top, bottom } = rect(box), { rest } = ask(box);
      if (!stays.has(box) && missed.some(([a, b]) => top + scrollY >= a && bottom + scrollY <= b)) continue;
      if (scrollsBox(box, 'overflowY') && ask(box).moves && !told.some((outer) => within(box, outer))) {
        const [[a, b] = []] = gaps(box), { height } = ask(box);
        const holds = () => quote(box) || [...every(docOf(box) ?? box.shadowRoot ?? box)].some((x) => REPLACED.has(x.tagName) || isArea(x));
        if (b && holds()) {
          told.push(box);
          if (b < height) say(`pixels ${Math.round(a)} to ${Math.round(b)} of ${height} in a box that scrolls by itself`); else say('the rest of a box that scrolls by itself', (n) => `the rest of ${n} boxes that scroll by themselves`);
        }
      }
      const inner = docOf(box)?.scrollingElement ?? box;
      if (scrollsBox(box, 'overflowX') && inner.scrollWidth > box.clientWidth + LITTLE && box.clientWidth) say('the rest of a box that scrolls sideways', (n) => `the rest of ${n} boxes that scroll sideways`);
      if (box.tagName === 'TEXTAREA' && rest > LITTLE) say('the rest of a long text field', (n) => `the rest of ${n} long text fields`, '');
      if (box.tagName === 'SELECT' && (box.multiple || box.size > 1) && rest > LITTLE) say('the rest of a list of choices', (n) => `the rest of ${n} lists of choices`);
      if (box.tagName === 'IFRAME' && !docOf(box) && box.scrolling !== 'no' && box.clientWidth > LITTLE && box.clientHeight > LITTLE) say('what a frame that cannot be looked into may hold beyond its edge', (n) => `what ${n} frames that cannot be looked into may hold beyond their edges`, '');
    }
  }
  const named = () => [...cut.values()].map(({ one, many, words, boxes: { length } }) => (length > 1 ? `${many?.(length) ?? one}${words.replace(', which', ', the first of which')}` : `${one}${words}`));
  // Whether the page has words or pictures below a window that it does not let anybody scroll.
  const below = () => { const { rest, moves } = ask(html()); return rest > 20 && !moves && content(true).some(({ e, r }) => r.top >= innerHeight && !aside(r) && shown(e) && uncut(e, ...middle(r))); };

  // Once down `box`, so that what comes late is there. Finds what stays in the window meanwhile, whatever keeps it there.
  async function walkDown(box) {
    const places = () => new Map([...all()].filter((e) => box === html() || within(e, box)).map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => inWindow(r) && r.height < innerHeight * 3));
    await move(box, 0);
    let last = places();
    for (let stop = 0; stop < 40; stop++) {
      const { at: from, view } = ask(box);
      meet();
      await move(box, from + view * 0.8);
      await wait(100);
      const after = places(), gone = ask(box).at - from;
      if (gone > 50) for (const [e, r] of after) {
        if (e === document.body || e === html() || e === box || !last.has(e) || Math.abs(last.get(e).top - r.top) > 2) continue;
        let outer = up(e);
        while (outer && !stays.has(outer)) outer = up(outer);
        if (!outer) stays.add(e);
      }
      last = after;
      const ends = () => { const { at, rest, moves } = ask(box); return !moves || at >= rest - 1; };
      if (!ends() && gone > 0) continue;
      // The end may be the moment to load more.
      await wait(400);
      if (ends() || gone <= 0) break;
    }
    meet();
    ask(box).to(0);
    await frames();
  }

  Object.defineProperty(window, key, { value: {
    size,
    // Comes before every picture and returns where it is taken, in the page. picture() then keeps what it showed.
    before() {
      letsThrough ??= new WeakSet([...all()].filter((e) => css(e).pointerEvents === 'none'));
      adopt(FOUND);
      before = new Map();
      const clip = clipOf();
      for (const part of visible(clip)) keep(before, part);
      return { x: clip.left + scrollX, y: clip.top + scrollY, width: clip.right - clip.left, height: clip.bottom - clip.top };
    },
    // Returns the words that name the picture.
    picture() {
      const clip = clipOf();
      picture(clip);
      const words = target.map(({ e, from }) => {
        const page = e === html(), { height } = ask(e), v = seen(e);
        const top = page ? from : ask(e).at + v.above, to = page ? clip.bottom + scrollY : top + v.bottom - v.top;
        if (page) show(e, from, to);
        const end = page ? to >= height - 1 : ranges.get(e)?.at(-1)[1] >= height && to > height - (e.clientHeight - (v.bottom - v.top)) - 2;
        return `${page ? '' : `a ${e.tagName === 'IFRAME' ? 'frame' : 'box'} that scrolls by itself${quote(e)}: `}pixels ${Math.round(top)} to ${Math.round(to)} of ${height} from ${page ? 'the' : 'its'} top${end ? ' (the lower end)' : ''}`;
      });
      for (const { e, left } of target) if (String(gaps(e)) === left) stuck.add(e);
      return words.join('; beside it ');
    },
    // Whether something still moves towards an end or a picture in the window is not there yet.
    moving: () => document.getAnimations().some((a) => a.playState === 'running' && a.timeline === document.timeline && Number.isFinite(a.effect?.getComputedTiming().endTime))
      || [...document.images].some((i) => !i.complete && inWindow(i.getBoundingClientRect())),
    // The page itself wants to go elsewhere or to load again after a while. It stays as the visitor met it.
    stay() { if (document.querySelector('meta[http-equiv="refresh" i]')) window.stop(); },

    // Keeps in mind what the first window showed, with each box as it opens.
    open() {
      const elements = [...all()];
      limit = innerWidth;
      picture(clipOf());
      if (visualViewport.height >= innerHeight - 1) show(html(), scrollY, scrollY + innerHeight); else show(html(), scrollY, scrollY + visualViewport.height);
      first.push(...pictured.values());
      adopt(FREE);
      across = size().width;
      for (const e of elements) {
        // Its place would be as high as somebody guessed until it comes into the window.
        if (css(e).contentVisibility === 'auto') set(e, { 'content-visibility': 'visible' });
        // What sticks and is higher than the window is never seen whole there.
        if (css(e).position === 'sticky' && e.getBoundingClientRect().height > innerHeight + 1) unstick(e);
      }
    },

    // Goes on in what scrolls in front of the page, such as a form in a dialog, while `left` holds more pictures than the page
    // itself needs, and returns whether there is one to take.
    async front(left) {
      const things = content(), page = ask(html()), all = boxes(), big = main();
      const over = (e) => { for (let p = e; p; p = up(p)) if (p.matches('dialog:modal') || ((css(p).position === 'fixed' || laidOver(p, big)) && covers(p, things))) return true; return false; };
      const size = (e) => { const v = seen(e); return Math.max(0, v.right - v.left) * Math.max(0, v.bottom - v.top); };
      const under = all.filter((e) => !over(e) && size(e) > innerWidth * innerHeight * 0.3).sort((a, b) => size(b) - size(a))[0];
      // The page needs its first window again, without what lay on it, and then the way down it and down the large box in it. What
      // locked the page goes too, unless such a box moves instead.
      const steps = ({ rest, view }, shared) => Math.ceil(rest / (view - shared));
      const way = 1 + (page.moves || !under ? steps(page, OVERLAP) : 0) + (under ? steps(ask(under), BOX_OVERLAP) : 0);
      const here = left > way ? all.filter((e) => gaps(e).length && !stuck.has(e) && !behind(e) && over(e)) : [];
      inFront = true;
      target = [];
      for (const e of here.filter((e) => !here.some((inner) => inner !== e && within(inner, e)))) target.push(await advance(e, left - way === 1));
      return target.length > 0;
    },

    async walk() {
      await walkDown(html());
      const box = main();
      if (box) await walkDown(box);
      // What the page had to fetch first may come only now.
      await wait(Math.max(100, 2000 - performance.now()));
      meet();
    },
    // The first window showed only the left part of a page that is wider; the pictures now reach `right`.
    widen(right) { limit = right; ranges.clear(); },
    // Takes back what the first picture showed where something was hidden or came later. A picture that a bar covered a little was
    // seen, and what stays in place itself is not looked at again because it changed.
    start() {
      for (const entry of met) {
        const { e, key, parts: { size: all } } = entry[1], left = missing(entry), box = key.nodeType !== 3;
        if (!left.length || !key.isConnected || (box && left.length <= all / 2)) continue;
        const outer = mover(e);
        if (!outer) continue;
        const { top } = seen(outer), { at } = ask(outer), offset = at + (outer === html() ? 0 : seen(outer).above - top), rects = box ? null : linesOf(key), r = box && rect(key);
        for (const i of left) { const y = box ? r.top + i * SLICE : rects[i]?.top; if (y !== undefined) lose(outer, y + offset, (box ? y + SLICE : rects[i].bottom) + offset); }
      }
    },
    // Goes on to the next picture when `left` can still be taken, and returns whether there is one. What scrolls beside each other
    // goes on at the same time, and a box inside another one before it. The page, or the box that holds it, comes first.
    async next(left) {
      inFront = false;
      const page = html(), big = main(), way = need(page), free = left - way - need(big);
      // The next picture of the page itself shows how such a box stands.
      const due = (e) => { const top = rect(e).top + scrollY; return !ranges.get(e)?.length && gaps(page).some(([a, b]) => top >= a && top < b); };
      const open = () => boxes().filter((e) => { const v = seen(e); return v.bottom - v.top > LINE && v.right - v.left > LITTLE && !stuck.has(e) && (v.whole || windowEnds()) && gaps(e).length && !(way && due(e)) && !behind(e); });
      let here = open();
      // The lower edge of the box that holds the page comes into the window first, where nothing is passed over on the way.
      if (big && need(big) && !here.includes(big) && left > way) {
        const over = rect(big).bottom - innerHeight, { above } = seen(big), [[from]] = gaps(big);
        if (over > 0 && ask(page).moves && ask(page).at + over <= ask(page).rest + 1 && above + over <= from) { await move(page, ask(page).at + over); here = open(); }
      }
      if (free <= 0) here = left > way && here.includes(big) ? here.filter((e) => e === big || !within(e, big)) : [];
      here = here.filter((e) => !here.some((inner) => inner !== e && within(inner, e)));
      target = [];
      if (here.length) for (const e of here) target.push(await advance(e, e === big && left - way === 1));
      else if (way) {
        const at = await advance(page, left === 1), end = at.from + at.high;
        // A box that goes on is not cut in two when a picture more is there for it.
        for (const e of left > way ? boxes() : []) {
          const { top, bottom } = rect(e), from = top + scrollY - LITTLE;
          if (gaps(e).length && from < at.from && bottom + scrollY > at.from + OVERLAP && bottom - top < innerHeight - LITTLE && ask(page).height - end > LITTLE) at.from = Math.max(0, from);
        }
        if (at.from + at.high !== end) await move(page, at.from);
        target.push(at);
      }
      meet();
      return target.length > 0;
    },

    // Takes away what stays in place and hides what scrolls where the page stands now; what sticks goes back to its own place in the
    // page. Returns whether there was any.
    uncover() {
      // Nothing under an open dialog can be found by its place. Its end is no news for the page.
      for (const e of all()) if (e.inert) e.inert = false;
      // The page behind something that filled the window was not seen, and may be locked because of it.
      const free = () => { unlock(); ranges.clear(); meet(); };
      let ended = false, found = false;
      for (const dialog of document.querySelectorAll('dialog:modal')) {
        name(dialog);
        addEventListener('close', (event) => event.stopImmediatePropagation(), { capture: true, once: true });
        dialog.close();
        ended = true;
      }
      if (ended) free();
      const big = main();
      for (const e of all()) if (/fixed|sticky/.test(css(e).position) || laidOver(e, big)) stays.add(e);
      // One after the other, because each changes what the next one covers.
      for (let again = true; again;) {
        again = false;
        const things = content();
        for (const bar of stays) {
          if (hidden.has(bar) || bar === document.body || !bar.isConnected || !shown(bar) || !covers(bar, things)) continue;
          again = found = true;
          if (css(bar).position === 'sticky') { unstick(bar); break; }
          hidden.add(bar);
          if (quote(bar) && !first.some((entry) => within(entry.e, bar) && [...entry.parts.keys()].some((i) => clear(entry, i)))) late.set(bar, quote(bar));
          name(bar);
          const filled = fills(bar);
          set(bar, { opacity: '0', transition: 'none', animation: 'none' });
          if (filled) free();
          break;
        }
        // One of several cards that stick on top of each other is covered itself, before a picture showed its words.
        if (!again) for (const bar of stays) {
          if (css(bar).position !== 'sticky' || !things.some(({ e, r }) => within(e, bar) && fresh(e) && on(e, ...middle(r)) && !within(on(e, ...middle(r)), bar))) continue;
          unstick(bar);
          again = found = true;
          break;
        }
      }
      return found;
    },

    // Whether everything was in the first picture.
    whole: () => !listens() && !below() && !gaps(html()).length && !boxes().some((e) => gaps(e).length),
    // What is in no picture although a visitor can reach it.
    async unseen() {
      ask(html()).to(0);
      await frames();
      meet();
      name(html());
      const { height } = ask(html()), left = gaps(html()), told = [...[...cut.values()].flatMap(({ boxes: all }) => all), ...late.keys()], texts = [];
      let joined = false;
      for (const entry of met) {
        const { e, key, text } = entry[1];
        if (!text) continue;
        const lines = missing(entry);
        if (!lines.length) { joined = false; continue; }
        const rects = linesOf(key), places = lines.map((i) => rects[i]).filter(Boolean);
        // Words the page has replaced since have no place any more, and no gap in the page stands for them.
        if (told.some((box) => within(e, box)) || (places.length && places.every((r) => left.some(([from, to]) => r.bottom + scrollY > from && r.top + scrollY < to)))) continue;
        if (joined) texts.push(`${texts.pop()} ${text}`); else texts.push(text);
        joined = true;
      }
      const still = !(ask(html()).moves && ask(html()).rest > LITTLE) && !main();
      return [
        ...left.map(([a, b]) => (b < height - 1 || !ranges.get(html())?.length ? `the page from ${Math.round(a)} to ${Math.round(b)} of ${height} pixels below its top`
          : `what comes below ${Math.round(a)} pixels, because the page ${stuck.has(html()) ? 'did not go there' : 'goes on while somebody scrolls it'}`)),
        ...(below() ? ['what lies below the first window, because the page does not scroll there'] : []),
        ...(still && listens() ? ['what may come when somebody turns the mouse wheel, because nobody turned it'] : []),
        ...named(), ...[...late.values()].map((words) => `a part that stays in place and is not in the first picture${words}`), ...texts.map((text) => `text that ${begins(text)}`),
      ];
    },
  } });
}
