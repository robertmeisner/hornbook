import path from 'node:path';
import fs from 'node:fs';
import { agentSession, forgetLeftChat, personNameRefusal } from '../src/agent-session.mjs';
import { assertStoreSeparate, MANIFEST_NAMES, oldNamesNotice, STATE_DIRS } from '../src/names.mjs';
import { userHome } from '../src/util.mjs';

export function withLocalGit(action, writeFree = false) {
  // The local gates run before route discovery. Even a promisor remote must stay untouched here.
  const local = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };
  if (writeFree) {
    Object.assign(local, { GIT_OPTIONAL_LOCKS: '0', GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' });
    for (const key of Object.keys(process.env)) if (key.toUpperCase().startsWith('GIT_TRACE')) local[key] = '0';
  }
  const saved = Object.keys(local).map((key) => [key, process.env[key]]);
  Object.assign(process.env, local);
  try { return action(); }
  finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export function guardActor(projectDir, name, called, readOnly = false) {
  // First, before the release gate and also with no active release: a person's name is not for an agent session.
  const session = agentSession();
  const refusal = personNameRefusal({ actor: process.env.HB_ACTOR, command: called, name, session, project: projectDir });
  if (readOnly) {
    if (refusal) throw new Error(refusal);
    return session;
  }
  if (refusal) { console.error(refusal); process.exit(1); }
  // hb start still says that the chat its environment names cannot be recorded from there.
  if (name !== 'start') forgetLeftChat(session);
  return session;
}

// A global command in a home that holds no hb project (a settings file or state contents) has no project state to
// protect: a bare .git does not make the folder a project.
export function guardProject(project, required = true, inspectStore = false) {
  try {
    const line = oldNamesNotice(project);
    const present = (file) => { try { fs.lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
    const projectFiles = [...MANIFEST_NAMES, STATE_DIRS[1]].some((name) => present(path.join(project, name)));
    const stateFiles = ['active.json', 'ledger.json', 'releases', 'build'].some((name) => present(path.join(project, STATE_DIRS[0], name)));
    if (required || projectFiles || stateFiles) assertStoreSeparate(project, userHome(), { inspectStore });
    if (line) console.error(line);
  } catch (e) { console.error(`hb: ${e.message}`); process.exit(1); }
}
