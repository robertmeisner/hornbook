// DH-2954: the texts a person copies out of hb ui and hands to an agent, from plain facts to plain text. The page that
// shows one escapes it like any other text.

/** `task` is one sentence, `steps` follow the reading, and `done` says how a person or an agent sees that it is done. */
export const agentPrompt = ({ project, task, guide, steps, done }) => [
  `In the project ${project}: ${task}`,
  '',
  ...[`First read hb guide${guide ? `, then hb guide ${guide}` : ''}.`, ...steps].map((step, i) => `${i + 1}. ${step}`),
  '',
  `Done when: ${done}`,
  'Ask me before anything that costs money, publishes something or needs a sign-in.',
].join('\n');

/** What a person fills in, so that the page can mark it. */
export const BLANKS = { project: '[name of the project]', address: '[address of the world]', wish: '[what you want to see]' };

/** The two texts of Live's list of worlds; without a project the person names it. */
export const worldPrompts = (project = BLANKS.project) => [
  { name: 'Add a world from an address', text: agentPrompt({
    project, task: `add the 3D world at ${BLANKS.address} to Live.`, guide: 'ui-fun-worlds',
    steps: [
      'Clone it into an empty folder outside the project, read its README, licence and code, and look at it with hb world look <folder>. This shows it in a closed frame.',
      'Tell me what you found. hb world check <folder> runs its code outside that frame, so run it only when you trust the code.',
      'In the project, run hb component add <id> worlds --git <address> with a short id, then hb upgrade.',
    ],
    done: 'hb doctor --all lists the world, and Live in hb ui offers it under 3D worlds.',
  }) },
  { name: 'Make a new world from a wish', text: agentPrompt({
    project, task: `make a new 3D world for Live that shows ${BLANKS.wish}.`, guide: 'ui-fun-worlds',
    steps: [
      'In the project, run hb world new <folder> with a short name and follow the steps it prints, one change at a time.',
      'Show me the world with hb world look <folder> before you add it, and ask me where my wish leaves something open.',
      'Run hb component add <id> worlds --local ./<folder>, then hb upgrade.',
    ],
    done: 'hb world check <folder> finds nothing that must be changed, and Live in hb ui offers the world under 3D worlds with its own picture and name.',
  }) },
];

const sentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);
/** The text for one repair of Setup, as repairsOf (src/ui-setup-repairs.mjs) lists it. */
export const repairPrompt = (project, { what, step, check }) => agentPrompt({
  project, task: `repair this: ${sentence(what)}`, steps: [`Take this step: ${step}`, 'Run the check below. If the fault is still there, tell me what you saw.'],
  done: check ?? 'hb doctor no longer reports it, and Setup in hb ui no longer lists it after a restart of the dashboard.',
});
