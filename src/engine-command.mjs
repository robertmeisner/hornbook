// The start of an engine command a person copies: its home, when named, and its program, quoted for the platform's shell.
import path from 'node:path';
import { shellArg } from '../components/backlog/lib/format.mjs';
import { archonBase } from './archon-home.mjs';
import { quotePs } from './util.mjs';

export const engineCommand = (bin, home, platform = process.platform) => (platform === 'win32'
  ? `${home ? `$env:ARCHON_HOME=${quotePs(home)}; ` : ''}& ${quotePs(bin)}`
  : `${home ? `ARCHON_HOME=${shellArg(home)} ` : ''}${shellArg(bin)}`);

// The same for a run held in `home`, which a pasted command must name unless it is the usual one, the effective base (DH-1152).
export const homeCommand = (bin, home, platform) => engineCommand(bin, home && path.resolve(home) !== path.resolve(archonBase()) ? home : undefined, platform);
