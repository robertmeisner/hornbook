import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { configEnv } from '../components/backlog/lib/ledger.mjs';
import { builderRoot } from './identity.mjs';
import { prospectiveRealpath } from './names.mjs';
import { git, run, storeDir } from './util.mjs';
import { withConfigEntry } from './git-longpaths.mjs';

const documentRule = 'attribute diff=astextplain';
// The readers compare the pointer text of an LFS file, so a preview needs none of these commands. Git runs no empty one.
const lfsOff = [['filter.lfs.clean', ''], ['filter.lfs.smudge', ''], ['filter.lfs.process', ''], ['filter.lfs.required', 'false']];

// `setting` is the name the person reads in the reason, never a value.
const decline = setting => { throw Object.assign(new Error(), { setting }); };
// The middle of a key can be an address or a path, so only a plain name is shown.
const keyName = key => key.replace(/\.(.*)\./s, (all, name) => /^[\w.-]+$/.test(name) ? all : '.*.');

// Git for Windows registers the document converter for the system, even where no project selects it. Check the
// attribute sources before status or diff can use it. Keep Git's route and identity settings. Returns the same check for
// the folders of the files that differ in the given [base, head] ranges, for the caller to run before each diff.
function checkAttributes(cwd, conversions) {
  const top = git(cwd, 'rev-parse', '--show-toplevel');
  if (!top.ok && /not a git repository/.test(top.stderr)) return;
  if (!top.ok) throw new Error();
  for (const name of ['GIT_ATTR_SOURCE', 'GIT_LITERAL_PATHSPECS']) if (process.env[name]) decline(name);
  const root = top.stdout.replace(/\r?\n$/, '');
  const read = (...args) => {
    const r = git(root, ...args);
    if (!r.ok || r.stderr || r.stdout.includes('\ufffd')) throw new Error();
    return r.stdout.replace(/\r?\n$/, '');
  };
  const check = text => {
    if (/diff=astextplain/i.test(text)) decline(documentRule);
  };
  const file = (name, system = false) => {
    const target = path.resolve(root, name);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isFile()) throw new Error();
    const text = fs.readFileSync(target, 'utf8');
    if (!system || !/diff=astextplain/i.test(text)) return check(text);
    // Only isolate a system file made entirely of the Windows document rules and LFS lines. Other attributes
    // could affect the patch even when no document changed.
    for (const line of text.split('\n').map(s => s.trim())) {
      if (!line || line.startsWith('#') || /^\S+(?=.*\sfilter=lfs)(\s+((filter|diff|merge)=lfs|-text))+$/.test(line)) continue;
      const rule = /^(\*\.[a-z0-9]+)\s+diff=astextplain$/i.exec(line);
      if (!rule) {
        const attributes = line.replace(/^("(\\.|[^"\\])*"|\S+)\s*/, '').split(/\s+/);
        const other = attributes.find(a => !/^diff=astextplain$/i.test(a));
        if (!other) decline(documentRule);
        const name = /^[-!]?([\w.-]+)(=|$)/.exec(other)?.[1];
        decline(name && 'attribute ' + name);
      }
      conversions.add(':(glob,icase)**/' + rule[1].toLowerCase());
    }
  };
  if (!/^(1|true|yes|on)$/i.test(process.env.GIT_ATTR_NOSYSTEM)) file(read('var', 'GIT_ATTR_SYSTEM'), true);
  file(read('var', 'GIT_ATTR_GLOBAL'));
  file(read('rev-parse', '--git-path', 'info/attributes'));
  // The index stands in for attribute files absent from the working tree.
  for (const entry of read('ls-files', '-z', '--stage', '--', ':(icase,glob)**/.gitattributes').split('\0').filter(Boolean)) {
    const [match, blob] = /^\d+ ([0-9a-f]+) \d\t/.exec(entry);
    check(read('cat-file', 'blob', blob));
    file(entry.slice(match.length));
  }
  // On disk a rule counts only for files in its own folder and below, so only the folders of files Git names are opened,
  // each after its parent. A tracked folder that is a link now is opened too, because a diff reads the rules behind it
  // (DH-3101). Paths stay bytes (latin1).
  const opened = new Map();
  const open = folder => {
    if (!opened.has(folder)) opened.set(folder, (!folder || open(parent(folder))) && search(folder));
    return opened.get(folder);
  };
  const parent = name => name.slice(0, Math.max(0, name.lastIndexOf('/')));
  // Nothing lies behind a link that points at itself, so it is like a folder that is gone (DH-3105).
  const isFolder = dir => {
    try { return Boolean(fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()); }
    catch (e) { if (e.code === 'ELOOP') return false; throw e; }
  };
  const search = folder => {
    const bytes = Buffer.from(folder, 'latin1'), name = bytes.toString(), unreadable = name.includes('\ufffd');
    const dir = unreadable ? Buffer.concat([Buffer.from(root + '/'), bytes]) : path.join(root, name);
    if (!isFolder(dir)) return false;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!/^\.gitattributes$/i.test(entry.name) || !(entry.isFile() || entry.isSymbolicLink())) continue;
      if (unreadable) throw new Error();
      file(path.join(name, entry.name));
    }
    return true;
  };
  const openAll = listed => { for (const name of listed.split('\0')) if (name) open(parent(name)); };
  open('');
  openAll(run('git', ['ls-files', '-z'], { cwd: root, encoding: 'latin1' }).stdout);
  // One missing commit ends the whole list, so a list that fails is read in halves. A range that fails alone has no files
  // here: no reader can compare it either.
  const compared = lines => {
    if (!lines.length) return;
    const listed = run('git', ['diff-tree', '--stdin', '-r', '-z', '--name-only', '--no-commit-id', '--no-renames', '--no-textconv', '--no-ext-diff'],
      { cwd: root, encoding: 'latin1', input: lines.join(''), allowFail: true });
    if (listed.ok) return openAll(listed.stdout);
    if (lines.length === 1) {
      if (listed.error) throw listed.error;
      return;
    }
    const half = lines.length >> 1;
    compared(lines.slice(0, half));
    compared(lines.slice(half));
  };
  const asked = new Set();
  return ranges => compared(ranges.map(([base, head]) => `${head} ${base}\n`).filter(line => !asked.has(line) && asked.add(line)));
}

// Check both readers' patch ranges in one Git call, including deleted paths and unreferenced commits.
export function checkConversions(project, conversions, patches) {
  if (!patches?.size) return;
  const result = run('git', ['diff-tree', '--stdin', '-r', '--name-only', '--no-commit-id', '--no-renames',
    '--no-textconv', '--no-ext-diff', '--', ...conversions], { cwd: project, input: [...patches].join('\n') + '\n' });
  if (result.stderr) throw new Error();
  if (result.stdout) decline(documentRule);
}

// The readers load asynchronously and start Git themselves. Keep the restrictions until both finish. `action` also gets the
// check of the folders a diff can read attributes from, or null where no document converter is registered.
export async function previewGit(project, action, step = () => {}) {
  step('checking the Git settings');
  const variable = ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_EXTERNAL_DIFF', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_REPLACE_REF_BASE', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE'].find(k => process.env[k] !== undefined);
  const inherited = /core\.fsmonitor|log\.showsignature/i.exec(process.env.GIT_CONFIG_PARAMETERS ?? '')?.[0];
  if (variable ?? inherited) decline(variable ?? inherited);
  let env = { LC_ALL: 'C', GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT ?? '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' };
  for (const k of Object.keys(process.env)) if (/^GIT_TRACE/i.test(k)) env[k] = '0';
  for (const key of ['core.fsmonitor', 'log.showSignature', 'maintenance.auto', 'submodule.recurse']) env = withConfigEntry(env, key, 'false');
  // These outrank every other place the commands can stand, an inherited git -c too.
  env = configEnv({ ...env, GIT_CONFIG_PARAMETERS: process.env.GIT_CONFIG_PARAMETERS }, lfsOff);
  const saved = new Map(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    const conversions = new Set();
    let beforeDiff = null;
    for (const cwd of new Set([project, builderRoot])) {
      const keys = git(cwd, 'config', '--show-scope', '--null', '--name-only', '--list');
      // Silently bypassing a conversion driver would judge a different patch. Older Git may also try
      // lazy fetches despite GIT_NO_LAZY_FETCH. Decline such repositories before reading objects.
      if (!keys.ok) throw new Error();
      const pairs = keys.stdout.split('\0');
      let drivers = false;
      for (let i = 0; i < pairs.length - 1; i += 2) {
        const key = pairs[i + 1];
        if (/^(system|global)$/.test(pairs[i]) && key === 'diff.astextplain.textconv') drivers = true;
        else if (!lfsOff.some(([off]) => off === key) && /^(diff\.(external|.+\.(command|textconv))|merge\..+\.driver|filter\..+\.(clean|process|smudge)|remote\..*\.promisor|extensions\.partialclone)$/is.test(key)) decline(keyName(key));
      }
      if (drivers) {
        for (const key of ['attr.tree', 'merge.renormalize']) if (pairs.includes(key)) decline(key);
        step('looking for Git attribute files');
        const check = checkAttributes(cwd, conversions);
        if (cwd === project) beforeDiff = check ?? null;
      }
    }
    if (conversions.size) {
      saved.set('GIT_ATTR_NOSYSTEM', process.env.GIT_ATTR_NOSYSTEM);
      process.env.GIT_ATTR_NOSYSTEM = '1';
    }
    return await action(conversions, beforeDiff);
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
