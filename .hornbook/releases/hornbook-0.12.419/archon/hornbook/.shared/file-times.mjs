// Node test reporter: one `# hb-test-file <ms> <path>` line per test file, slowest first. Node built-ins only.
// A file's time is the sum of its top-level (nesting 0) test durations, so module top-level code is not counted.
import path from 'node:path';

export default async function* fileTimes(source) {
  const ms = new Map();
  for await (const { type, data } of source) {
    if ((type === 'test:pass' || type === 'test:fail') && data.nesting === 0 && data.file) ms.set(data.file, (ms.get(data.file) ?? 0) + (data.details?.duration_ms ?? 0));
  }
  for (const [file, t] of [...ms].sort((a, b) => b[1] - a[1])) yield `# hb-test-file ${Math.round(t)} ${path.relative(process.cwd(), file).replaceAll('\\', '/')}\n`;
}
