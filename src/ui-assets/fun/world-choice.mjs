// Which 3D world of Fun mode a page opens (DH-2895), without the document. The address names one, or else the choice kept
// in this browser counts; a name nobody knows gives the plain page.
import { addressOf } from './world-draw.mjs';

/**
 * `asked` is the world in the address and `kept` the last choice, each null without one; `told` is what the server says
 * of the worlds, `project` the one the page shows, null for all. Answers { world }, { to } for a page that has to be
 * opened in place of this one, or {} for the plain page.
 */
export function choiceOf({ asked, kept, told, project }) {
  const world = told.worlds.find((w) => w.id === (asked ?? kept));
  // An example that was kept counts only while it is still offered.
  if (!world || (asked === null && !world.offered)) return {};
  return project === null ? { to: addressOf(world.project ?? told.projects[0], world.id) } : { world };
}
