import { scrub } from './jev.mjs';
import { parseYaml } from './format.mjs';
import { spawnGit } from './ledger.mjs';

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
  return sensitive || /\bfile:\/\/(?!localhost(?:\/|$))[^\s/]+\/[^\s/]+/i.test(line) || /\bfile:\/\/(?:localhost)?\/(?:home|Users|c\/Users)\/[^\s/]+/i.test(line) || /(?:\b[A-Za-z]:[\\/](?!\.\.\.(?:[\\/]|$|[\s`]))[^\s'"`<>|\\/]+|\\\\[^\s\\]+\\[^\s\\]+|(?<!(?<![A-Za-z0-9+./-])[A-Za-z][A-Za-z0-9+.-]*:)(?<![^\s'"`(=<>|;&:])\/\/[^\s/'"`]+\/[^\s/'"`]+|(?<![\w./~-])(?:\/Users\/|\/home\/|\/c\/Users\/)[^\s/]+)/i.test(line);
}

const topicSource = /^docs\/guide\/([a-z0-9-]+)\.md$/;

export function documents(repo, ref, files, now) {
  // As execFileSync: a git that started and failed throws, and stdout comes back untrimmed. A start that never happened
  // has already thrown, and the catches below let it through instead of reading it as an unknown commit or source (DH-17).
  const git = (...args) => {
    const res = spawnGit(args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (res.status !== 0) throw Object.assign(new Error(`git ${args.join(' ')} exited with status ${res.status}`), { gitFailed: true });
    return res.stdout;
  };
  let commit;
  try { commit = git('rev-parse', '--verify', `${ref}^{commit}`).trim(); } catch (e) {
    if (!e.gitFailed) throw e;
    throw new Error(`unknown commit: ${ref}`);
  }
  const existing = [...files].filter(([p]) => /^docs\/[^/]+\.md$/.test(p)).map(([file, content]) => {
    const front = content.replace(/\r\n?/g, '\n').match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
    if (!front) return null;
    const meta = parseYaml(front[1]);
    return { file, content, meta };
  }).filter(Boolean);
  let next = Math.max(0, ...existing.map(({ meta }) => Number(/^doc-(\d+)$/.exec(meta.id)?.[1] ?? 0))) + 1;
  // The guide's topic files follow the nine, so the nine keep their ids and their place in the results.
  const topics = [];
  for (const entry of git('ls-tree', '-z', commit, 'docs/guide/').split('\0')) {
    const path = /^\d+ blob \S+\t(.+)$/.exec(entry)?.[1];
    const name = topicSource.exec(path ?? '')?.[1];
    if (name) topics.push([path, `Guide ${name.replaceAll('-', ' ')}`, 'guide']);
  }
  const changes = [], results = [], errors = [];
  for (const [source, title, type] of [...sources, ...topics]) {
    let text;
    try { text = git('show', `${commit}:${source}`).replace(/\r\n?|\n/g, '\n'); } catch (e) {
      if (!e.gitFailed) throw e;
      throw new Error(`missing source: ${source}`);
    }
    text.split('\n').forEach((line, i) => { if (refused(line)) errors.push(`${source}:${i + 1}`); });
    const old = existing.find(({ meta }) => meta.source === source && /^doc-\d+$/.test(meta.id));
    const id = old ? old.meta.id : `doc-${next++}`;
    const file = `docs/${id} - ${title.replaceAll(' ', '-')}.md`;
    const body = old?.content.split('\n\n').slice(1).join('\n\n');
    if (old && body === text) { results.push(`${id} ${source} unchanged`); continue; }
    const changed = git('log', '-1', '--format=%H', commit, '--', source).trim().slice(0, 12);
    const date = now.slice(0, 16).replace('T', ' ');
    const created = old?.meta.created_date ?? date;
    const content = `---\nid: ${id}\ntitle: ${title}\ntype: ${type}\ncreated_date: ${created}\nupdated_date: ${date}\nsource: ${source}\n---\nCopy of ${source}, last changed at commit ${changed}. Edit the source file, not this copy.\n\n${text}`;
    if (old && old.file !== file) changes.push([old.file, null]);
    changes.push([file, content]);
    results.push(`${id} ${source} ${old ? 'updated' : 'added'}`);
  }
  for (const { file, meta } of existing) {
    if (topicSource.test(meta.source) && /^doc-\d+$/.test(meta.id) && !topics.some(([path]) => path === meta.source)) {
      changes.push([file, null]);
      results.push(`${meta.id} ${meta.source} removed`);
    }
  }
  if (errors.length) throw new Error(`refused lines: ${errors.join(', ')}`);
  return { commit, changes, results };
}
