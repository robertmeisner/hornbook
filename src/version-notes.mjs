// The entry a project's change list holds for one version, as the notes of its GitHub release.

// A heading of any level that opens with a version: `## [1.2.0] - <date>`, `### v1.2.1`. Two numbers alone count only when
// a bracket, a date or the line's end follows, so `### 1.5 times faster` ends no entry.
const HEADING = /^ {0,3}#{1,6}[ \t]+\[?v?(\d+\.\d+\.\d+[0-9A-Za-z]*(?:[-+.]+[0-9A-Za-z]+)*|\d+\.\d+(?=\]|[ \t]*$|[ \t]+[-–—(]))/;
// A code span, whose text is no link, or the opening of a link or picture up to the end of its target.
const LINK = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|(!\[[^[\]]*)?\]\(([^\s)<]+)/g;

// The text of `version`'s entry in `changelog`, or null when there is none. With `repository` (GitHub's <owner>/<repo>),
// links to the project's files lead to them at tag v<version>, and pictures to an address that shows them.
export function versionNotes(changelog, version, repository) {
  const lines = changelog.split(/\r?\n/);
  const versions = lines.map((line) => line.match(HEADING)?.[1]);
  const start = versions.indexOf(version);
  if (start < 0) return null;
  const end = versions.findIndex((v, i) => v && i > start);
  const text = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').replace(/^\s*\n/, '').trimEnd();
  if (!text || !repository) return text || null;
  return text.replace(LINK, (all, code, picture, target) => (code || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(target) ? all
    : `${picture ?? ''}](https://github.com/${repository}/${picture === undefined ? 'blob' : 'raw'}/v${version}/${target.replace(/^\.?\//, '')}`));
}
