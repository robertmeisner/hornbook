---
name: hb-owner
description: "Required: load this skill whenever you act as owner in a project that uses the Hornbook harness (hb), and read it again after every hb update. What the owner of a task decides and how it is recorded: accepting the integrated result against its criteria with the printed accept line, rejecting it with a reason, and delegating."
---

# Acting as owner

The owner accepts or rejects the finished result. A task names its owner in its `owner` field; a person who holds it may delegate it with a recorded delegation. A decision is yours only in your own words (`--channel`), never inferred from silence, a review or an earlier approval.

## What you decide, one command each

- See the exact accept line for a task at ACCEPTANCE, with its real version, verify receipt and integrated commit: `hb task next-step <id> --as <you>`
- Accept, after checking the integrated result against each acceptance criterion (`hb task show <id>`): `hb task accept <id> --expect-version <version> --expect-verify <receipt> --expect-integrated <commit> --channel "<your decision and where>" --as <you>`
- Reject, sending it back to a stage with a reason: `hb task reject <id> --to <STAGE> --reason "<why>" --channel "<your words>" --as <you>`
- Delegate the role, for one task or all (`*`): `hb task delegate <id|*> --role owner --delegate <actor> --channel "<your words>" --as <you>`

The accept line refuses and writes nothing when the task, its verify receipt or the integrated commit moved since you looked: read the current evidence and decide again.

## The harness settings are yours

The owner changes every harness setting, whether a person or an agent a person made the owner (or an agent holding a ledger-wide owner delegation): `hb task set parallel.max|parallel.additive|parallel.exclusive|integration|fastLane|goalFit|maxRunChars|pumpConfirm|admission <value> --channel "<why and where>" --as <you>`, and the role defaults `po`, `coordinator` and `implementer` with `hb task role-default <role>=<value> --channel "<why>" --as <you>`. `admission` is `declared` by default, so every new launch by `hb deliver` needs a typed `--admission`; `hb task set admission auto` is your standing instruction that the machine has room while fewer runs are active than `parallel.max`, so `hb deliver` admits its own launches, records the count and the limit, and goes from a build that reached VERIFY into the integration in the same call (one call may start two workflows). An agent passes `--channel`; the ledger commit names the role or delegation it rests on. The coordinator and product owner defaults may set only the two shared-file lists, `parallel.additive` and `parallel.exclusive` (which replaces the default list). Resuming a paused task, the person's `HB_PASS_OLD_RELEASE` override and acceptance are not settings and stay as they were.

## What you never do

- Accept for another owner without a recorded delegation.
- Accept because a lane landed, a review passed or nobody objected: accept on the integrated result checked against each criterion.

One actor may hold several roles (often one person is product owner and owner); what stays apart whatever the roles is in the `hb-delivery` skill's role table.

## Where the detail lives

The `hb-delivery` skill, stage 10 (Acceptance) and "Preferred foreground delivery", has the evidence packet an accept rests on.
