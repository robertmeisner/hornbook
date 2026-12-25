// A stub document for test/ui-live.test.mjs (DH-1687); not a test file. It parses the plain HTML a test writes (no
// comments, no raw text but scripts, which it keeps) into elements and text nodes, and answers the selectors the live
// script uses: a comma list of compounds of a tag, `#id`, `.class` and `[attr]` or `[attr="value"]`, with descendants.
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'wbr']);
const unescape = (v) => v.replace(/&(amp|quot|lt|gt|#39);/g, (_, n) => ({ amp: '&', quot: '"', lt: '<', gt: '>', '#39': "'" })[n]);

function compound(sel) {
  const m = /^([a-z][\w-]*)?((?:#[\w-]+|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\])*)$/.exec(sel.trim());
  if (!m) throw new Error(`the stub answers no selector ${sel}`);
  const parts = [...m[2].matchAll(/#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)];
  return (e) => e.nodeType === 1 && (!m[1] || e.tag === m[1]) && parts.every(([, id, cls, attr, value]) => (id ? e.attrs.id === id
    : cls ? e.classList.contains(cls) : attr in e.attrs && (value === undefined || e.attrs[attr] === value)));
}
// A selector as a test on an element: each comma part's compounds, the last on the element, the others on its ancestors.
function matcher(selector) {
  const lists = selector.split(',').map((s) => s.trim().split(/\s+/).map(compound));
  return (e) => lists.some((list) => {
    if (!list.at(-1)(e)) return false;
    let i = list.length - 2;
    for (let x = e.parentNode; x && i >= 0; x = x.parentNode) if (list[i](x)) i -= 1;
    return i < 0;
  });
}

const text = (value, parent) => ({ nodeType: 3, nodeValue: value, parentNode: parent, get textContent() { return this.nodeValue; } });

export function element(tag, attrs = {}, parent = null) {
  const e = {
    nodeType: 1, tag, attrs, parentNode: parent, childNodes: [], scrollLeft: 0,
    classList: {
      contains: (c) => (e.attrs.class ?? '').split(/\s+/).includes(c),
      add: (c) => { if (!e.classList.contains(c)) e.attrs.class = `${e.attrs.class ?? ''} ${c}`.trim(); },
      toggle: (c, on) => { const has = e.classList.contains(c); if (on ?? !has) e.classList.add(c); else e.attrs.class = (e.attrs.class ?? '').split(/\s+/).filter((x) => x && x !== c).join(' '); return on ?? !has; },
    },
    get children() { return e.childNodes.filter((n) => n.nodeType === 1); },
    get open() { return 'open' in e.attrs; },
    set open(v) { if (v) e.attrs.open = ''; else delete e.attrs.open; },
    get textContent() { return e.childNodes.map((n) => n.textContent).join(''); },
    set textContent(v) { e.childNodes = [text(String(v), e)]; },
    set innerHTML(v) { e.replaceChildren(...parse(v).childNodes); },
    getAttribute: (n) => (n in e.attrs ? e.attrs[n] : null),
    hasAttribute: (n) => n in e.attrs,
    setAttribute: (n, v) => { e.attrs[n] = String(v); },
    removeAttribute: (n) => { delete e.attrs[n]; },
    listeners: {},
    addEventListener: (type, fn) => { e.listeners[type] = fn; },
    matches: (sel) => matcher(sel)(e),
    closest: (sel) => { const m = matcher(sel); for (let x = e; x && x.nodeType === 1; x = x.parentNode) if (m(x)) return x; return null; },
    querySelectorAll: (sel) => { const m = matcher(sel), out = []; const walk = (x) => { for (const k of x.children) { if (m(k)) out.push(k); walk(k); } }; walk(e); return out; },
    querySelector: (sel) => e.querySelectorAll(sel)[0] ?? null,
    focus: () => { let r = e; while (r.parentNode) r = r.parentNode; r.activeElement = e; },
    append: (node) => { node.remove(); node.parentNode = e; e.childNodes.push(node); },
    before: (...nodes) => { const p = e.parentNode; for (const n of nodes) { if (n.parentNode) n.parentNode.childNodes = n.parentNode.childNodes.filter((x) => x !== n); n.parentNode = p; } p.childNodes.splice(p.childNodes.indexOf(e), 0, ...nodes); },
    remove: () => { if (e.parentNode) e.parentNode.childNodes = e.parentNode.childNodes.filter((n) => n !== e); e.parentNode = null; },
    replaceChildren: (...nodes) => { for (const n of nodes) { if (n.parentNode) n.parentNode.childNodes = n.parentNode.childNodes.filter((x) => x !== n); n.parentNode = e; } e.childNodes = nodes; },
  };
  parent?.childNodes.push(e);
  return e;
}

// The document of `html`, with the methods of a document the script calls.
export function parse(html) {
  const root = element('#document');
  const stack = [root];
  for (const [, before, close, tag, rest] of html.matchAll(/([^<]*)(?:<(\/?)([a-zA-Z][\w-]*)([^>]*)>|$)/g)) {
    if (before) stack.at(-1).childNodes.push(text(unescape(before), stack.at(-1)));
    if (!tag) continue;
    if (close) { const i = stack.map((x) => x.tag).lastIndexOf(tag); if (i > 0) stack.length = i; continue; }
    const attrs = Object.fromEntries([...rest.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], unescape(m[2] ?? '')]));
    const e = element(tag, attrs, stack.at(-1));
    if (!VOID.has(tag) && !rest.endsWith('/')) stack.push(e);
  }
  root.getElementById = (id) => root.querySelector(`#${id}`);
  root.documentElement = root.querySelector('html') ?? root;
  root.importNode = (node) => node;
  root.listeners = {};
  root.addEventListener = (type, fn) => { root.listeners[type] = fn; };
  root.hidden = false;
  root.activeElement = null;
  return root;
}
