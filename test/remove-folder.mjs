// DH-2993: removes a test's own folder when a case, a hook or a file ends.
import fs from 'node:fs';

export function removeFolder(folder) {
  fs.rmSync(folder, { recursive: true, force: true });
}
