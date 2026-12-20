import fs from 'node:fs';
import path from 'node:path';
import { lockName, manifestName, MANIFEST_NAMES, STATE_DIRS, stateName } from './names.mjs';
import { selectFiles } from './resolve.mjs';
import { run } from './util.mjs';

// hb extract (DH-1090): the route that moves a project's own part of hornbook.json into a new domain harness folder.
// It reads only: the steps are printed for a person to run, and hb writes no file and changes no git state.
export const MOVED_KEYS = ['components', 'checks', 'checkSetup', 'limits', 'testBudget', 'archon', 'policy'];

export const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
// Keep literal references and selections out of shell and JavaScript escape processing.
export function rewriteManifest(file, ext, { keys = [], ids = [], policy = false } = {}) {
  const data = Buffer.from(JSON.stringify({ file, ext, keys, ids, policy })).toString('base64url');
  const script = [
    'const fs=require("fs")',
    'const {file,ext,keys,ids,policy}=JSON.parse(Buffer.from(process.argv[1],"base64url"))',
    'const m=JSON.parse(fs.readFileSync(file,"utf8"))',
    'for(const id of ids)delete m.components[id]',
    'for(const key of keys)delete m[key]',
    'if(policy){delete m.policy.append;if(!Object.keys(m.policy).length)delete m.policy}',
    'm.extends=ext',
    'fs.writeFileSync(file,JSON.stringify(m,null,2)+String.fromCharCode(10))',
  ].join(';');
  return `node -e ${quote(script)} ${data}`;
}

export const slash = (p) => p.split(path.sep).join('/');
export const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};
export const present = (file) => {
  try { fs.lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
};
// The real path of a path that may not exist yet: its nearest existing parent's real path joined with the rest.
export function realOf(p) {
  let dir = p;
  while (!present(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  try { return path.join(fs.realpathSync(dir), path.relative(dir, p)); } catch { return p; }
}
export const bump = (version) => version.split('.').map((n, i) => (i === 2 ? Number(n) + 1 : n)).join('.');
export const git = (cwd, args) => run('git', ['-c', 'core.quotepath=off', ...args], { cwd, allowFail: true });

// The local components the project's own file declares, each with its root and the files the release takes from it.
export function localComponents(project, own, causes) {
  const out = [];
  for (const [id, c] of Object.entries(own.components ?? {})) {
    if (c?.source?.type !== 'local') continue;
    const at = `components.${id}`;
    if (typeof c.source.path !== 'string' || !c.source.path) { causes.push(`${at}: source.path is missing`); continue; }
    // A moved component keeps its source.path byte for byte, since the release's lock records it; an absolute one would
    // still point into the project.
    if (path.isAbsolute(c.source.path)) { causes.push(`${at}: source.path is absolute; make it relative to the project, commit it, then run hb extract again`); continue; }
    const root = path.resolve(project, c.source.path);
    const real = realOf(root);
    if (!inside(real, project)) { causes.push(`${at}: source.path resolves outside the project; hb extract moves only components inside it`); continue; }
    if (real === project) { causes.push(`${at}: source.path is the project root; give the component a folder of its own first`); continue; }
    if ([...MANIFEST_NAMES, ...STATE_DIRS].some((name) => present(path.join(root, name)))) { causes.push(`${at}: source.path holds a harness manifest or state folder; give the component a folder of its own first`); continue; }
    if (!present(root)) { causes.push(`${at}: source.path ${c.source.path} does not exist`); continue; }
    let files;
    try { files = selectFiles(root, c.include, id, c.kind); } catch (e) { causes.push(`${at}: ${e.message.split('\n')[0]}`); continue; }
    const rel = slash(path.relative(project, real));
    out.push({ id, files: files.map((f) => `${rel}/${f}`) });
  }
  return out;
}

// Each file the route copies and removes must be committed as it is, so the domain folder, the step 7 removal and the
// step 5 build hold the same content.
export function uncleanFiles(project, files, causes) {
  if (!files.length) return;
  const tracked = new Set(git(project, ['ls-files', '-z', '--', ...files]).stdout.split('\0').filter(Boolean));
  const changed = new Set(git(project, ['status', '--porcelain', '-z', '--ignored', '--', ...files]).stdout.split('\0').filter(Boolean).map((l) => l.slice(3)));
  for (const f of files) {
    if (!tracked.has(f)) causes.push(`${f} is not committed in the project; commit it, then run hb extract again`);
    else if (changed.has(f)) causes.push(`${f} has uncommitted changes; commit them, then run hb extract again`);
  }
}

// Returns { causes } when the route is refused, else { text }: numbered shell steps run from the project root.
export function extractRoute(projectDir, folder, cwd = process.cwd()) {
  const project = realOf(path.resolve(projectDir));
  const causes = [];
  if (typeof folder !== 'string' || !folder) return { causes: ['usage: hb extract <folder>'] };
  const target = path.resolve(cwd, folder);
  if (present(target)) causes.push(`${target} already exists; name a new folder`);
  if (inside(realOf(target), project)) causes.push(`${target} is inside the project; name a folder outside it, so the domain harness is a repository of its own`);

  let manifest, lock;
  try { [manifest, lock] = [manifestName(project), lockName(project)]; } catch (e) { return { causes: [...causes, e.message.split('\n')[0]] }; }
  const legacy = [manifest, lock].filter((name) => name.startsWith('harness.'));
  if (legacy.length) causes.push(`this project still uses ${legacy.join(' and ')}; move to hornbook.json and hornbook.lock.json first, as the notice of any hb command (hb doctor) prints, then run hb extract again`);

  let own;
  try { own = JSON.parse(fs.readFileSync(path.join(project, manifest), 'utf8')); } catch (e) { return { causes: [...causes, `cannot read ${manifest}: ${e.message.split('\n')[0]}`] }; }
  if (typeof own.extends !== 'string' || !(own.extends.startsWith('hb:') || own.extends.startsWith('git:'))) {
    causes.push(`${manifest}: extends is ${typeof own.extends === 'string' ? 'a local path' : 'absent'}; hb extract moves only a project that extends hb:<name> or a git: reference`);
  }
  // The release id is <name>-<version> of the project's own file; an inherited one would change with the move.
  if (typeof own.name !== 'string' || !own.name) causes.push(`${manifest}: name is missing; set it, commit it, then run hb extract again`);
  if (!/^\d+\.\d+\.\d+$/.test(own.version ?? '')) causes.push(`${manifest}: version must be x.y.z`);
  const components = localComponents(project, own, causes);
  const status = git(project, ['status', '--porcelain', '--', manifest, lock]);
  if (!status.ok) causes.push(`cannot read the git status of ${manifest} (${(status.stderr || status.error?.message || '').trim().split('\n')[0]}); hb extract needs a git repository`);
  else for (const line of status.stdout.split('\n').filter(Boolean)) causes.push(`${line.slice(3)} has uncommitted changes; commit them, then run hb extract again`);
  const files = components.flatMap((c) => c.files);
  if (status.ok) uncleanFiles(project, files, causes);
  if (causes.length) return { causes };

  const moved = MOVED_KEYS.filter((k) => k in own && !(k === 'checks' && own.checks === 'none'));
  const domain = { name: path.basename(target).toLowerCase().replace(/[^a-z0-9-]+/g, '-'), version: '0.1.0', extends: own.extends, ...Object.fromEntries(moved.map((k) => [k, own[k]])) };
  const first = `${own.name}-${bump(own.version)}`;
  const second = `${own.name}-${bump(bump(own.version))}`;
  const build = (id) => quote(`${stateName(project)}/build/${id}`);
  const to = (p) => quote(`${slash(target)}/${p}`);
  const files2 = `${quote(manifest)} ${quote(lock)}`;
  const dirs = [...new Set(files.map((f) => path.posix.dirname(f)))];
  const save = `commit ${manifest}, ${lock}`;
  const lines = [
    `# hb extract: move this project's own harness into ${target}. Run each step from the project root: cd -- ${quote(slash(project))}`,
    '# 1. Pause admissions and settle every run and launch before you start: a run that ends between the builds of steps 2 and 5 changes the release.',
    `# 2. Build the baseline release ${first}.`,
    'hb build --bump patch',
    '# 3. Create the domain folder, copy the component files and write its hornbook.json.',
    `mkdir -p -- ${quote(slash(target))}`,
    ...dirs.map((d) => `mkdir -p -- ${to(d)}`),
    ...files.map((f) => `cp -- ${quote(f)} ${to(f)}`),
    `cat > ${to('hornbook.json')} <<'HB_EXTRACT_EOF'`,
    ...JSON.stringify(domain, null, 2).split('\n'),
    'HB_EXTRACT_EOF',
    `# 4. Extend the folder by its absolute path; the moved keys leave ${manifest}, and the version step 2 wrote stays.`,
    rewriteManifest(manifest, target, { keys: moved }),
    `# 5. Build again: it must print release ${first} with "unchanged": true. If hb refuses, undo and stop: git checkout HEAD -- ${files2}, remove the folder, and bump past ${first} at the next build.`,
    'hb build',
    `# 6. Check and install that build, then check the project.`,
    `hb validate ${build(first)}`,
    `hb install ${build(first)}`,
    'hb doctor',
    '# 7. Remove the moved component files from the project, then save the setup.',
    ...(files.length ? [`git rm -q -- ${files.map(quote).join(' ')}`] : []),
    `# Save the setup: ${save}, the removed files and the files hb install named in step 6, in one commit.`,
    '# 8. Make the folder a git repository with one commit tagged v0.1.0; it stays local: no remote and no push.',
    `git -C ${quote(slash(target))} init -q`,
    `git -C ${quote(slash(target))} add -A`,
    `git -C ${quote(slash(target))} commit -q -m 'Domain harness 0.1.0'`,
    `git -C ${quote(slash(target))} tag v0.1.0`,
    `# 9. Extend the folder by its git tag, build release ${second} (every other pin stays) and compare it with release ${first}.`,
    rewriteManifest(manifest, `git:${target}@0.1`),
    'hb build --bump patch',
    `hb diff ${build(first)} ${build(second)}`,
    `# Go on only if hb diff shows no component, policy, check or archon change; otherwise undo: git checkout HEAD -- ${files2}.`,
    `hb validate ${build(second)}`,
    `hb install ${build(second)}`,
    'hb doctor',
    `# Save the setup as in step 7: ${save} and the files hb install named, in one commit.`,
  ];
  return { text: lines.join('\n') };
}
