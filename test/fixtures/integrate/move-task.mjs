// Test hook for harness-integrate: moves DH-1's reviewed head on the project given as argv[2], by a code recheck of a
// new commit on its task branch. The hook runs at one exact step of a finish, so the change is deterministic.
import { commitOnTaskBranch, task, tmp, writeJsonFile } from '../../backlog-helpers.mjs';

const project = process.argv[2];
const head = commitOnTaskBranch(project, 'DH-1', 'src/dh-1/DH-1.txt');
task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head, findings: [] })], { as: 'claude:reviewer' });
