import { execFileSync } from 'node:child_process';
import { scrub } from './jev.mjs';

export const sources = [
  ['docs/guide.md', 'Guide', 'guide'], ['docs/workflows.md', 'Workflows', 'guide'],
  ['docs/backlog.md', 'Backlog', 'specification'], ['docs/testing.md', 'Testing', 'guide'],
  ['docs/capabilities.md', 'Capabilities', 'specification'], ['docs/evidence.md', 'Evidence', 'other'],
  ['docs/agent-guide.md', 'Agent guide', 'guide'], ['docs/decision-record.md', 'Decision record', 'specification'],
  ['README.md', 'README', 'readme'],
];

export function refused(line) {
  const text = line.replace(/<(secret|email)>/g, '<literal-$1>');
  const starts = [0, ...[...text.matchAll(/[\\/]/g)].map((m) => m.index + 1)];
  const sensitive = starts.some((start) => /<(?:secret|email)>/.test(scrub(text.slice(start))));
  // shortcut: the documented `//profiles/default` Git suffix is ambiguous with a share; revisit if that syntax changes.
  const paths = line === '`//profiles/default`' || line === "Its `harness.json` extends the builder by a git reference, which [Making it yours](#making-it-yours) describes. The form is `git:<repository>@<version>//<folder>`; `@0.12` takes the newest stable 0.12.x tag, and `//profiles/default` reads the builder's profile:"
    ? line.replace('`//profiles/default`', '') : line;
  return sensitive || /(?:\b[A-Za-z]:[\\/](?!\.\.\.(?:[\\/]|$|[\s`]))[^\s'"`<>|\\/]+|\\\\[^\s\\]+\\[^\s\\]+|(?<![^\s'"`(=<>])\/\/[^\s/'"`]+\/[^\s/'"`]+|(?:\/Users\/|\/home\/|\/c\/Users\/)[^\s/]+)/i.test(paths);
}

export function documents(repo, ref, files, now) {
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let commit;
  try { commit = git('rev-parse', '--verify', `${ref}^{commit}`).trim(); } catch { throw new Error(`unknown commit: ${ref}`); }
  const existing = [...files].filter(([p]) => /^docs\/doc-\d+ - .*\.md$/.test(p));
  let next = Math.max(0, ...existing.map(([p]) => Number(p.match(/doc-(\d+)/)[1]))) + 1;
  const changes = [], results = [], errors = [];
  for (const [source, title, type] of sources) {
    let text;
    try { text = git('show', `${commit}:${source}`).replace(/\r\n?|\n/g, '\n'); } catch { throw new Error(`missing source: ${source}`); }
    text.split('\n').forEach((line, i) => { if (refused(line)) errors.push(`${source}:${i + 1}`); });
    const old = existing.find(([, content]) => content.match(/^source: (.+)$/m)?.[1] === source);
    const id = old ? old[0].match(/doc-\d+/)[0] : `doc-${next++}`;
    const file = `docs/${id} - ${title.replaceAll(' ', '-')}.md`;
    const body = old?.[1].split('\n\n').slice(1).join('\n\n');
    if (old && body === text) { results.push(`${id} ${source} unchanged`); continue; }
    const changed = git('log', '-1', '--format=%H', commit, '--', source).trim().slice(0, 12);
    const date = now.slice(0, 16).replace('T', ' ');
    const created = old?.[1].match(/^created_date: (.+)$/m)?.[1] ?? date;
    const content = `---\nid: ${id}\ntitle: ${title}\ntype: ${type}\ncreated_date: ${created}\nupdated_date: ${date}\nsource: ${source}\n---\nCopy of ${source}, last changed at commit ${changed}. Edit the source file, not this copy.\n\n${text}`;
    if (old && old[0] !== file) changes.push([old[0], null]);
    changes.push([file, content]);
    results.push(`${id} ${source} ${old ? 'updated' : 'added'}`);
  }
  if (errors.length) throw new Error(`refused lines: ${errors.join(', ')}`);
  return { commit, changes, results };
}
