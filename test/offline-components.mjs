import fs from 'node:fs';

// A build resolves every listed component, switched off or not, so a test project on hb:default leaves out each downloaded one to stay offline.
const profile = JSON.parse(fs.readFileSync(new URL('../profiles/default/hornbook.json', import.meta.url), 'utf8'));

export const OFFLINE_COMPONENTS = Object.fromEntries(
  Object.entries(profile.components).filter(([, c]) => c?.source?.type !== 'local').map(([name]) => [name, null]),
);
