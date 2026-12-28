function describe(facts) {
  const held = h => h ? `${h.by} at ${h.at}${h.until ? ' until ' + h.until : ''}` : 'none';
  const claim = facts.claim ? facts.claim.holder + ' ' + facts.claim.receipt : 'none';
  return `claim ${claim}, condition ${facts.condition ?? 'none'}, pause ${facts.pause ?? 'none'}, groom hold ${held(facts.groomHold)}, start hold ${held(facts.startHold)}, task tip ${facts.taskTip ?? 'none'}`;
}

export function formatChanges(changes) {
  return changes.flatMap(c => [
    `${c.id} ${c.before.stage} -> ${c.after.stage} (${c.direction}${c.advancesWhileClaimed ? ', advances while claimed' : ''})  before ${describe(c.before)}`,
    '  after ' + describe(c.after),
    ...c.findings.map(f => `  ${f.ref} ${f.change}`),
  ]).join('\n');
}
