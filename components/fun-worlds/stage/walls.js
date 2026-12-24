// walls.js: the parts of the page that lie over the picture, measured from the corner of the picture. The page's side of the frame and the stage both ask.

/** walls: a selector, or a function that answers with elements or rectangles; from: the rectangle of the picture. Answers rectangles, without empty ones. */
export function wallsOver(walls, from, page = document) {
  const list = typeof walls === 'function' ? walls() : page.querySelectorAll(walls);
  return [...list].map((e) => e.getBoundingClientRect?.() ?? e).filter((b) => b.right - b.left > 1 && b.bottom - b.top > 1)
    .map((b) => ({ left: b.left - from.left, top: b.top - from.top, right: b.right - from.left, bottom: b.bottom - from.top }));
}
