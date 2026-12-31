// The start of an engine command a person copies: its home, when named, and its program, quoted for the platform's shell.
import { shellArg } from '../components/backlog/lib/format.mjs';
import { quotePs } from './util.mjs';

export const engineCommand = (bin, home, platform = process.platform) => (platform === 'win32'
  ? `${home ? `$env:ARCHON_HOME=${quotePs(home)}; ` : ''}& ${quotePs(bin)}`
  : `${home ? `ARCHON_HOME=${shellArg(home)} ` : ''}${shellArg(bin)}`);
