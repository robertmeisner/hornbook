// known.js: which names of things exist, as far as the page has told them. A name that comes out of the frame is held against this. Pure.
import { kindOf } from './label-items.js';

const LONGEST = 160;                                                // letters of a name

export class Known {
  #versions = new Set(); #state = null; #book = null;
  /** The facts as they are now. What a project has released is remembered. */
  told({ state, moments = [], book }) {
    this.#state = state; this.#book = book;
    for (const name of [state.project.release, ...state.others.map((p) => p.release), ...moments.map((m) => m.version)]) if (name) this.#versions.add(name);
  }
  thing(id) {
    if (typeof id !== 'string' || id.length > LONGEST) return false;
    const kind = kindOf(id), key = id.slice(kind.length + 1), state = this.#state, book = this.#book;
    if (kind === 'extra') return key !== ''; if (!state) return false;
    const station = (name) => state.stations.some((s) => s.key === name), is = {
      task: () => state.tasks.some((t) => t.id === id) || Boolean(book.get(key)), agent: () => state.agents.some((a) => a.id === id),
      station: () => station(key), stops: () => station(key), way: () => { const ends = key.split('>'); return ends.length === 2 && ends.every(station); },
      project: () => state.others.some((p) => p.key === key), day: () => book.days.some((d) => d.id === id), version: () => this.#versions.has(key),
      landing: () => id === 'landing' && Boolean(state.landing), needs: () => id === 'needs' && Boolean(state.project.needsYou), done: () => id === 'done',
    };
    return Object.hasOwn(is, kind) && is[kind]();
  }
}
