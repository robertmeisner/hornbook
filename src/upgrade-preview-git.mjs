import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { guardWorkflowGitContext } from '../components/backlog/lib/remotes.mjs';
import { builderRoot } from './identity.mjs';
import { prospectiveRealpath } from './names.mjs';
import { git, storeDir } from './util.mjs';
import { withConfigEntry } from './git-longpaths.mjs';

// The readers load asynchronously and start Git themselves. Keep the restrictions until both finish.
export async function previewGit(project, action) {
  guardWorkflowGitContext(process.env);
  if (['GIT_EXTERNAL_DIFF', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_REPLACE_REF_BASE', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE'].some(k => process.env[k] !== undefined)) throw new Error();
  if (/core\.fsmonitor|log\.showsignature/i.test(process.env.GIT_CONFIG_PARAMETERS ?? '')) throw new Error();
  let env = { LC_ALL: 'C', GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT ?? '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' };
  for (const k of Object.keys(process.env)) if (/^GIT_TRACE/i.test(k)) env[k] = '0';
  for (const key of ['core.fsmonitor', 'log.showSignature', 'maintenance.auto', 'submodule.recurse']) env = withConfigEntry(env, key, 'false');
  const saved = new Map(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    for (const cwd of new Set([project, builderRoot])) {
      const keys = git(cwd, 'config', '--null', '--name-only', '--list');
      // Silently bypassing a conversion driver would judge a different patch. Older Git may also try
      // lazy fetches despite GIT_NO_LAZY_FETCH. Decline such repositories before reading objects.
      if (!keys.ok || keys.stdout.split('\0').some(k => /^(diff\.(external|.+\.(command|textconv))|merge\..+\.driver|filter\..+\.(clean|process|smudge)|remote\..*\.promisor|extensions\.partialclone)$/i.test(k))) throw new Error();
    }
    return await action();
  } finally {
    for (const [k, value] of saved) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
  }
}

export async function readerScratch(project, action) {
  const temp = fs.realpathSync(os.tmpdir());
  const found = git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!found.ok) throw new Error();
  const common = fs.realpathSync(found.stdout.trimEnd());
  if (fs.existsSync(path.join(common, 'info/grafts'))) throw new Error();
  for (const dir of [fs.realpathSync(project), common, prospectiveRealpath(storeDir())]) {
    const rel = path.relative(dir, temp);
    if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)) throw new Error();
  }
  const scratch = fs.mkdtempSync(path.join(temp, 'hb-preview-'));
  try {
    // Even a remerge diff may create temporary Git objects. Keep the real object database read-only.
    const objects = path.join(scratch, 'objects');
    fs.mkdirSync(objects);
    process.env.GIT_OBJECT_DIRECTORY = objects;
    process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = JSON.stringify(path.join(common, 'objects'));
    return await action(scratch);
  } finally {
    delete process.env.GIT_OBJECT_DIRECTORY;
    delete process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
