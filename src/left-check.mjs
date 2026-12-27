// DH-3013: ends the check that a pump which was killed hard left running for its early landing (DH-2999). The recorded number may
// belong to another program by now, so nothing is signalled unless the recorded identity and a fresh reading are both there and
// equal; elsewhere (liveOwner) a missing one counts as the same process, because there it only makes hb wait.
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { processStart } from './retrospect.mjs';

// `checking` is the lane's record of the running check, { pid, identity }. True once that process has ended, with what it started.
export async function endLeftCheck({ pid, identity }, read = processStart) {
  const proven = () => typeof identity === 'string' && identity !== '' && read(pid) === identity;
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || !proven()) return false;
  await endTree({ pid, signalCode: null, get exitCode() { return proven() ? null : 0; } });
  return !proven();
}
