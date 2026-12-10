import fs from 'node:fs';
import path from 'node:path';

// Reads the folder relative to the working directory, which is the project root when the check runs.
const dir = 'assets/sprites';
const RULE = /^[a-z0-9]+(-[a-z0-9]+)*\.(png|webp|jpg)$/;
if (!fs.existsSync(dir)) process.exit(0);
const bad = fs.readdirSync(dir).filter((name) => !RULE.test(name));
for (const name of bad) console.error(`not kebab-case: ${path.join(dir, name)}`);
process.exit(bad.length ? 1 : 0);
