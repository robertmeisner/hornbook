// Runs inside a page a first look draws (first-look-page.mjs), put there before the page's own scripts. It opens what scrolls by
// itself, goes once down the page, takes away what covers content while the page moves, and compares at the end what a visitor can reach
// with what was to be seen in the pictures, so that a gap has a name also on a page nobody thought of.
export const KEY = '__hbFirstLook';

export function inPage(key) {
  // A web component may close its inside to others; here each one stays open to be looked at.
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (options) { return attach.call(this, { ...options, mode: 'open' }); };
  if (window !== window.top) return;

  // The most windows one box is opened to. A list that makes its rows as they come into view would else make all of them.
  const MOST_WINDOWS = 20;
  const REPLACED = new Set(['IMG', 'svg', 'CANVAS', 'VIDEO', 'IFRAME', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'OBJECT', 'EMBED']);
  // The height of the slices a picture or an area of colour is looked at in, and how far a box may scroll without a name for it.
  const SLICE = 20, LITTLE = 8;
  const stays = new Set(), hidden = new Set(), opened = new Set(), grown = new Set(), late = new Map(), cut = new Map();
  // What a visitor can reach and what a picture showed, as the parts (lines of a text, slices of a picture) of each text or element.
  const met = new Map(), pictured = new Map(), ids = new WeakMap();
  // The highest opacity each element had where a visitor met it, and what the first picture showed.
  const clearest = new WeakMap(), first = [];
  // The boxes that had a height when the page was opened, and how far the page can be moved sideways.
  const high = new WeakSet();
  let before = new Map(), source, locked = { x: false, y: false }, across = Infinity, below = false, scrolled = false, count = 0;

  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const css = (e) => getComputedStyle(e);
  const set = (e, styles) => { for (const [name, value] of Object.entries(styles)) e.style.setProperty(name, value, 'important'); };
  const up = (e) => e.assignedSlot ?? e.parentElement ?? e.getRootNode().host ?? null;
  const within = (e, outer) => { for (; e; e = up(e)) if (e === outer) return true; return false; };
  function* all(from = document) { for (const e of from.querySelectorAll('*')) { yield e; if (e.shadowRoot) yield* all(e.shadowRoot); } }
  const shown = (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const inWindow = (r) => r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
  // A closed menu waits beside the page, where nobody can move it.
  const aside = (r) => r.right <= 0 || r.left >= across;
  // Whether `e` lies in a closed part, one without height or width that cuts off what it holds, or has no width itself. What is
  // placed on its own is cut off only from the element it is placed in outwards. A mere wrapper has no box that could cut.
  function shut(e) {
    let { position } = css(e);
    if (!e.getBoundingClientRect().width) return true;
    for (let p = up(e); p && p !== document.body && p !== html(); p = up(p)) {
      const s = css(p);
      if (s.display === 'contents' || position === 'fixed' || (position === 'absolute' && s.position === 'static')) continue;
      const { width, height } = p.getBoundingClientRect();
      if (s.overflowY !== 'visible' && !(width && height)) return true;
      ({ position } = s);
    }
    return false;
  }
  const plain = (text) => text.replace(/\s+/g, ' ').trim();
  const begins = (text) => `begins with "${text.length > 60 ? `${text.slice(0, 60)}…` : text}"`;
  const quote = (e) => { const text = plain(e.innerText ?? e.textContent ?? ''); return text ? `, which ${begins(text)}` : ''; };

  // Everything can be found by its place, also what lets a click through to what lies under it. A picture that does so, such as
  // a grain over the page, hides nothing.
  const sheet = (rules) => { const made = new CSSStyleSheet(); made.replaceSync(`* { ${rules} }`); return made; };
  const FOUND = sheet('pointer-events: auto !important'), OPEN = sheet('scroll-snap-type: none !important; scroll-behavior: auto !important; content-visibility: visible !important');
  const TRIED = 'data-hb-longer', LONGER = new CSSStyleSheet();
  // A picture has no content of its own to make longer.
  LONGER.replaceSync(`[${TRIED}]::after { content: '' !important; display: block !important; position: static !important; float: none !important; height: 9999px !important; max-height: none !important; transition: none !important } :is(img, svg, canvas, video, iframe, object, embed, input, select, textarea)[${TRIED}] { box-sizing: border-box !important; padding-bottom: 100px !important; transition: none !important }`);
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
  // Whether `bar` covers one of `things`.
  function covers(bar, things) {
    for (const a of area(bar)) for (const { e, r } of things) {
      const left = Math.max(a.left, r.left, 0), right = Math.min(a.right, r.right, innerWidth), top = Math.max(a.top, r.top, 0), bottom = Math.min(a.bottom, r.bottom, innerHeight);
      if (right - left < 2 || bottom - top < 2 || within(e, bar)) continue;
      const all = stack((left + right) / 2, (top + bottom) / 2);
      const upper = all.findIndex((s) => within(s, bar)), lower = all.findIndex((s) => within(s, e));
      if (upper >= 0 && (lower < 0 || upper < lower)) return true;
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
  // The parts a picture shows that ends `right` and reaches from `top` to `bottom` in the window. No point beyond the window can
  // be asked for what lies there; a wide page is only checked for what cuts it off.
  function* visible(top, bottom, right) {
    for (const part of parts(top, bottom)) {
      const [x, y] = middle(part.r);
      if (x >= 0 && x <= right && (x < innerWidth && y < innerHeight ? on(part.e, x, y) === null : uncut(part.e, x, y))) yield part;
    }
  }
  // Keeps in mind what a picture showed: what was there before it was taken and is there still. What came or went meanwhile may
  // not be in it.
  function picture(top, bottom, right) {
    const now = new Map();
    for (const { e, key, i } of visible(top, bottom, right)) now.set(key, (now.get(key) ?? new Map()).set(i, opacity(e)));
    for (const [at, entry] of before) {
      const both = [...entry.parts].filter(([i]) => now.get(entry.key)?.has(i));
      if (!both.length) continue;
      const shown = new Map(pictured.get(at)?.parts);
      for (const [i, was] of both) shown.set(i, Math.max(shown.get(i) ?? 0, Math.min(was, now.get(entry.key).get(i))));
      pictured.set(at, { ...entry, parts: shown });
    }
  }
  // Whether no box from `e` itself up to `outer` cuts off that point.
  function uncut(e, x, y, outer = null) {
    for (let p = e; p && p !== outer && p !== document.body && p !== html(); p = up(p)) {
      const r = p.getBoundingClientRect();
      if (css(p).overflow !== 'visible' && (x < r.left || x > r.right || y < r.top || y > r.bottom)) return false;
    }
    return e.checkVisibility({ visibilityProperty: true });
  }
  // The parts of something a visitor can reach that are in no picture. A text that is there no longer, or that a page wrote anew
  // after its picture was taken, counts by its words.
  const there = ([at, { key }]) => key.isConnected && id(key) === at;
  function missing(entry) {
    const [at, { words, parts: reached }] = entry, now = there(entry);
    if (now && pictured.has(at)) return [...reached.keys()].filter((i) => !clear(pictured.get(at), i));
    const shown = (p) => p[1].words.includes(words) && [...p[1].parts.keys()].some((i) => clear(p[1], i)) && !(now && there(p));
    return (now || words) && !(words && [...pictured].some(shown)) ? [...reached.keys()] : [];
  }

  const html = () => document.documentElement;
  const unstick = (e) => { set(e, { position: 'relative', inset: 'auto' }); stays.delete(e); };
  const size = () => {
    const root = document.scrollingElement ?? html();
    const ends = [...opened, ...grown].map((e) => e.getBoundingClientRect().bottom + scrollY);
    return { width: locked.x ? innerWidth : Math.max(innerWidth, root.scrollWidth), height: Math.ceil(locked.y ? Math.max(innerHeight, ...ends) : Math.max(innerHeight, root.scrollHeight)), window: innerHeight, across: visualViewport.width };
  };
  const go = async (y) => { scrollTo(0, y); await frames(); };

  const inner = (e) => { if (e.tagName !== 'IFRAME') return e; try { return e.contentDocument?.scrollingElement ?? e; } catch { return e; } };
  const rest = (e) => (e.clientHeight || high.has(e) ? inner(e).scrollHeight - e.clientHeight : 0);
  const scrollsBox = (e, side) => e !== source && e !== html() && !/^(?:TEXTAREA|SELECT|INPUT)$/.test(e.tagName) && (e.tagName === 'IFRAME' || /auto|scroll/.test(css(e)[side])) && shown(e);

  // Keeps in mind what no picture will show of `e` and all it holds.
  function name(e) {
    for (const box of [e, ...all(e.shadowRoot ?? e)]) {
      if (!shown(box) || aside(box.getBoundingClientRect())) continue;
      const say = (what) => { if (!shut(box)) cut.set(what, [...(cut.get(what) ?? []), box]); };
      if (scrollsBox(box, 'overflowY') && rest(box) > LITTLE) say(`the rest of a box that scrolls by itself${quote(box)}`);
      if (scrollsBox(box, 'overflowX') && inner(box).scrollWidth > box.clientWidth + LITTLE && box.clientWidth) say(`the rest of a box that scrolls sideways${quote(box)}`);
      if (box.tagName === 'TEXTAREA' && rest(box) > LITTLE) say('the rest of a long text field');
      if (box.tagName === 'SELECT' && (box.multiple || box.size > 1) && rest(box) > LITTLE) say(`the rest of a list of choices${quote(box)}`);
      if (box.tagName === 'IFRAME' && inner(box) === box && box.scrolling !== 'no' && box.clientWidth > LITTLE && box.clientHeight > LITTLE) say('what a frame that cannot be looked into may hold beyond its edge');
    }
  }

  Object.defineProperty(window, key, { value: {
    size,
    // Goes to a height of the page and returns how far down the window came.
    async go(y) { await go(y); return scrollY; },
    // Comes before every picture; the one it was taken for is then kept in mind by picture(), the first window by open().
    before(from = scrollY, to = from + visualViewport.height, right = visualViewport.width) {
      letsThrough ??= new WeakSet([...all()].filter((e) => css(e).pointerEvents === 'none'));
      adopt(FOUND);
      before = new Map();
      for (const part of visible(from - scrollY, to - scrollY, right)) keep(before, part);
    },
    picture: (from, to, right) => picture(from - scrollY, to - scrollY, right),
    // Whether something still moves towards an end or a picture in the window is not there yet.
    moving: () => document.getAnimations().some((a) => a.playState === 'running' && a.timeline === document.timeline && Number.isFinite(a.effect?.getComputedTiming().endTime))
      || [...document.images].some((i) => !i.complete && inWindow(i.getBoundingClientRect())),
    // The page itself wants to go elsewhere or to load again after a while. It stays as the visitor met it.
    stay() { if (document.querySelector('meta[http-equiv="refresh" i]')) window.stop(); },

    // Keeps in mind what the first window showed and makes each box that scrolls as high as what it holds.
    open() {
      scrolled = scrollY > 1;
      const elements = [...all()];
      adopt(OPEN);
      // The first picture holds less than the window when a phone shows a wider page in its full size.
      picture(0, visualViewport.height, visualViewport.width);
      first.push(...pictured.values());
      scrollTo({ top: 0, behavior: 'instant' });

      // The window takes over how the root element scrolls, or, where that says nothing, how the body does.
      const own = css(html());
      source = document.body && own.overflowX === 'visible' && own.overflowY === 'visible' ? document.body : html();
      const closed = (value) => /hidden|clip/.test(value);
      locked = { x: closed(css(source).overflowX), y: closed(css(source).overflowY) };
      below = locked.y && Math.max(html().scrollHeight, document.body?.scrollHeight ?? 0) > innerHeight + 20;

      across = size().width;
      const boxes = new Set(elements.filter((e) => scrollsBox(e, 'overflowY') && !aside(e.getBoundingClientRect()) && !shut(e))), closedBoxes = new Set(), lifted = new Set(), things = content(), tops = new Map();
      for (const e of boxes) if (e.clientHeight) high.add(e);
      // Nobody has to see it now: what lies in a box that scrolls can be reached.
      for (const part of parts(-Infinity, Infinity)) {
        const [x, y] = middle(part.r);
        let box = part.e;
        while (box && !(boxes.has(box) && rest(box) > LITTLE)) box = up(box);
        const r = box?.getBoundingClientRect();
        if (r && x > r.left && x < r.right && !aside(part.r) && uncut(part.e, x, y, box)) reach(part);
      }
      const layerOf = (e) => { let layer = null; for (let p = e; p; p = up(p)) if (css(p).position === 'fixed') layer = p; return layer; };
      const moving = content(true).filter(({ e }) => !layerOf(e));
      // A box in a layer that stays in place grows only when the layer hides nothing and has room below; then it moves with the page.
      const lift = (e) => {
        const layer = layerOf(e);
        if (!layer || lifted.has(layer)) return true;
        const r = layer.getBoundingClientRect();
        if (covers(layer, things) || moving.some(({ r: other }) => other.bottom > r.bottom && other.left < r.right - 2 && other.right > r.left + 2)) return false;
        set(layer, { position: 'absolute', inset: 'auto', top: '0px', left: '0px', margin: '0px', 'box-sizing': 'border-box', width: `${r.width}px`, height: `${r.height}px`, 'max-height': 'none' });
        const now = layer.getBoundingClientRect();
        set(layer, { top: `${r.top - now.top}px`, left: `${r.left - now.left}px` });
        lifted.add(layer);
        return true;
      };
      // Only what is opened grows. What stands beside it in a grid keeps the height a visitor sees, unless its row grows with what
      // it holds. That is tried with longer content before anything is opened, because no style says so: one cell of each row at a
      // time, as each time costs a layout of the page.
      const cells = new Map(), rows = new Map(), held = new Map();
      for (const box of boxes) for (let p = up(box); p; p = up(p)) if (/grid/.test(css(p).display)) cells.set(p, []);
      for (const e of elements) {
        let grid = up(e);
        while (grid && css(grid).display === 'contents') grid = up(grid);
        const { height, position, display } = css(e);
        if (cells.has(grid) && !/absolute|fixed/.test(position) && !/none|contents/.test(display)) cells.get(grid).push({ e, height, r: e.getBoundingClientRect() });
      }
      adopt(LONGER);
      for (const [grid, beside] of cells) {
        rows.set(grid, css(grid).gridTemplateRows);
        const inRow = new Map(), turns = [];
        for (const cell of beside) {
          const n = inRow.get(cell.r.top) ?? 0;
          inRow.set(cell.r.top, n + 1);
          (turns[n] ??= []).push(cell);
        }
        for (const turn of turns) {
          for (const { e } of turn) e.setAttribute(TRIED, '');
          for (const cell of turn) cell.keeps = cell.e.getBoundingClientRect().height <= cell.r.height + 1;
          for (const { e } of turn) e.removeAttribute(TRIED);
        }
      }
      // A row of a grid may keep its height whatever it holds, and what grew would lie under the row below. Rows grow only into
      // the height a grid has left, so it gets no height of its own.
      const loosen = (grid) => {
        const { height } = css(grid);
        for (const { e, height: high, keeps } of cells.get(grid)) {
          if (!keeps || opened.has(e) || grown.has(e)) continue;
          held.set(e, [e.style.getPropertyValue('height'), e.style.getPropertyPriority('height')]);
          set(e, { height: high });
        }
        set(grid, { 'grid-template-rows': rows.get(grid).replace(/[\d.]+px/g, 'minmax($&, auto)'), height: 'max-content', 'min-height': height, 'max-height': 'none', transition: 'none' });
        if (/^column/.test(css(up(grid) ?? grid).flexDirection)) set(grid, { flex: '0 0 auto' });
      };
      // From the innermost box outwards, again until nothing changes: a box that grew needs room in all that hold it.
      elements.reverse();
      for (let pass = 0, changed = true; pass < 6 && changed; pass++) {
        changed = false;
        for (const e of elements) {
          if (!(boxes.has(e) || grown.has(e)) || closedBoxes.has(e) || rest(e) <= 1) continue;
          if (boxes.has(e) && !opened.has(e)) {
            if (!lift(e)) { closedBoxes.add(e); continue; }
            for (let p = e; p && p !== html() && p !== document.body; p = up(p)) if (!tops.has(p)) tops.set(p, p.getBoundingClientRect().top);
            inner(e).scrollTop = 0;
            opened.add(e);
          }
          for (let p = up(e); p && p !== html(); p = up(p)) {
            if (grown.has(p)) continue;
            if (held.has(p)) p.style.setProperty('height', ...held.get(p));
            if (rows.has(p)) loosen(p);
            grown.add(p);
          }
          const most = MOST_WINDOWS * innerHeight, height = parseFloat(css(e).height) + rest(e);
          if (height > most) closedBoxes.add(e);
          set(e, { height: `${Math.min(height, most)}px`, 'max-height': 'none', transition: 'none' });
          // In a column the space the others leave would win over the height; in a row the same would change the width.
          const parent = up(e);
          if (parent && /^column/.test(css(parent).flexDirection)) set(e, { flex: '0 0 auto' });
          changed = true;
        }
      }
      // What grew upwards, as a sheet at the lower edge does, comes back to where it began, the outermost first.
      for (const e of elements.reverse()) {
        const was = tops.get(e), top = e.getBoundingClientRect().top;
        if (!(top < -1 && was > top + 1)) continue;
        const { transform } = css(e);
        set(e, { transform: `translateY(${was - top}px)${transform === 'none' ? '' : ` ${transform}`}`, transition: 'none' });
        for (let p = up(e); p && p !== html() && p !== document.body; p = up(p)) if (closed(css(p).overflowY)) set(p, { 'overflow-x': 'clip', 'overflow-y': 'visible' });
      }
      // What sticks and is higher than the window, or was opened, is never seen whole there.
      for (const e of elements) if (css(e).position === 'sticky' && (e.getBoundingClientRect().height > innerHeight + 1 || [...opened].some((box) => within(box, e)))) unstick(e);
    },

    // Once down the page, so that what comes late is there. Finds what stays in the window meanwhile, whatever keeps it there.
    async walk() {
      const places = () => new Map([...all()].map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => inWindow(r) && r.height < innerHeight * 3));
      let last = places();
      for (let stop = 0; stop < 40; stop++) {
        const from = scrollY;
        meet();
        await go(from + innerHeight * 0.8);
        await wait(100);
        const after = places();
        if (scrollY - from > 50) for (const [e, r] of after) {
          if (e === document.body || e === html() || !last.has(e) || Math.abs(last.get(e).top - r.top) > 2) continue;
          let outer = up(e);
          while (outer && !stays.has(outer)) outer = up(outer);
          if (!outer) stays.add(e);
        }
        last = after;
        if (scrollY + innerHeight < size().height - 1 && scrollY > from) continue;
        // The end may be the moment to load more.
        await wait(400);
        if (scrollY + innerHeight >= size().height - 1 || scrollY <= from) break;
      }
      meet();
      await go(0);
      // What the page had to fetch first may come only now.
      await wait(Math.max(100, 2000 - performance.now()));
      meet();
    },
    // The height of the page from which on something is in no picture yet.
    start() {
      let start = scrolled ? 0 : visualViewport.height;
      for (const entry of met) {
        const left = missing(entry), { key } = entry[1];
        if (!left.length || !key.isConnected) continue;
        const box = key.nodeType === 3 ? null : key.getBoundingClientRect(), rects = box ? null : linesOf(key);
        for (const i of left) { const top = box ? box.top + i * SLICE : rects[i]?.top; if (top !== undefined) start = Math.min(start, Math.max(0, top + scrollY)); }
      }
      return Math.floor(start);
    },

    // Takes away what stays in place and covers content where the page stands now; what sticks goes back to its own place in the
    // page. Returns whether there was any.
    uncover() {
      // Nothing under an open dialog can be found by its place. Its end is no news for the page.
      for (const e of all()) if (e.inert) e.inert = false;
      let behind = false;
      for (const dialog of document.querySelectorAll('dialog:modal')) {
        name(dialog);
        addEventListener('close', (event) => event.stopImmediatePropagation(), { capture: true, once: true });
        dialog.close();
        behind = true;
      }
      // What lay behind a dialog could not be met before.
      if (behind) meet();
      const things = content();
      let found = false;
      for (const e of all()) if (/fixed|sticky/.test(css(e).position)) stays.add(e);
      for (const bar of stays) {
        if (hidden.has(bar) || !bar.isConnected || !shown(bar) || !covers(bar, things)) continue;
        found = true;
        if (css(bar).position === 'sticky') { unstick(bar); continue; }
        hidden.add(bar);
        if (!first.some((entry) => within(entry.e, bar) && [...entry.parts.keys()].some((i) => clear(entry, i)))) late.set(bar, quote(bar));
        name(bar);
        set(bar, { opacity: '0', transition: 'none', animation: 'none' });
      }
      // One of several cards that stick on top of each other is covered itself.
      if (!found) for (const bar of stays) {
        if (css(bar).position !== 'sticky' || !things.some(({ e, r }) => within(e, bar) && on(e, ...middle(r)) && !within(on(e, ...middle(r)), bar))) continue;
        unstick(bar);
        found = true;
      }
      return found;
    },

    // What is in no picture although a visitor can reach it. `gaps` are heights of the page that are named already.
    async unseen(gaps) {
      await go(0);
      meet();
      name(html());
      const named = [...[...cut.values()].flat(), ...late.keys()], texts = [];
      let joined = false;
      for (const entry of met) {
        const { e, key, text } = entry[1];
        if (!text) continue;
        const left = missing(entry);
        if (!left.length) { joined = false; continue; }
        const rects = linesOf(key), heights = left.map((i) => rects[i]?.top + scrollY);
        if (named.some((box) => within(e, box)) || heights.every((y) => gaps.some(([from, to]) => y >= from && y <= to))) continue;
        if (joined) texts.push(`${texts.pop()} ${text}`); else texts.push(text);
        joined = true;
      }
      return [...(below && !opened.size ? ['what lies below the first window, because the page does not scroll there'] : []), ...cut.keys(),
        ...[...late.values()].map((words) => `a part that stays in place and is not in the first picture${words}`), ...texts.map((text) => `text that ${begins(text)}`)];
    },
  } });
}
