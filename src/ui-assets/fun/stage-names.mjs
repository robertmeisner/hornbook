// The one table of the plain name of each stage of a task, for every view that prints a stage: the server's pages, Live in
// the browser and what a 3D world is told. Commands, receipts, addresses and values scripts read keep the stage's own name.
const NAMES = {
  IDEA: 'Idea', REFINING: 'Refinement', READY: 'Ready', IMPLEMENTING: 'Build', REVIEW: 'Review',
  VERIFY: 'Waiting to land', ACCEPTANCE: 'To accept', DONE: 'Done', CLOSED: 'Closed',
};
// A stage this hb does not know keeps its own name.
export const stageName = (stage) => (Object.hasOwn(NAMES, stage) ? NAMES[stage] : String(stage ?? ''));
// The one place of Live that holds two stages.
export const BUILD_AND_REVIEW = `${NAMES.IMPLEMENTING} and ${NAMES.REVIEW.toLowerCase()}`;
