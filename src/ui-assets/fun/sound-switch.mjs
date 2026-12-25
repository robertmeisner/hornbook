// The sound button of a 3D world (DH-2952): off until somebody switches it on, remembered by the browser. Nothing is
// loaded and no engine made before that. The engine rests while sound is off or the tab is hidden, and ends with the world.
const KEPT = 'hb-fun-sound';
// A browser that keeps nothing still plays for this visit.
const kept = () => { try { return localStorage.getItem(KEPT); } catch { return null; } };
const keep = (word) => { try { localStorage.setItem(KEPT, word); } catch { /* see above */ } };

/** `background` is the name a world gave, or null; `changed` is called when the button must be drawn again. */
export function soundSwitch({ background, changed }) {
  const Engine = globalThis.AudioContext;
  let on = Boolean(Engine) && kept() === 'on', ended = false, engine = null, player = null, choose = null, loading = false;
  let pressed = false, woke = -Infinity;                               // when a waiting engine began to run without the button

  // The one rule for when the engine runs. Before a click the browser keeps it waiting.
  function rest() {
    if (!engine || ended) return;
    if (on && !document.hidden) engine.resume().catch(() => {}); else { player?.hush(); engine.suspend().catch(() => {}); }
  }
  async function load() {
    if (loading || player || ended) return;
    loading = true;
    try {
      const [{ soundPlayer }, { soundChooser }] = await Promise.all([import('./sound.mjs'), import('./sound-choice.mjs')]);
      choose = soundChooser(() => performance.now());
      player = await soundPlayer(engine, background);
    } catch (error) {
      if (ended) return;
      console.error(error);
      on = false;                                                      // the button must not say that something is heard
      rest();
      changed();
    } finally { loading = false; }
  }
  function ran() {
    if (engine.state === 'running') { if (!pressed && woke < 0) woke = performance.now(); load(); }
    changed();
  }
  function begin() {
    if (!engine) { engine = new Engine(); engine.addEventListener('statechange', ran); }
    rest();
    if (engine.state === 'running') load();
  }
  const state = () => (!Engine ? null : !on ? 'off' : engine?.state === 'running' ? 'on' : 'waits');
  if (on) begin();
  document.addEventListener('visibilitychange', rest);

  return {
    /** 'off', 'on', 'waits' for a click, or null in a browser that cannot make sound. */
    get state() { return state(); },
    /**
     * While it waits, a press starts the sound and never switches it off: Firefox lets a waiting engine run as soon as the mouse goes down,
     * and the click that follows is still the answer to “waits for a click”.
     */
    press() {
      on = state() !== 'on' || performance.now() - woke < 1000;
      pressed = true;
      woke = -Infinity;
      keep(on ? 'on' : 'off');
      if (on) begin(); else rest();
      if (state() !== 'waits') changed();                              // else the engine is about to run and says so itself
    },
    /** What happens now, as kinds of events; `soft` while the last day is played. Nothing is kept for later. */
    heard(kinds, soft) { if (player && state() === 'on' && !document.hidden) player.play(choose(kinds), soft); },
    close() { ended = true; document.removeEventListener('visibilitychange', rest); engine?.close().catch(() => {}); },
  };
}
