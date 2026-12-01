// Test hook for hornbook-integrate: moves DH-1's reviewed head on the project given as argv[2], by a code recheck of a
// new commit on its task branch. The hook runs at one exact step of a finish, so the change is deterministic.
import { commitOnTaskBranch, git, task, tmp, writeJsonFile } from '../../backlog-helpers.mjs';

const project = process.argv[2];
const head = process.argv[3] === 'finding' ? git(project, 'rev-parse', 'origin/main') : commitOnTaskBranch(project, 'DH-1', 'src/dh-1/DH-1.txt');
task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head, findings: process.argv[3] === 'finding' ? [{ id: 'F1', severity: 'blocker', text: 'candidate finding' }] : [] })], { as: 'claude:reviewer' });
