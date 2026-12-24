// Where Fun mode tells something (DH-2901), without the document. `rect` is the place of the thing it is about, `w` and
// `h` the size of the notice or bubble, `width` the window's, and `foot` the lower edge of the room: the upper edge of the
// strip of the last day, or the window's where there is no strip.
const ROOM = 8;

// A notice stands at its thing or at the nearest free place above or below; more of them at one place than fit lie over
// each other. `taken` holds the places of the others, each { left, top, w, h }.
export function noticeAt({ rect, w, h, width, foot, taken }) {
  const left = Math.max(ROOM, Math.min(rect.left + ROOM, width - w - ROOM));
  const wish = Math.min(Math.max(ROOM, rect.top - h / 2), foot - h - ROOM);
  const free = (y) => y >= ROOM && y + h <= foot && !taken.some((b) => b.top < y + h && y < b.top + b.h && b.left < left + w && left < b.left + b.w);
  return { left, top: Array.from({ length: 24 }, (_, i) => wish + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * (h + 4)).find(free) ?? wish };
}

// The bubble stands below its thing, or above it where there is no room below.
export function bubbleAt({ rect, w, h, width, foot }) {
  const below = rect.bottom + ROOM + h <= foot || rect.top < h + 2 * ROOM;
  return { left: Math.max(ROOM, Math.min(rect.left, width - w - ROOM)), top: Math.min(below ? rect.bottom + ROOM : rect.top - h - ROOM, foot - h - ROOM) };
}
