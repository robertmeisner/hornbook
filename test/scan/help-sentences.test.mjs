// DH-2894: sentences of the hb ui Help view, moved out of test/ui-page.test.mjs, which starts the page and takes about a minute.
// They are read from the source as text, so a build that changes one hears of it in its first check, not at the landing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const SENTENCES = {
  'src/ui-help.mjs': [
    'The <strong>Backlog.md</strong> link starts the board if needed and opens it in a new tab.',
    'Decisions happen in chat, not on this page.',
    // DH-1285: each revision is read once, in the background, and lists are paged.
    "it reads each project's ledger revision once, in the background, and answers from memory; long lists continue on further pages.",
    // DH-1399, DH-2798: the page follows the ledger only while somebody looks, and what the mark means.
    "Every minute it checks each project's local ledger tip and, when the ledger has moved, reads the newer revision in the background while the old one keeps answering, but only while somebody looks: a project no page was asked for in the last five minutes is not read, and its next page starts that reading at once.",
    'Until it is done, the top bar says how old the shown backlog is, such as <strong>Backlog 12 h old</strong>; the mark goes when the page shows the new state.',
    "A task newer than the page's revision says so and reloads itself.",
  ],
  'src/ui-manual.mjs': [
    // DH-1462
    '<strong>Manual</strong> explains what each part of this page means, with a glossary of the words it uses.',
  ],
  'src/ui-metrics.mjs': [
    '<strong>Metrics</strong> shows what <code>hb metrics</code> reports, by model cohort, with the previous period beside the current one and a six-week trend on each dashboard tile; comparisons across model setups are separate, labelled views.',
    'It is read-only and computes nothing.',
  ],
  'src/ui-tasks.mjs': [
    '<strong>Tasks</strong> opens on Links, which draws each task in its stage column with its links (described below); the switch above it opens the stage board',
  ],
};

test('the views keep the sentences Help is known by', () => {
  const missing = Object.entries(SENTENCES).flatMap(([file, sentences]) => {
    const source = fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    return sentences.filter((sentence) => !source.includes(sentence)).map((sentence) => `${file}: ${sentence}`);
  });
  assert.deepEqual(missing, [], 'a sentence of Help changed; when that is meant, change it here too');
});
