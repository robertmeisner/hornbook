// DH-1421: what a workflow and each of its steps are for, written as comment markers Archon ignores:
// `# hb:about <text>` at the top of the file for the workflow, and `# hb:about <text>` with an optional
// `# hb:lane <name>` among the comment lines directly under a step's `- id:` line. A marker anywhere else is ignored.
// DH-3182: a bare `# hb:agent` there says that a script step starts an agent.

const STEP = /^\s+- id: ([\w-]+)/;
const MARKER = /^(\s*)# hb:(about|lane)\b(.*)$/;
const AGENT = /^\s*# hb:agent\s*$/;
// Build-time variant lines (`#hb-jev - id: x`) are steps too, read without their prefix as the build renders them.
const VARIANT = /^([ \t]*)#hb-(?:jev|nojev)\b[ \t]+/;

// { about, steps: { id: { about, lane } } }, null where no text is written, `agent: true` on a marked step; throws on an empty or repeated marker.
export function readAbout(yaml, name = 'workflow') {
  const workflow = { about: null };
  const steps = {};
  let id = null; // the step whose comment lines directly under its `- id:` line are being read
  let beforeSteps = true;
  const set = (target, key, text, who) => {
    if (!text.trim()) throw new Error(`${name}: ${who} has an empty # hb:${key} marker`);
    if (target[key] !== null) throw new Error(`${name}: ${who} has two # hb:${key} markers`);
    target[key] = text.trim();
  };
  for (const raw of yaml.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(VARIANT, '$1');
    const step = line.match(STEP);
    if (step) {
      [, id] = step;
      steps[id] = { about: null, lane: null };
      beforeSteps = false;
      continue;
    }
    const m = line.match(MARKER);
    if (id && AGENT.test(line)) steps[id].agent = true;
    else if (id && m) set(steps[id], m[2], m[3], `step ${id}`);
    else if (beforeSteps && m?.[2] === 'about' && m[1] === '') set(workflow, 'about', m[3], 'the workflow');
    else if (!/^\s*#/.test(line)) id = null;
  }
  return { about: workflow.about, steps };
}

// The parts of a workflow without about text: 'the workflow' and 'step <id>', or [] when every part has one.
export function aboutProblems(name, yaml) {
  const { about, steps } = readAbout(yaml, name);
  return [...(about ? [] : ['the workflow']), ...Object.entries(steps).filter(([, s]) => !s.about).map(([id]) => `step ${id}`)];
}
