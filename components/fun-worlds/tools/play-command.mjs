// play-command.mjs: how the check starts the part of itself in which a world runs. Pure: it gets paths and an environment and answers what to start, so
// that a test can hand it the paths of Windows. The world's code may read the worlds, its own folder, three.js and the one
// file with the rules for a world; it may write nothing and start nothing, and of the environment it gets only what Windows needs to start a program.
import nodePath from 'node:path';

/** shared: components/fun-worlds; three: the script file of the library. Answers { file, args, options } for runChild. */
export function playCommand({ node, shared, folder, three, env, patience, path = nodePath }) {
  const may = [shared, folder, path.dirname(three)].flatMap((place) => [`--allow-fs-read=${place}`, `--allow-fs-read=${path.join(place, '*')}`]);
  may.push(`--allow-fs-read=${path.join(shared, '..', '..', 'src', 'own-worlds.mjs')}`);
  const root = Object.entries(env).filter(([name]) => name.toLowerCase() === 'systemroot');
  return { file: node, args: ['--permission', ...may, '--disallow-code-generation-from-strings', '--no-warnings', path.join(shared, 'tools', 'world-play.mjs'),
    folder, three], options: { timeout: patience, env: Object.fromEntries(root), windowsHide: true } };
}
