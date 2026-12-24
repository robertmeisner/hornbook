// The size of a project's tasks in one line, for hb brief, the start screen and the Setup view: the word, where it comes
// from and every number in force, those the project set itself marked.
import { fastLaneSettings } from './fast-lane.mjs';
import { BUILD_MODEL, SIZE_NAMES, TASK_SIZES, sizeNumbers, sizeWord, taskAims } from './format.mjs';

// The lane's numbers, under the names `fastLane` gives them.
const LANE_NAMES = { sourceFiles: 'maxFiles', sourceLines: 'maxLines', supportFiles: 'maxSupportFiles', supportLines: 'maxSupportLines' };

export function taskSizeText(hb) {
  const word = sizeWord(hb), builder = hb[BUILD_MODEL];
  const source = hb.taskSize ? 'the setting taskSize' : builder ? `from ${builder.model}, the model that builds, class ${builder.class}` : "hb's default";
  let n;
  try { n = sizeNumbers(hb, word); } catch (e) { return `${word} (${source}); ${e.message}`; }
  const aims = taskAims(hb);
  // A lane that is off keeps the limits its project chose, so they show here too.
  const lane = fastLaneSettings({ ...hb, fastLane: { ...hb.fastLane, enabled: true } });
  const shown = SIZE_NAMES.map((name) => {
    const own = n.own[name] !== undefined;
    const set = lane.enabled && LANE_NAMES[name] && lane[LANE_NAMES[name]] < n[name];
    const notes = [set ? 'fastLane' : own && 'own'];
    let value = set ? lane[LANE_NAMES[name]] : n[name];
    if (name === 'criteria' || name === 'checks') {
      value = aims[name];
      if (name === 'criteria' && !own && n.splitAbove !== n.criteria) notes.push(`split above ${n.splitAbove}`, `fast lane ${n.laneCriteria}`);
      const key = name === 'criteria' ? 'maxTaskCriteria' : 'maxTaskChecks';
      if (hb[key] !== undefined) notes.push(`${key} ${hb[key] ?? 'off'}`);
    }
    if (name === 'characters') {
      if (!own && n.characters !== TASK_SIZES[word].characters) notes.push('maxRunChars');
      if (n.tighten < n.characters) notes.push(`advice above ${n.tighten}`);
    }
    const said = notes.filter(Boolean).join(', ');
    return `${name} ${value}${said && ` (${said})`}`;
  });
  return `${word} (${source}); ${shown.join(', ')}`;
}
