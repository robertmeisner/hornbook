# DH-1864: an acceptance that looked uncounted

On 2026-12-10 the coordinator accepted DH-1767, and hb at once said the task still waited for acceptance. The acceptance had counted. Another hb process, the launch of a groom run, fetched the ledger at the same moment, got origin's answer from just before the acceptance landed, and moved this checkout's copy of the ledger (`refs/remotes/origin/hb/backlog`) back over it. Every read in the next 12 seconds read that older copy.

## What happened

| Time (UTC) | Event | Evidence |
|---|---|---|
| 23:23:03 | Ledger at `60b07764f` ("Owner accepts DH-1757") | reflog: `update by push` |
| 23:23:06.6 | `hb run hornbook-groom --task DH-1863` starts (pid 3899660, run `b20449f9`) | `.hornbook/last-run-1796944986556-3899660-6ce8aa50.log` |
| 23:23:13 | `hb task accept DH-1767` builds `eda1ac7b5` on `60b07764f` | commit date, `Hb-Actor: claude:dh-coordinator` |
| 23:23:16 | The accept's push moves the ref to `eda1ac7b5` | reflog: `60b07764f eda1ac7b5 update by push` |
| 23:23:16 | A fetch moves it back to `60b07764f` | reflog: `eda1ac7b5 60b07764f fetch -q origin +refs/heads/hb/*:refs/remotes/origin/hb/*: forced-update` |
| 23:23:16.6 | The launch ends its 9958 ms preparation | the run log's `prepare` line and first heartbeat |
| 23:23:28 | Another fetch of the same form moves it forward again | reflog: `fast-forward` to `eda1ac7b5` |
| 23:23:33 | The second accept builds `e76929f9a` on `eda1ac7b5` | commit parent |

The accept printed `DH-1767 ACCEPTANCE`: it read the stage from the ref after its write, and the ref had just gone back. `hb task status` a few seconds later reused the accept's own fetch, which was under 30 seconds old, and read the same older ref.

`hb task status DH-1767 --ref <commit> --no-fetch` gives DONE at `eda1ac7b5` and at `e76929f9a`. At `60b07764f` it gives exactly what the coordinator saw: `todo DONE: no owner acceptance` (groom run `9ceeca8a`, `step-evidence/draft-r1/status-at-ledger-commits.txt`). The first receipt counted. Only the reads after it were stale.

## The process that fetched

The reflog records the fetch's own command line: `fetch -q origin +refs/heads/hb/*:refs/remotes/origin/hb/*`, without `--prune`. `fetchLedger` (the fetch behind `hb task`, the pump and `hb watch`) always passes `--prune`, so the fetch was not `fetchLedger`. Two hb sites run exactly this command:

- `ledgerTip` in `src/archon.mjs`, which `hb run` calls as the last step of a launch's preparation, to note the ledger tip before the run.
- `loadTask` in `components/workflows/.shared/gate.mjs`, the `load` step at the start of a run.

The DH-1863 groom's `load` step started after its provenance step, at 23:23:26, so it made the 23:23:28 fast-forward. The rewind at 23:23:16 falls in the last second of that launch's preparation, which ends with `ledgerTip`. So the fetch that moved the ref back was the `ledgerTip` fetch of `hb run hornbook-groom --task DH-1863`. The pump did not start that run: its monitor first saw it at 23:23:52 (`.hornbook/monitor/events.jsonl`, seq 619).

## Why git let the fetch move the ref back

Git checks a fetch's ref update against the value it read for the local ref. If the ref moves after that read, git refuses the update with `cannot lock ref ... is at <newer> but expected <older>` (groom run `9ceeca8a`, `step-evidence/draft-r3/fetch-race-reference-transaction.txt`). Git reads that value after origin has sent its list of refs. So there is a window: origin answers before the push lands, and the writer moves the local ref before the fetcher reads it. The fetcher then sees the newer commit as the old value, and its forced refspec replaces it with origin's older answer. In the incident the window was under a second, from GitHub's answer to the launch's local read.

Reproduction with git 2.56. A wrapper holds origin's answer for 2 seconds, and the writer pushes inside that time:

```sh
git init -q --bare -b main origin.git && git init -q -b main w && cd w
git commit -q --allow-empty -m O && git remote add origin ../origin.git
git push -q origin HEAD:refs/heads/hb/backlog && git fetch -q origin
O=$(git rev-parse HEAD); git commit -q --allow-empty -m N; N=$(git rev-parse HEAD)
printf '#!/bin/sh\ngit-upload-pack "$@" | { sleep 2; cat; }\n' > ../slow; chmod +x ../slow
git -c protocol.version=0 fetch -q --upload-pack="$PWD/../slow" origin '+refs/heads/hb/*:refs/remotes/origin/hb/*' &
sleep 1; git push -q origin "$N:refs/heads/hb/backlog"; wait
git reflog show --format='%h %gs' refs/remotes/origin/hb/backlog | head -2
```

Output (O = `c3ba576`, N = `3a8c7b4`):

```
c3ba576 fetch -q --upload-pack=.../slow origin +refs/heads/hb/*:refs/remotes/origin/hb/*: forced-update
3a8c7b4 update by push
```

This is the pattern in the incident: `update by push`, then a forced-update back to the commit before it. The same race run against `fetchLedger` after this change leaves the ref on N, and the reflog gets no rewind entry. `test/ledger-fetch-rewind.test.mjs` sets up this order without timing: its route moves the ref to a newer local commit before the real fetch runs.

Ruled out: the owner lookup at the old commit (the stage at `eda1ac7b5` is DONE) and the read caches (they key on the ledger commit, and the commit they were given was `60b07764f`).

## What changed

- `fetchLedger` fetches origin's hb branches into a private copy (`refs/hb/fetched/...`). It then forces and prunes the other tracking refs from that copy, as the fetch did before. The ledger ref moves only by compare-and-swap from the value read before the fetch. A ref another process moved ahead meanwhile is kept. A ledger rewritten on origin is still taken and logged in `ledger-rewrites`.
- `ledgerTip` in `src/archon.mjs`, the fetch that moved the ref back here, now calls `fetchLedger`.
- `hb task accept` reads the stage at the commit it wrote. When that stage is not DONE, it exits 1 and names the failing gate's reasons. The receipt stays written.

## Left open

Other forced fetches into the tracking refs can still move the ledger ref back:

- the `load` step in `components/workflows/.shared/gate.mjs`, the second fetch in the table;
- every `+refs/heads/*:refs/remotes/origin/*` fetch, such as the `cannot fetch` steps in `gate.mjs` and the fetch in `src/archon.mjs` that refreshes every branch;
- any plain `git fetch` or `git pull`, by a person or another tool.

`hb task accept` is safe from all of these, because it reads at its own commit. Moving the remaining hb sites onto `fetchLedger`, or excluding `hb/backlog` from their refspecs as `src/deliver.mjs` already does, is a follow-up.
