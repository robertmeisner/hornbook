// DH-3141: the folders hb knows without reading them out of a text: the current folder, the home folder and the temporary
// folder. Only for these can hb tell where a path goes on after a space in a folder's name. Node built-ins only; shipped
// byte-identical in the backlog library and the workflows' .shared folder, so keep both copies equal.
import os from 'node:os';

// Read at each call, because a caller's environment can change. A folder that cannot be read is left out.
const read = (...sources) => sources.flatMap((source) => { try { return [source()]; } catch { return []; } });
// The longest first, so of two that lie inside each other the longer one counts. `current` stands in for the folder of this
// process.
export const knownFolders = (current) => read(() => current || process.cwd(), os.homedir, os.tmpdir).sort((a, b) => b.length - a.length);
export const homeFolders = () => read(os.homedir);
export const spaced = (folder) => /\s/.test(folder);

// A slash of either kind, also as a text in quotes writes it: \/ and doubled backslashes.
const SLASH = '(?:\\\\{0,2}/|\\\\{1,4})';
// The flags a pattern with folderPattern needs: Windows does not tell upper from lower case.
export const FOLDER_FLAGS = process.platform === 'win32' ? 'giu' : 'gu';
// The source of a pattern that finds any of these folders, whole: /srv/my shop is not in /srv/my shopping. Behind a backslash
// a space and a quote are found too. No folder: it finds nothing.
export function folderPattern(folders, slash = SLASH) {
  const part = (name) => name.replace(/[^\p{L}\p{N}_]/gu, (c) => `\\\\{0,2}${/[.*+?^${}()|[\]\\]/.test(c) ? `\\${c}` : c}`);
  const names = folders.map((folder) => folder.replace(/[\\/]+$/, '').split(/[\\/]+/).map(part).join(slash));
  return `(?:${names.join('|') || '(?!)'})(?![.-]*[\\p{L}\\p{N}_])`;
}
