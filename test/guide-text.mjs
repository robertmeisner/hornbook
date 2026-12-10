// DH-991: the whole user guide as one text, so a test that asserts on what the guide says passes whether the guide is
// one file or an index (guide.md) plus topic files (guide/<name>.md). `dir` is the builder's docs/ folder, or
// skills/hb-guide/ of a release or an installed copy. Not a test file: npm test runs only *.test.mjs.
import fs from 'node:fs';
import path from 'node:path';

const BUILDER_DOCS = path.join(import.meta.dirname, '../docs');

// guide.md, then each topic file it links as guide/<name>.md (an anchor is allowed), in order of first link, then the .md
// files in guide/ it does not link, by file name (DH-1783: the generated index may lag a new page until the next release
// build), joined by one newline. Throws naming the file when a linked file is missing.
export function guideText(dir = BUILDER_DOCS) {
  const guide = fs.readFileSync(path.join(dir, 'guide.md'), 'utf8');
  const linked = [...new Set([...guide.matchAll(/\]\(guide\/([^)#/\s]+\.md)(?:#[^)]*)?\)/g)].map((m) => m[1]))];
  const folder = path.join(dir, 'guide');
  const present = fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name) : [];
  const missing = linked.find((name) => !present.includes(name));
  if (missing) throw new Error(`guide.md links ${path.join(folder, missing)}, which does not exist`);
  const unlinked = present.filter((name) => !linked.includes(name)).sort();
  return [guide, ...[...linked, ...unlinked].map((name) => fs.readFileSync(path.join(folder, name), 'utf8'))].join('\n');
}
