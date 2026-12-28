import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { guardWorkflowGitContext } from '../components/backlog/lib/remotes.mjs';
import { builderRoot } from './identity.mjs';
import { prospectiveRealpath } from './names.mjs';
import { git, run, storeDir } from './util.mjs';
import { withConfigEntry } from './git-longpaths.mjs';

// Git for Windows registers these drivers for the system, and git lfs install for a person, even where no project
// selects them. Check the attribute sources before status or diff can use a driver. Keep Git's route and identity settings.
function checkAttributes(cwd, conversions) {
  const top = git(cwd, 'rev-parse', '--show-toplevel');
  if (!top.ok && /not a git repository/.test(top.stderr)) return;
  if (!top.ok || process.env.GIT_ATTR_SOURCE || process.env.GIT_LITERAL_PATHSPECS) throw new Error();
  const root = top.stdout.replace(/\r?\n$/, '');
  const read = (...args) => {
    const r = git(root, ...args);
    if (!r.ok || r.stderr || r.stdout.includes('\ufffd')) throw new Error();
    return r.stdout.replace(/\r?\n$/, '');
  };
  const check = text => {
    if (/diff=astextplain|filter=lfs/i.test(text)) throw new Error();
  };
  const file = (name, system = false) => {
    const target = path.resolve(root, name);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isFile()) throw new Error();
    const text = fs.readFileSync(target, 'utf8');
    if (!system || !/diff=astextplain/i.test(text)) return check(text);
    // Only isolate a system file made entirely of the Windows document rules. Other attributes
    // could affect the patch even when no document changed.
    for (const line of text.split('\n').map(s => s.trim())) {
      if (!line || line.startsWith('#')) continue;
      const rule = /^(\*\.[a-z0-9]+)\s+diff=astextplain$/i.exec(line);
      if (!rule) throw new Error();
      conversions.add(':(glob,icase)**/' + rule[1].toLowerCase());
    }
  };
  if (!/^(1|true|yes|on)$/i.test(process.env.GIT_ATTR_NOSYSTEM)) file(read('var', 'GIT_ATTR_SYSTEM'), true);
  file(read('var', 'GIT_ATTR_GLOBAL'));
  file(read('rev-parse', '--git-path', 'info/attributes'));
  // Include ignored files and the index fallback for attributes absent from the working tree.
  const entries = read('ls-files', '-z', '--stage', '--cached', '--others', '--', ':(icase,glob)**/.gitattributes');
  for (const entry of entries.split('\0').filter(Boolean)) {
    const match = /^\d+ ([0-9a-f]+) \d\t/.exec(entry);
    if (match) check(read('cat-file', 'blob', match[1]));
    file(entry.slice(match?.[0].length ?? 0));
  }
}

// Check both readers' patch ranges in one Git call, including deleted paths and unreferenced commits.
export function checkConversions(project, conversions, patches) {
  if (!patches?.size) return;
  const result = run('git', ['diff-tree', '--stdin', '-r', '--name-only', '--no-commit-id', '--no-renames',
    '--no-textconv', '--no-ext-diff', '--', ...conversions], { cwd: project, input: [...patches].join('\n') + '\n' });
  if (result.stdout || result.stderr) throw new Error();
}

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
    const conversions = new Set();
    for (const cwd of new Set([project, builderRoot])) {
      const keys = git(cwd, 'config', '--show-scope', '--null', '--name-only', '--list');
      // Silently bypassing a conversion driver would judge a different patch. Older Git may also try
      // lazy fetches despite GIT_NO_LAZY_FETCH. Decline such repositories before reading objects.
      if (!keys.ok) throw new Error();
      const pairs = keys.stdout.split('\0');
      let drivers = false;
      for (let i = 0; i < pairs.length - 1; i += 2) {
        const key = pairs[i + 1];
        if (/^(system|global)$/.test(pairs[i]) && /^(diff\.astextplain\.textconv|filter\.lfs\.(clean|process|smudge))$/.test(key)) drivers = true;
        else if (/^(diff\.(external|.+\.(command|textconv))|merge\..+\.driver|filter\..+\.(clean|process|smudge)|remote\..*\.promisor|extensions\.partialclone)$/is.test(key)) throw new Error();
      }
      if (drivers) {
        if (pairs.includes('attr.tree') || pairs.includes('merge.renormalize')) throw new Error();
        checkAttributes(cwd, conversions);
      }
    }
    if (conversions.size) {
      saved.set('GIT_ATTR_NOSYSTEM', process.env.GIT_ATTR_NOSYSTEM);
      process.env.GIT_ATTR_NOSYSTEM = '1';
    }
    return await action(conversions);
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
