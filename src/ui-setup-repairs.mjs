// DH-2883: the Setup view's one list of what needs repair, as pure functions: each thing once, with what is wrong, the
// step that repairs it and whether a person or an agent takes it. It joins the problems How your work runs finds
// (src/ui-setup-jobs.mjs) with what `hb doctor` reports: its next steps, changed files, versions, the Codex hook and the
// warnings that name a fault. The first line, the key signs and the component signs all come from here or from the same
// needs. Nothing here reads a file, and no warning's text passes through.
import { needOf } from './ui-setup-jobs.mjs';

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const agent = (what, step) => ({ what, actor: 'agent', step });
const person = (what, step) => ({ what, actor: 'person', step });

// The faults doctor gives only as a warning, each recognised by how its text starts. Any other warning only counts.
const FAULTS = {
  files: [/^the committed tree \(HEAD\) lacks |^Git holds active\.json but not the active release folder /, agent('Files of the active release are not in Git, so a run that starts from it fails', 'run hb doctor, which gives the git add command for them, and commit them')],
  release: [/^active release \S+ is missing; rebuild required|^active release rebuild failed: /, agent('The active release is missing from this checkout and could not be built again', 'run hb doctor, which tries it again and says why it fails')],
  instructions: [/^project instruction file not committed/, agent('The project instruction file is not committed, so runs do not see it', 'commit AGENTS.md or CLAUDE.md')],
  checks: [/^set checks in /, agent('The project names no checks, so nothing tests a finished task', 'set checks in the manifest, then hb build --bump patch and hb apply')],
  base: [/^\S+ changed since \S+ was built/, agent("The project's setup changed since the release was built, and runs do not use the change yet", 'hb build --bump patch, then hb apply')],
  ownHb: [/^this project keeps its own hb/, agent('This project keeps its own hb, and another one read it', 'npx hb doctor')],
  git: [/^Git \S+ is too old for hb/, person('Git is too old for hb to land a finished task', 'install Git 2.38 or newer')],
};
export const faultsOf = (warnings) => Object.keys(FAULTS).filter((id) => list(warnings).some((w) => typeof w === 'string' && FAULTS[id][0].test(w)));

const HOOK_WAITS = 'project hook (needs /hooks trust)';
const RTK_STEPS = ['claude-rtk-hook', 'claude-rtk-version', 'codex-rtk-hook'];
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// One of doctor's next steps as an entry, or null when nothing the work needs now asks for it. `out` holds the problems of
// How your work runs; a sign-in or a missing program that one of them already names becomes part of that entry.
function ofStep(s, { out, needs, profiles, hookWaits }) {
  if (/-key$/.test(s.id)) return null; // a needed key that is not set is a problem already, read from the page's own environment
  const [, provider, kind] = /^(claude|codex)-(login|cli)$/.exec(s.id) ?? [];
  if (provider) {
    const needed = kind === 'login' ? needs.has(needOf({ kind: 'account', provider, reference: '' })) : [...needs.values()].some((n) => n.signIn.kind === 'account' && n.signIn.provider === provider);
    if (!needed) return null;
    const known = out.find((p) => p.kind === 'account' && p.provider === provider && (kind === 'cli' || !p.reference));
    if (known) {
      if (kind === 'cli') known.what = known.what.replace(/ cannot run: .*$/, () => ` cannot run: ${s.what}`);
      known.step = s.step;
      return null;
    }
  }
  const folder = /^claude-trust-(.+)$/.exec(s.id)?.[1];
  if (folder && !list(profiles.find((p) => obj(p).id === folder)?.routes).some((r) => r.provider === 'claude' && needs.has(needOf({ kind: 'account', provider: 'claude', reference: r.reference })))) return null;
  const component = RTK_STEPS.includes(s.id) || (s.id === 'codex-trust' && hookWaits) ? 'rtk' : /^tool-(.+)$/.exec(s.id)?.[1];
  return { what: upper(s.what), actor: s.actor === 'person' ? 'person' : 'agent', step: s.step, ...(s.check && { check: s.check }), ...(component && { component }) };
}

// Every repair, the problems that stop work first: `[{ what, actor, step, check?, component? }]`. `doctor` is the view's own
// reduction of the report, or undefined while there is none; `work` is howWorkRuns' answer.
export function repairsOf(doctor, work) {
  const out = work.problems.map((p) => ({ ...p }));
  if (!doctor) return out;
  const steps = list(doctor.nextSteps);
  const { codexHook, hookVersion, pin } = obj(doctor.rtk);
  const hookWaits = codexHook === HOOK_WAITS;
  for (const s of steps) {
    const entry = ofStep(s, { out, needs: work.needs, profiles: list(doctor.profiles?.profiles), hookWaits });
    if (entry) out.push(entry);
  }
  if (hookWaits && !steps.some((s) => s.id === 'codex-trust')) out.push({ ...person("The project's Codex hook for RTK waits for a person's trust", 'approve it with /hooks in Codex'), component: 'rtk' });
  if (hookVersion && pin && hookVersion !== pin) out.push({ ...agent(`The project's Codex hook runs rtk ${hookVersion}, not the pinned ${pin}`, 'hb sync'), component: 'rtk' });
  if (doctor.drift > 0) out.push(agent(doctor.drift === 1 ? '1 installed harness file is not as the release has it' : `${doctor.drift} installed harness files are not as the release has them`, 'run hb doctor, which names the command for each file'));
  const v = obj(doctor.versions);
  if (v.merge) out.push(agent('This checkout is behind a newer release on another branch', `${v.merge}, then hb changes and hb start --as <host>:<name>`));
  else if (v.order === 'older') out.push(agent('This hb is older than the one that built the release', 'update hb itself to the hb that built this release (any hb command here prints how)'));
  for (const id of list(doctor.faults)) if (FAULTS[id]) out.push({ ...FAULTS[id][1] });
  return out;
}

// The first line's words. `unknown` says why the list may be incomplete, as { pending, why }, or is null when every
// source was read.
export function verdictOf(items, unknown) {
  const n = items.length;
  const count = `${n} thing${n === 1 ? ' needs' : 's need'} repair`;
  if (!unknown) return n ? count : 'Nothing needs repair';
  return n ? `${count} so far; there may be more: ${unknown.why}.` : `Not known${unknown.pending ? ' yet' : ''} whether anything needs repair: ${unknown.why}.`;
}
