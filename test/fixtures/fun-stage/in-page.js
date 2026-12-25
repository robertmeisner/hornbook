// The stage drawn in the look page itself, without the frame that holds a world back: only for the worlds of hb and of its tests. test/fun-stage-page.mjs
// offers this file to the page; the look page that comes with hb never gets it. direct=1: with labels; bare=1: without a label or a panel.
export async function make({ worlds, asked, picture, shared, ...options }) {
  if (!asked.has('direct') && !asked.has('bare')) return null;
  const add = (name) => picture.appendChild(document.createElement(name)), { makeStage } = await import(`${shared}stage/stage.js`);
  const canvas = add('canvas'), labels = add('div'); labels.id = 'labels'; labels.hidden = document.getElementById('controls').hidden = asked.has('bare');
  return makeStage({ ...options, worlds: worlds.map((w) => ({ ...w, load: () => import(w.file) })), canvas, labels });
}
