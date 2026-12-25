// frame.js: the inside of the frame in which the stage and the worlds run. The frame has no origin, no network and no way to the page but one channel:
// what the page wishes comes in here and becomes a call of the stage; what the stage has to say goes out as a message of messages.js.
import { finishedWork } from './finished.js';
import { isWish } from './messages.js';
import { makeStage } from './stage.js';

// A world draws and does nothing else. The policy of the frame closes the network, but calls from browser to browser do not ask it, so the ways to make one
// go before any world is loaded. A page within the frame would have them again. The policy (tools/policy.mjs) forbids to make one from text, but it does not
// see one that a style sheet for XML makes from nodes, so that goes too.
for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport', 'XSLTProcessor']) delete globalThis[name];

// A link in the head opens a connection or a whole page ahead of time, and no policy of the page is asked. The list of connections (tools/policy.mjs) stops
// that in a browser that knows it. For the others nobody gets such an element: not by its name, not as a class of its own and not from text that asks no
// trusted type. The name is read from the element that was made, with calls kept from before the world, so no trick with a word or a prototype helps.
delete globalThis.customElements;
for (const home of [Document, Element.prototype, ShadowRoot.prototype]) {
  for (const name of Object.getOwnPropertyNames(home)) if (/^(?!inner|outer|insert|get)\w*HTML/.test(name)) delete home[name];
}
const { apply } = Reflect, nameOf = Object.getOwnPropertyDescriptor(Element.prototype, 'localName').get;
for (const call of ['createElement', 'createElementNS']) {
  const make = Document.prototype[call];
  Document.prototype[call] = function (...asked) {
    const made = apply(make, this, asked); if (apply(nameOf, made, []) === 'link') throw new TypeError('A world cannot make a link element.'); return made;
  };
}

addEventListener('message', (e) => { if (e.source === parent && e.ports[0]) begin(e.ports[0]); }, { once: true });

function begin(port) {
  const say = (type, more) => port.postMessage({ type, ...more }); let stage = null, book = finishedWork([]), walls = [];
  const alive = () => say('alive', { legend: stage.current?.legend, info: stage.info() });
  const wear = (look) => { document.documentElement.style.colorScheme = look; };                 // the same as the page's, or the frame is not see-through
  const on = { point: (hit) => say('point', { hit }), choose: (hit) => say('choose', { hit }), taken: () => say('taken'), lost: () => say('lost'), sound: (name) => say('sound', { name }),
    failed: ({ id, reason }) => say('failed', { id, words: reason }), world: (id) => { alive(); say('world', { id }); } };
  const hear = {
    open({ worlds, look, still, calm, beat }) {
      const canvas = document.querySelector('canvas'), labels = document.getElementById('labels'); wear(look);
      try {
        stage = makeStage({ canvas, labels, look, still, calm, walls: () => walls, on,
          worlds: worlds.map((w) => ({ ...w, load: () => import(w.file) })) });
      } catch (error) { console.error(error); say('lost'); return; }  // no 3D here
      setInterval(alive, beat); alive();
    },
    async world({ id, ask }) { await stage.world(id); alive(); say('answer', { ask, hit: null }); },
    work({ items }) { book = finishedWork(items); },                 // all finished work of a project
    more({ items }) { for (const item of items) book.add(item); },   // what was finished since
    state({ state, flows, since, moments, fast }) { stage.show(state, { flows, since, moments, fast, finished: book }); },
    look({ look }) { wear(look); stage.setLook(look); },
    walls(m) { walls = m.walls; },
    point({ id }) { stage.point(id); }, choose({ id }) { stage.choose(id); }, go({ id }) { stage.go(id); }, follow({ id }) { stage.follow(id); },
    light({ ids }) { stage.finished(ids); },
    next({ step, ask }) { say('answer', { ask, hit: stage.next(step) }); },
    where({ id, ask }) { const at = stage.where(id); say('answer', { ask, hit: at && { id, ...at } }); },
  };
  port.onmessage = ({ data }) => { if (isWish(data) && (stage || data.type === 'open')) hear[data.type](data); };
}
