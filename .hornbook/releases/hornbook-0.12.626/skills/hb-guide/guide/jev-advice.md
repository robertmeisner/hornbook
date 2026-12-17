# Hornbook guide: Jev advice in builds and reviews

With Jev mode on, a `hornbook-task` builder can ask Jev whether each acceptance criterion is met, and a reviewer can ask whether a blocker it is about to report is real; this page says what is asked, what is sent, where each request is recorded and how `hb metrics` counts it.

The answer is advice only. The builder still decides on its own reading of the evidence whether the work is done, and the reviewer whether to keep a blocker. No gate, verdict, receipt or finding disposition reads the answer, and a run goes the same way whether Jev answered or not.

**When it is offered.** The setting is the one [Jev mode](models.md#jev-mode) describes: `"jev": true` in `hornbook.json`. With it on, the provenance step runs `gate.mjs jev-ready`, which writes `jev-advice/ready.json` in the run's artifacts only when the launcher exists, and the implement, implement-continue, fix and review prompts offer the request when that file is there. With Jev off, the build holds none of these lines.

**What is asked.**

- `gate.mjs jev-advice <artifacts> criteria --step <step>`: one yes/no question per acceptance criterion of the run's `message.md`, "does the change at HEAD meet it?". A builder asks once, after its closest checks pass and before it reports complete. It prints one line per criterion, such as `jev criterion #2: met (selected, p=0.9)`; `not met` and `unsure` are the other answers.
- `gate.mjs jev-advice <artifacts> finding <file> --step review`: one question about the finding the file holds, "does the change at HEAD have this defect?". A reviewer asks once per blocker before reporting it. It prints `jev finding: defect present (...)`, `defect absent (...)` or `unsure (...)`.

Both commands always exit 0. Without a usable launcher they print `jev: unavailable (<cause>)` and start no process; when Jev starts but does not answer they print `jev: no answer (<cause>)`.

**What is sent.** Each request goes through the shared launcher, as every Jev call does, stays within the 96,000-character limit and has its text scrubbed of secrets, absolute paths and e-mail addresses first.

- For the criteria: the criteria, each at most 4,000 characters; the latest check results (the newest `post-fix/<round>/checks.json`, else `checks.json`), one line per check with its exit code and command; and the diff since the claim baseline. When the request is too large the diff is cut to fit, or left out when fewer than 200 characters of it would remain.
- For a finding: the finding text, and a passage of each repository file it names, read at HEAD, as an adjudication reads it. The working tree is not read.

**Where it is recorded.** Each request appends one line to `jev-advice/requests.jsonl` in the run's artifacts: `step`, `kind` (`criteria` or `finding`), `called`, `cause` when there is no answer, `questions`, `answers` (value, status and probability, and the criterion number for a criteria request), `model` and `request`, the number of the folder `jev-advice/<n>/` that holds the request and Jev's response.

**How it is counted.** `hb metrics` reports `quality.jev_advice` for each model cohort and never pooled: the requests that reached the launcher, with `notCalled` and `questions` beside them, over the runs started in the window. The sample size is the runs that recorded a request. There is no limit on requests per run.
