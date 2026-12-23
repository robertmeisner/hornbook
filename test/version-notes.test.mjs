// The entry of one version in a change list, and its links as they work on a GitHub release page. Text in, text out.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { versionNotes } from '../src/version-notes.mjs';

const REPO = 'acme/app';
const FILE = 'https://github.com/acme/app/blob/v1.2.0/';
const PICTURE = 'https://github.com/acme/app/raw/v1.2.0/';
const linked = (line) => versionNotes(`## [1.2.0]\n\n${line}\n`, '1.2.0', REPO);

describe('version notes', () => {
  test('links lead to the files at the tag, and pictures are shown', () => {
    for (const [from, to] of [
      ['[a](docs/use.md#start)', `[a](${FILE}docs/use.md#start)`],
      ['[a](./docs/use.md)', `[a](${FILE}docs/use.md)`],
      ['[a](/docs/use.md "Use it")', `[a](${FILE}docs/use.md "Use it")`],
      ['[`hb cut`](docs/cut.md) and [b](b.md)', `[\`hb cut\`](${FILE}docs/cut.md) and [b](${FILE}b.md)`],
      ['![a](docs/a.png)', `![a](${PICTURE}docs/a.png)`],
      ['[![a](./a.png)](docs/use.md)', `[![a](${PICTURE}a.png)](${FILE}docs/use.md)`],
    ]) assert.equal(linked(from), to);
    for (const same of ['[a](https://example.org/a.md)', '![a](https://example.org/a.png)', '[a](mailto:a@example.org)', '[a](#start)', '[a](//example.org/a)', 'write `[a](docs/use.md)` for a link']) assert.equal(linked(same), same);
    // Without a repository on GitHub there is no address to lead to.
    assert.equal(versionNotes('## 1.2.0\n[a](docs/use.md)\n', '1.2.0'), '[a](docs/use.md)');
  });

  test('an entry holds the text of its version only', () => {
    const list = [
      '# Changelog', '', '## Unreleased', '', 'soon', '',
      '## 11.2.0', '', 'eleven', '',
      '### [1.2.1](https://github.com/acme/app/compare/v1.2.0...v1.2.1) (2026-12-02)', '', '### Bug Fixes', '', '* patch', '',
      '## [1.2.0] - 2026-12-01', '', '### Added', '', '- 1.1.1 is named here', '#### 3 more', '',
      '### [1.1.1]', '', 'one one one', '',
      '## [1.2.0-beta] - 2026-11-01', '', 'beta', '',
      '## v1.1.0', '', 'one one', '',
      '## [1.0.1]', '',
      '## 1.0.0', '', 'zero', '',
      '## 0.9', '', 'last', '',
    ];
    const entries = {
      '11.2.0': 'eleven',
      '1.2.1': '### Bug Fixes\n\n* patch',
      '1.2.0': '### Added\n\n- 1.1.1 is named here\n#### 3 more',
      '1.1.1': 'one one one',
      '1.2.0-beta': 'beta',
      '1.1.0': 'one one',
      '1.0.1': null,
      '1.0.0': 'zero',
      '0.9': 'last',
      '1.2': null,
      '2.0.0': null,
    };
    for (const end of ['\n', '\r\n']) for (const [version, text] of Object.entries(entries)) assert.equal(versionNotes(list.join(end), version, REPO), text, `${version} with ${JSON.stringify(end)}`);
  });

  test('a heading that opens with a plain number ends no entry', () => {
    const text = '### 1.5 times faster\n\nyes\n\n### 24.04 and later\n\nalso';
    assert.equal(versionNotes(`## [1.2.0]\n${text}\n\n## 1.1 (2026-01-01)\n\nold\n`, '1.2.0', REPO), text);
  });
});
