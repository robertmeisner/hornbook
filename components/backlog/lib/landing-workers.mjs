// The worker budget of a landing or integration check (DH-2832): the larger of its equal share and nine tenths of the
// cores, whatever other checks run. hb starts builds and grooms at a lower priority (startLowered in src/task-launch.mjs),
// so they give way to it. Windows has no such step: there the share stays that of a check that runs alone.
import { heavyWorkers } from './heavy-checks.mjs';

export function landingWorkers({ cores, limit, platform = process.platform }) {
  const alone = heavyWorkers({ cores, limit, taken: 1 });
  return alone === null || platform === 'win32' ? alone : Math.max(alone, Math.floor(cores * 0.9));
}
