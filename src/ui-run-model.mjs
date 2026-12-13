// A binding assigns effort. Only a separate step report can say what was reported.
const value = (...values) => values.find(x => typeof x === 'string' && x.trim() && x !== 'unknown') ?? null;

const resolutionOf = resolved => resolved?.source === 'unavailable' ? null : value(resolved?.value, resolved);

export function completedBinding(start, end) {
  if (!start || !end || start === end) return end ?? start;
  const requested = value(end.model?.requested, end.model);
  const prior = value(start.model?.requested, start.model);
  if (requested && prior && requested !== prior) return end;
  return { ...start, ...end, effort: end.effort ?? start.effort,
    model: { requested: requested ?? prior, resolved: resolutionOf(end.model?.resolved) ?? start.model?.resolved } };
}

export function runModel(binding, data, facts, plan, attempt) {
  const live = binding?.model;
  const request = value(live?.requested, live);
  const actual = resolutionOf(live?.resolved);
  // A retry can reuse the step id with a different request.
  if ((request && facts.requestedModel && request !== facts.requestedModel)
    || (actual && facts.resolvedModel && actual !== facts.resolvedModel)
    || (attempt && facts.attempt && attempt !== facts.attempt)) facts = {};
  const requested = request ?? value(facts.requestedModel);
  const resolution = actual ?? value(facts.resolvedModel);
  const report = value(data.model, facts.model);
  const reported = report !== requested && report !== resolution ? report : null;
  const model = resolution ?? reported ?? requested ?? value(plan?.model);
  const assigned = value(binding?.effort, facts.effort, plan?.effort);
  const effort = value(data.effort, facts.reportedEffort);
  const label = [
    resolution,
    reported && `reported ${reported}`,
    requested && requested !== resolution && `requested ${requested}`,
    !resolution && !reported && !requested && (model ? `planned ${model}` : 'model unknown'),
    assigned && `assigned ${assigned}`,
    effort && `reported ${effort}`,
    !assigned && !effort && 'effort unknown',
  ].filter(Boolean).join(', ');
  return { model, effort: assigned ?? effort, label };
}

export const stepName = n => n.label ? `${n.id} · ${n.label}` : n.id;
