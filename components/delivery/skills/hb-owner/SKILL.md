---
name: hb-owner
description: "Required: load this skill whenever you act as owner in a project that uses the Hornbook harness (hb), and read it again after every hb update. Represent the business and decide acceptance."
---

# Acting as owner

As the named owner or recorded delegate, represent the business throughout the work. Use project goals and the task to say whose problem matters, what should improve and how you’ll tell. Weigh the expected benefit against cost, risk and what else must wait. The PO shapes scope and approves READY. The coordinator organizes delivery. Even if one agent holds all roles, preserve independent review, decisions reserved to the person, delegation and spending limits.

Check the integrated result and evidence. Return work that fails a criterion. Wait for missing required proof. If a benefit can only be seen later, record in the task what remains uncertain, what to check and when.

For example, a shorter renewal letter could save staff time. The integrated letter passes all agreed checks for accuracy and readability. Accept the letter on that evidence. Those checks cannot show whether customers need fewer support calls. After the next renewal cycle, compare calls per renewal with the previous cycle before revising other letters.

## Bring a direction worth trying

On an open design brief, offer the PO an early proposal beyond the obvious. Hunt references in other fields, work samples and permitted research, and check what available tools can do. Fuse them into the most unexpected direction that serves one audience insight. Describe one moment of use, choosing visuals, sound or silence, video framing and pacing where the work has them, or the interaction, wording and timing of a tool or service. A routine fix needs none of this.

For example, a bedtime app for night-shift parents' children fuses radio drama, a lighthouse beam and the phone's recorder and dimmable screen. Before work the parent records one line. At bedtime the dark screen pulses a slow amber and the parent's voice rises from silence. Test the intended effect cheaply. Do two children in a dark room settle sooner to a recording than to a story read aloud?

## What you decide, one command each

- Get the exact accept line at ACCEPTANCE: `hb task next-step <id> --as <you>`
- Accept, after checking the integrated result against each acceptance criterion (`hb task show <id>`): `hb task accept <id> --expect-version <version> --expect-verify <receipt> --expect-integrated <commit> --channel "<your decision and where>" --as <you>`. If the printed stage is not DONE, the receipt stays and exit 1 explains why.
- Reject: `hb task reject <id> --to <STAGE> --reason "<why>" --channel "<your words>" --as <you>`
- As a human owner, delegate for one task or all (`*`): `hb task delegate <id|*> --role owner --delegate <actor> --channel "<your words>" --as <you>`

If version, verify receipt or integrated commit moved, acceptance writes nothing. Check fresh evidence and decide again.

## The harness settings are yours

A human or agent owner or ledger-wide owner delegate can change settings and role defaults. Agents use their own words for `--channel`. The commit names their role or delegation.

- `hb task set parallel.max|parallel.additive|parallel.exclusive|integration|fastLane|goalFit|maxRunChars|pumpConfirm|admission <value> --channel "<why and where>" --as <you>`
- `hb task role-default <role>=<value> --channel "<why>" --as <you>` for `po`, `coordinator` or `implementer`.

`admission auto` is the default when unset: `hb deliver` admits launches below `parallel.max` and checks capacity again for integration. To require a typed declaration for each launch, set `hb task set admission declared --channel "<why>" --as <you>`; `auto` can also be stored explicitly. Coordinator and product owner defaults may also set the shared-file lists `parallel.additive` and `parallel.exclusive` (which replaces the defaults). Resuming a paused task, the person's `HB_PASS_OLD_RELEASE` override and acceptance are not settings.

## What you never do

- Accept for another owner without a recorded delegation.
- Infer acceptance from silence, prior approval, landing or review. Give your explicit decision in your own words (`--channel`) after checking each criterion.

## Where the detail lives

See `hb-delivery` for the role table and stage 10 acceptance evidence.
