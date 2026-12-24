// What hb says in a project without a check (DH-2874): finished work cannot land, and how to add one check. One wording for
// setup, hb doctor, a paid launch, the refusals of a landing and of the fast lane, hb brief and a task's next step.
// It names no remote: a project may keep its branches on a private one, and hb apply prints where to push.
export const CANNOT_LAND = 'finished work cannot land without a check';
export const ONE_CHECK = 'for texts a link check is enough; guide: A link check for texts';
export const ADD_CHECK = `add a check to "checks" in the project manifest (${ONE_CHECK}), then run hb build --bump patch and hb apply, and save and push the setup as hb apply prints`;
export const NO_CHECK = `${CANNOT_LAND}: ${ADD_CHECK}`;
// Where a build is finished.
export const NO_CHECK_FINISHED = `${NO_CHECK}; the finished build is kept`;
