import path from 'node:path';

export function fixtureEnv(bin, programs, base = process.env) {
  return { ...base, PATH: bin + path.delimiter + base.PATH };
}
