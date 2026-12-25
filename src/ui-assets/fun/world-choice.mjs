// Which 3D world of Fun mode a page opens (DH-2895), without the document. The address names one, or else the choice kept
// in this browser counts; a name nobody knows gives the plain page, and so does the world of another project.
import { addressOf } from './world-draw.mjs';

/**
 * `asked` is the world in the address and `kept` the last choice, each null without one; `told` is what the server says
 * of the worlds, `project` the one the page shows, null for all. Answers { world }, { to } for a page that has to be
 * opened in place of this one, { elsewhere } for a world that only another project has, or {} for the plain page.
 */
export function choiceOf({ asked, kept, told, project }) {
  const named = (w) => w.id === (asked ?? kept), world = told.worlds.find(named), elsewhere = project !== null && !world && told.elsewhere?.find(named);
  if (elsewhere) return { elsewhere };
  // An example that was kept counts only while it is still offered.
  if (!world || (asked === null && !world.offered)) return {};
  // A world that a project added shows that project only: asked for, it opens there, and kept, it waits for that project.
  if (project !== null || !world.project) return { world };
  return asked === null ? {} : { to: addressOf(world.project, world.id) };
}
