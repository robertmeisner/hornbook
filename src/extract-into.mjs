import fs from 'node:fs';
import path from 'node:path';
import { bump, git, localComponents, present, quote, realOf, slash, uncleanFiles } from './extract.mjs';
import { parseGitRef } from './manifest.mjs';
import { baseManifestPath, lockName, manifestName, stateName } from './names.mjs';

// hb extract --into (DH-1614): the route that moves selected parts of a project's own hornbook.json into the domain
// harness the project already extends: a folder named by git:<path>@<range>, or a local clone of the repository named by
// git:<url>@<range> (DH-1659), whose step 8 then pushes the new tag. Like hb extract <folder> it reads only.
export const MOVABLE_KEYS = ['checks', 'checkSetup', 'limits', 'testBudget', 'archon'];
const AGAIN = 'then run hb extract again';

// Drops one trailing / and then one trailing .git, so a remote and a reference to one repository compare equal.
const sameUrl = (u) => u.replace(/\/$/, '').replace(/\.git$/, '');

// The project's reference to the domain, or a cause: git:<absolute path>@<range> names the folder itself, git:<url>@<range>
// a repository the target folder must be a clone of, on a branch; then { remote, branch } names where step 8 pushes.
function domainRef(ref, target, manifest, lock) {
  if (typeof ref !== 'string' || !ref.startsWith('git:')) return { cause: `${manifest}: extends is not a git: reference; hb extract --into moves into the domain folder a project extends by git:<path>@<range>` };
  let parsed;
  try { parsed = parseGitRef(ref.slice(4), manifest); } catch (e) { return { cause: e.message.split('\n')[0] }; }
  if (parsed.path !== null || parsed.constraint === null) return { cause: `${manifest}: extends is not git:<folder>@<range> of a local folder or git:<url>@<range> of a published domain; hb extract --into moves only into such a domain` };
  if (path.isAbsolute(parsed.url)) {
    if (realOf(parsed.url) !== realOf(target)) return { cause: `${target} is not the domain this project extends (${ref}); name that folder` };
    return {};
  }
  const urls = git(target, ['config', '--get-regexp', '^remote\\..*\\.url$']).stdout?.split('\n').filter(Boolean)
    .map((l) => /^remote\.(.+)\.url (.*)$/.exec(l)).filter(Boolean) ?? [];
  const remote = urls.find(([, , u]) => sameUrl(u) === sameUrl(parsed.url))?.[1];
  if (!remote) return { cause: `no remote of ${target} has the URL ${parsed.url} that this project extends (its remote URLs: ${urls.map(([, , u]) => u).join(', ') || 'none'}); name a clone of that repository` };
  const branch = git(target, ['symbolic-ref', '-q', '--short', 'HEAD']);
  if (!branch.ok || !branch.stdout.trim()) return { cause: `the HEAD of ${target} is detached; check out a branch at the commit ${lock} pins, ${AGAIN}` };
  return { remote, branch: branch.stdout.trim() };
}

// Returns { causes } when the route is refused, else { text }: numbered shell steps run from the project root.
// selection is { components: [id], keys: [name], policy: boolean }.
export function extractIntoRoute(projectDir, folder, selection = {}, cwd = process.cwd()) {
  const project = realOf(path.resolve(projectDir));
  if (typeof folder !== 'string' || !folder) return { causes: ['usage: hb extract --into <folder> [--component <id>]... [--key <name>]... [--policy]'] };
  const ids = [...new Set(selection.components ?? [])];
  const keys = [...new Set(selection.keys ?? [])];
  const policy = Boolean(selection.policy);
  const causes = [];
  if (!ids.length && !keys.length && !policy) causes.push('nothing is selected; name --component <id>, --key <name> or --policy');
  const target = path.resolve(cwd, folder);

  let manifest, lock;
  try { [manifest, lock] = [manifestName(project), lockName(project)]; } catch (e) { return { causes: [...causes, e.message.split('\n')[0]] }; }
  const legacy = [manifest, lock].filter((name) => name.startsWith('harness.'));
  if (legacy.length) causes.push(`this project still uses ${legacy.join(' and ')}; move to hornbook.json and hornbook.lock.json first, as the notice of any hb command (hb doctor) prints, ${AGAIN}`);
  let own;
  try { own = JSON.parse(fs.readFileSync(path.join(project, manifest), 'utf8')); } catch (e) { return { causes: [...causes, `cannot read ${manifest}: ${e.message.split('\n')[0]}`] }; }
  if (typeof own.name !== 'string' || !own.name) causes.push(`${manifest}: name is missing; set it, commit it, ${AGAIN}`);
  if (!/^\d+\.\d+\.\d+$/.test(own.version ?? '')) causes.push(`${manifest}: version must be x.y.z`);

  // The domain side: the folder the reference names, clean, at the commit the lock pins, with a readable manifest.
  const ref = domainRef(own.extends, target, manifest, lock);
  let domain = null;
  let domainFile = null;
  if (ref.cause) causes.push(ref.cause);
  else {
    const status = git(target, ['status', '--porcelain']);
    const head = git(target, ['rev-parse', 'HEAD']);
    if (!status.ok || !head.ok) causes.push(`cannot read the git state of ${target}; the domain folder must be a git repository with a commit`);
    else {
      for (const line of status.stdout.split('\n').filter(Boolean)) causes.push(`${slash(path.join(target, line.slice(3)))} has uncommitted changes; commit or undo them in the domain, ${AGAIN}`);
      let pin;
      try { pin = JSON.parse(fs.readFileSync(path.join(project, lock), 'utf8')).bases?.[own.extends]?.commit; } catch { pin = undefined; }
      if (!pin) causes.push(`${lock} pins no commit for ${own.extends}; run hb build, commit ${lock}, ${AGAIN}`);
      else if (head.stdout.trim() !== pin) causes.push(`${target} is at ${head.stdout.trim()}, not at ${pin}, the commit ${lock} pins; check out that commit in the domain, ${AGAIN}`);
    }
    domainFile = baseManifestPath(target);
    try { domain = JSON.parse(fs.readFileSync(domainFile, 'utf8')); } catch (e) { causes.push(`cannot read the domain's hornbook.json in ${target}: ${e.message.split('\n')[0]}`); }
    if (domain && !/^\d+\.\d+\.\d+$/.test(domain.version ?? '')) causes.push(`${slash(domainFile)}: version must be x.y.z`);
  }

  // The selection: only the project's own local components and movable keys, none the domain already declares.
  const picked = {};
  for (const id of ids) {
    const c = own.components?.[id];
    if (c?.source?.type !== 'local') causes.push(`components.${id}: not one of this project's own local components`);
    else if (domain && Object.hasOwn(domain.components ?? {}, id)) causes.push(`components.${id}: the domain already declares this component; rename it or leave it in the project`);
    else picked[id] = c;
  }
  for (const k of keys) {
    if (!MOVABLE_KEYS.includes(k)) causes.push(`--key ${k}: hb extract --into moves only the whole keys ${MOVABLE_KEYS.join(', ')}`);
    else if (!(k in own)) causes.push(`${manifest}: ${k} is not set in this project`);
    else if (k === 'checks' && own.checks === 'none') causes.push(`${manifest}: checks is "none"; it stays in the project, as the release names the file that declares it`);
    else if (domain && k in domain) causes.push(`${k}: the domain already declares it; hb extract --into moves only a key the domain does not have`);
  }
  if (policy && !(Array.isArray(own.policy?.append) && own.policy.append.length)) causes.push(`${manifest}: policy.append has no lines to move`);
  const files = localComponents(project, { components: picked }, causes).flatMap((c) => c.files);
  for (const f of files) if (present(path.join(target, f))) causes.push(`${slash(path.join(target, f))} already exists in the domain; hb extract --into copies no file over another`);
  const status = git(project, ['status', '--porcelain', '--', manifest, lock]);
  if (!status.ok) causes.push(`cannot read the git status of ${manifest} (${(status.stderr || status.error?.message || '').trim().split('\n')[0]}); hb extract needs a git repository`);
  else for (const line of status.stdout.split('\n').filter(Boolean)) causes.push(`${line.slice(3)} has uncommitted changes; commit them, ${AGAIN}`);
  if (status.ok) uncleanFiles(project, files, causes);
  if (causes.length) return { causes };

  const version = bump(domain.version);
  const domainName = path.basename(domainFile);
  const next = {
    ...domain,
    version,
    ...(ids.length && { components: { ...domain.components, ...Object.fromEntries(ids.map((id) => [id, own.components[id]])) } }),
    ...Object.fromEntries(keys.map((k) => [k, own[k]])),
    ...(policy && { policy: { ...domain.policy, append: [...(domain.policy?.append ?? []), ...own.policy.append] } }),
  };
  const first = `${own.name}-${bump(own.version)}`;
  const second = `${own.name}-${bump(bump(own.version))}`;
  const build = (id) => quote(`${stateName(project)}/build/${id}`);
  const t = quote(slash(target));
  const word = (v) => (/^[\w./-]+$/.test(v) ? v : quote(v));
  const to = (p) => quote(`${slash(target)}/${p}`);
  const rewrite = (ext, drop = false) => `node -e ${quote(`const fs=require("fs"),f=${JSON.stringify(manifest)},m=JSON.parse(fs.readFileSync(f,"utf8"));${drop
    ? `for(const id of ${JSON.stringify(ids)})delete m.components[id];for(const k of ${JSON.stringify(keys)})delete m[k];${policy ? 'delete m.policy.append;if(!Object.keys(m.policy).length)delete m.policy;' : ''}`
    : ''}m.extends=${JSON.stringify(ext)};fs.writeFileSync(f,JSON.stringify(m,null,2)+"\\n")`)}`;
  const files2 = `${quote(manifest)} ${quote(lock)}`;
  const undoProject = `git checkout HEAD -- ${files2}`;
  const undoDomain = [`git -C ${t} checkout HEAD -- ${quote(domainName)}`, ...(files.length ? [`rm -- ${files.map(to).join(' ')}`] : [])].join('; ');
  const dirs = [...new Set(files.map((f) => path.posix.dirname(f)))];
  const picks = [ids.length && `components ${ids.join(', ')}`, keys.length && `keys ${keys.join(', ')}`, policy && `${own.policy.append.length} policy.append line(s)`].filter(Boolean).join('; ');
  const save = `commit ${manifest}, ${lock}`;
  const lines = [
    `# hb extract --into: move ${picks} into the domain harness ${target}, at version ${version}. Run each step from the project root: cd -- ${quote(slash(project))}`,
    '# 1. Pause admissions and settle every run and launch before you start: a run that ends between the builds of steps 3 and 5 changes the release.',
    `# 2. Extend the domain folder by its absolute path while it still holds the commit ${lock} pins, so both proof builds load the same bases. Undo: ${undoProject}`,
    rewrite(target),
    `# 3. Build the by-path baseline release ${first}. Undo: ${undoProject}; the build stays under ${stateName(project)}/build, so bump past ${first} at the next build.`,
    'hb build --bump patch',
    `# 4. Copy the selected files into the domain, write its ${domainName} with the selected entries and version ${version}, and drop them from ${manifest}. Undo: ${undoProject}; ${undoDomain}`,
    ...dirs.map((d) => `mkdir -p -- ${to(d)}`),
    ...files.map((f) => `cp -- ${quote(f)} ${to(f)}`),
    `cat > ${to(domainName)} <<'HB_EXTRACT_EOF'`,
    ...JSON.stringify(next, null, 2).split('\n'),
    'HB_EXTRACT_EOF',
    rewrite(target, true),
    `# 5. Build again: it must print release ${first} with "unchanged": true. If hb refuses or it changed, undo and stop: ${undoProject}; ${undoDomain}`,
    'hb build',
    `# 6. Check and install that build, then check the project. Undo: hb rollback, then the undo of step 5.`,
    `hb validate ${build(first)}`,
    `hb install ${build(first)}`,
    'hb doctor',
    `# 7. Remove the moved files from the project, then save the setup. Undo before the commit: ${undoProject}${files.length ? ` ${files.map(quote).join(' ')}` : ''}`,
    ...(files.length ? [`git rm -q -- ${files.map(quote).join(' ')}`] : []),
    `# Save the setup: ${save}, the removed files and the files hb install named in step 6, in one commit.`,
    ref.remote
      ? `# 8. Commit the domain, tag it v${version} and push both to ${ref.remote}: the push publishes the domain. Undo before the push: git -C ${t} tag -d v${version}; git -C ${t} reset --keep HEAD~1; after the push the undo is a new domain commit and tag, never a deleted tag.`
      : `# 8. Commit the domain and tag it v${version}; it stays local: no push. Undo: git -C ${t} tag -d v${version}; git -C ${t} reset --keep HEAD~1`,
    `git -C ${t} add -- ${[domainName, ...files].map(quote).join(' ')}`,
    `git -C ${t} commit -q -m ${quote(`Domain harness ${version}`)}`,
    `git -C ${t} tag v${version}`,
    ...(ref.remote ? [`git -C ${t} push --atomic ${word(ref.remote)} ${word(ref.branch)} v${version}`] : []),
    `# 9. Extend the domain by its git reference again, build release ${second} (it takes the newest matching tag, v${version}, and every other pin stays) and compare it with release ${first}.`,
    rewrite(own.extends),
    'hb build --bump patch',
    `hb diff ${build(first)} ${build(second)}`,
    `# Go on only if hb diff shows no component, policy, check or archon change; otherwise undo: ${undoProject}.`,
    `hb validate ${build(second)}`,
    `hb install ${build(second)}`,
    'hb doctor',
    `# Save the setup as in step 7: ${save} and the files hb install named, in one commit.`,
  ];
  return { text: lines.join('\n') };
}
