// The test files one acceptance criterion's text names (DH-1348, DH-1974): a token whose base name looks like *.test.*,
// *.spec.*, *_test.* or test_*.*, without trailing dots or colons, each once in order. hb deliver's acceptance packet and
// hornbook-judge's evidence step share it. components/workflows/.shared/criterion-tests.mjs and
// components/backlog/lib/criterion-tests.mjs are byte-identical copies, because a workflow script cannot import src and
// hb's host copy holds only bin, src and components/backlog/lib. A test keeps them equal; edit both together.
import path from 'node:path';

export const criterionTests = (text) => [...new Set(String(text ?? '').split(/[\s`'"()[\]{},;]+/)
  .map((t) => t.replace(/[.:]+$/, ''))
  .filter((t) => /\.(?:test|spec)\.|_test\.|^test_.*\./.test(path.posix.basename(t))))];
