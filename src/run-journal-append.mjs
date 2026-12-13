import fs from 'node:fs';

export function appendJournal(file, row, durable = false) {
  try {
    const fd = fs.openSync(file, 'a+');
    try {
      const { size } = fs.fstatSync(fd);
      const last = Buffer.alloc(1);
      if (size && fs.readSync(fd, last, 0, 1, size - 1) !== 1) {
        throw new Error('could not read the final byte');
      }
      // Keep the separator and record together even when another run appends.
      const bytes = Buffer.from(`${size && last[0] !== 10 ? '\n' : ''}${JSON.stringify(row)}\n`);
      const written = fs.writeSync(fd, bytes);
      if (written !== bytes.length) throw new Error(`wrote ${written} of ${bytes.length} bytes`);
      if (durable) fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
  } catch (cause) {
    throw new Error(`Cannot append to run journal ${file}: ${cause.message}. Wait for writers to finish and inspect the journal for the record before retrying.`, { cause });
  }
}
