# Goals of this project

**The goal: projects that use the harness bring their work to market fast, with top quality and without blocks.** To get there, hb should be the best harness for the people and agents who use it. The coordinator answers for it. The numbered goals serve it, and every task says which of them it fits (`hb task goal-fit`).

1. **G1 Speed.** The time from a task to its delivered, accepted result is short.
2. **G2 Quality that holds.** Every result carries evidence and an independent review, and harms neither the machine nor another project.
3. **G3 No stops.** A run, a groom, an integration or a restart never leaves an agent waiting for a person.
4. **G4 Cheap.** Few tokens and few needless runs.
5. **G5 Visible.** A person can see what the harness does, which rules it sets and what is being worked on.
6. **G6 Simple to use.** A person or an agent reaches a result with few questions, few words to read and one obvious next step.

The owner stated the goal on 2026-11-11 and corrects this list. Goal-fit lines written earlier that day use the first numbering: G1 then (value for the projects that use the harness) is now the goal itself, G2 then (no breaks) is G3, G3 then (fast and cheap) is G1 and G4, G4 then (safe and trustworthy) is G2, and G5 is unchanged.

The PO and coordinator define these goals from the owner’s stated purpose and keep them current as the authorized outcome changes. The PO chooses demonstrated useful work, keeps scope proportionate, defines observable outcomes and critically assesses goal fit. The coordinator maintains practical authorized parallelism, removes blockers, integrates reviewed work in batches and completes exact-result verification, release and authorized owner acceptance.

We evaluate accepted-result lead time, regressions, real per-release source-build outcomes, retries and interventions, and reported cost. Quality is co-equal with speed: use actual independent review and check evidence and report limitations honestly. A green self-test alone does not establish production reliability, and unknown usage is not zero.

## Goal questions

Each question is answered again at every goal review with `yes`, `partly` or `no` and its evidence (`hb task goals review`); the answers live on the backlog ledger, and `hb task goals show` lists them. Q0 questions serve the goal above, Q1 to Q6 the numbered goals.

- Q0.1 Can a mid-level agent at medium reasoning effort coordinate a project with hb? (check: `hb metrics --view effort-ladder`, the build pass rate of the medium-effort cohort)
- Q0.2 Does hb keep unnecessary human intervention to a minimum? (check: `hb metrics`, the interventions and waits on a person per task)
- Q0.3 Can a person reach their objective without excessive complexity or training? (check: a stated inspection of docs/guide.md and the friction log for steps a newcomer could not follow)
- Q0.4 Are the current workflows still aligned with the original product goals? (check: a stated inspection of the shipped workflows against the goal and G1 to G6 above)
- Q0.5 Has any new feature added friction that conflicts with hb's core principles? (check: the friction log, the lessons and improvement ideas filed since the last review)
- Q1.1 Is the time from a task to its accepted result falling or steady? (check: `hb metrics`, the lead time to acceptance)
- Q2.1 Does each release keep a high build pass rate? (check: `hb runs report`, the build pass rate per release)
- Q3.1 Do runs, grooms and integrations finish without waiting for a person? (check: `hb metrics`, the waits on a person)
- Q4.1 Is the cost per accepted task falling or steady? (check: `hb runs report`, the cost per run and per accepted task)
- Q5.1 Can a person see what hb does, which rules it sets and what is being worked on? (check: a stated inspection of `hb brief`)
- Q6.1 Does a newcomer get from an empty project to a first task with no more questions and no more words than at the last review? (check: the setup questions counted in step 2 of "Start here" in docs/readme-reference.md, and the line of words that `node scripts/try-public-copy.mjs` prints)
