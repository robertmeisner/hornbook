# Workflow run costs

What each task has cost so far in Archon workflow runs, for comparing runs and releases. Token counts and USD are the totals Archon recorded for each run; completeness is not guaranteed. USD exists only for runs on the Claude provider, which reports cost; earlier runs on Codex report tokens only. Input tokens include cached reads, so they overstate what was paid for.

Collected 2026-11-03 from `archon workflow runs` and `archon workflow get`. Until DH-23 records this automatically, the coordinator regenerates this file after each batch of runs.

## Per task

| Task | Runs | Workflows | Input | Output | USD (Claude runs) | Minutes |
|---|---|---|---|---|---|---|
| DH-3 | 1 | groom | 2.25M | 25k | – | 22 |
| DH-4 | 1 | groom | 1.82M | 29k | – | 13 |
| DH-5 | 1 | groom | 1.60M | 15k | – | 10 |
| DH-6 | 3 | groom, task | 6.39M | 55k | – | 48 |
| DH-7 | 1 | groom | 1.20M | 13k | – | 8 |
| DH-8 | 1 | groom | 1.60M | 15k | – | 7 |
| DH-9 | 1 | groom | 1.01M | 10k | – | 7 |
| DH-10 | 1 | groom | 1.51M | 22k | – | 10 |
| DH-11 | 1 | groom | 1.45M | 14k | – | 8 |
| DH-12 | 1 | groom | 1.01M | 12k | – | 7 |
| DH-13 | 1 | groom | 1.05M | 12k | – | 8 |
| DH-14 | 1 | groom | 1.31M | 13k | – | 7 |
| DH-15 | 1 | groom | 0.93M | 10k | – | 5 |
| DH-16 | 1 | groom | 1.43M | 21k | – | 9 |
| DH-17 | 1 | groom | 1.59M | 19k | – | 11 |
| DH-18 | 1 | groom | 1.15M | 12k | – | 7 |
| DH-19 | 4 | groom, task | 14.35M | 88k | – | 59 |
| DH-20 | 5 | groom, task | 11.99M | 80k | $3.04 | 119 |
| DH-21 | 1 | groom | 1.77M | 17k | – | 11 |
| DH-22 | 1 | groom | 1.37M | 17k | – | 10 |
| DH-23 | 1 | groom | 2.02M | 16k | – | 10 |
| DH-24 | 2 | groom | 2.20M | 20k | – | 14 |
| DH-25 | 2 | groom | 2.57M | 31k | – | 15 |
| DH-26 | 3 | groom, task, adjudicate | 21.03M | 181k | $12.19 | 145 |
| DH-27 | 1 | groom | 1.85M | 22k | – | 10 |
| DH-28 | 2 | groom | 2.55M | 22k | – | 14 |
| DH-33 | 1 | groom | 6.66M | 77k | $5.30 | 18 |
| (no task: self-tests, early runs) | 20 | selftest, task | 16.10M | 98k | – | 78 |
| **Total** | 61 | | 111.76M | 965k | $20.53 | 690 |

## Per run

| Run | Started (UTC) | Workflow | Task | Status | Minutes | Input | Output | USD |
|---|---|---|---|---|---|---|---|---|
| 16424211 | 2026-11-02 22:59 | harness-selftest | (no task: self-tests, early runs) | failed | 0 | – | – | – |
| 45cb4191 | 2026-11-02 22:59 | harness-selftest | (no task: self-tests, early runs) | failed | 0 | – | – | – |
| f0fa5c26 | 2026-11-02 23:00 | harness-selftest | (no task: self-tests, early runs) | completed | 1 | – | – | – |
| 5e1d3230 | 2026-11-02 23:00 | harness-selftest | (no task: self-tests, early runs) | completed | 0 | – | – | – |
| 6c96864b | 2026-11-02 23:01 | harness-selftest | (no task: self-tests, early runs) | failed | 0 | – | – | – |
| e30f748f | 2026-11-02 23:02 | harness-task | (no task: self-tests, early runs) | failed | 5 | 1.11M | 7k | – |
| d090f386 | 2026-11-02 23:11 | harness-selftest | (no task: self-tests, early runs) | completed | 0 | – | – | – |
| 3f54f3bf | 2026-11-02 23:11 | harness-selftest | (no task: self-tests, early runs) | completed | 0 | – | – | – |
| e4ad082a | 2026-11-02 23:12 | harness-selftest | (no task: self-tests, early runs) | failed | 0 | – | – | – |
| 501a562e | 2026-11-02 23:12 | harness-selftest | (no task: self-tests, early runs) | failed | 0 | – | – | – |
| b00ec8b6 | 2026-11-02 23:13 | harness-task | (no task: self-tests, early runs) | failed | 2 | 0.53M | 5k | – |
| 7c1dedf6 | 2026-11-02 23:17 | harness-task | (no task: self-tests, early runs) | failed | 3 | 0.71M | 6k | – |
| 05456783 | 2026-11-02 23:21 | harness-task | (no task: self-tests, early runs) | failed | 11 | 2.28M | 13k | – |
| d123a3f6 | 2026-11-02 23:36 | harness-task | (no task: self-tests, early runs) | completed | 9 | 1.12M | 8k | – |
| b730ddb3 | 2026-11-03 00:07 | harness-task | (no task: self-tests, early runs) | failed | 14 | 3.38M | 18k | – |
| d00361fb | 2026-11-03 00:23 | harness-task | (no task: self-tests, early runs) | completed | 17 | 3.46M | 21k | – |
| 8b2d769c | 2026-11-03 01:00 | harness-task | (no task: self-tests, early runs) | failed | 13 | 3.52M | 19k | – |
| 4902382d | 2026-11-03 01:29 | harness-selftest | (no task: self-tests, early runs) | completed | 2 | – | – | – |
| c0d3b914 | 2026-11-03 01:31 | harness-selftest | (no task: self-tests, early runs) | failed | 0 | – | – | – |
| 29153ff8 | 2026-11-03 01:31 | harness-selftest | (no task: self-tests, early runs) | failed | 1 | – | – | – |
| c9859315 | 2026-11-03 10:58 | harness-groom | DH-3 | failed | 22 | 2.25M | 25k | – |
| 3ade9888 | 2026-11-03 11:08 | harness-groom | DH-6 | failed | 16 | 2.19M | 21k | – |
| 6df1fe33 | 2026-11-03 11:55 | harness-groom | DH-6 | completed | 0 | 1.39M | 17k | – |
| 5cbf1762 | 2026-11-03 12:08 | harness-task | DH-6 | completed | 32 | 2.81M | 17k | – |
| d4b489a7 | 2026-11-03 13:28 | harness-groom | DH-7 | completed | 8 | 1.20M | 13k | – |
| 5098ebec | 2026-11-03 14:24 | harness-groom | DH-12 | completed | 7 | 1.01M | 12k | – |
| c4c0ea9f | 2026-11-03 14:24 | harness-groom | DH-13 | completed | 8 | 1.05M | 12k | – |
| d6f1a08e | 2026-11-03 14:25 | harness-groom | DH-17 | completed | 11 | 1.59M | 19k | – |
| aa8f0112 | 2026-11-03 14:25 | harness-groom | DH-19 | completed | 12 | 1.87M | 24k | – |
| ba9969ee | 2026-11-03 14:25 | harness-groom | DH-18 | completed | 7 | 1.15M | 12k | – |
| baa80b7e | 2026-11-03 14:25 | harness-groom | DH-19 | failed | 10 | 1.71M | 18k | – |
| 11961485 | 2026-11-03 14:41 | harness-groom | DH-19 | completed | 5 | 1.01M | 9k | – |
| 8681fc1e | 2026-11-03 14:41 | harness-groom | DH-20 | completed | 6 | 1.25M | 14k | – |
| e601d7e0 | 2026-11-03 14:42 | harness-groom | DH-8 | completed | 7 | 1.60M | 15k | – |
| 0d94488e | 2026-11-03 14:42 | harness-groom | DH-16 | failed | 9 | 1.43M | 21k | – |
| 911737bb | 2026-11-03 14:42 | harness-groom | DH-14 | completed | 7 | 1.31M | 13k | – |
| 084f6463 | 2026-11-03 14:48 | harness-task | DH-19 | failed | 32 | 9.76M | 37k | – |
| 6882f271 | 2026-11-03 14:52 | harness-groom | DH-10 | failed | 10 | 1.51M | 22k | – |
| 7e80dd94 | 2026-11-03 14:53 | harness-groom | DH-11 | failed | 8 | 1.45M | 14k | – |
| d613ba87 | 2026-11-03 14:53 | harness-groom | DH-4 | failed | 13 | 1.82M | 29k | – |
| 98cd78ec | 2026-11-03 14:53 | harness-groom | DH-5 | completed | 10 | 1.60M | 15k | – |
| 294b4e8c | 2026-11-03 15:07 | harness-groom | DH-24 | completed | 8 | 1.09M | 11k | – |
| aee03003 | 2026-11-03 15:07 | harness-groom | DH-9 | completed | 7 | 1.01M | 10k | – |
| ebecb776 | 2026-11-03 15:07 | harness-groom | DH-15 | completed | 5 | 0.93M | 10k | – |
| 5253a0d6 | 2026-11-03 15:08 | harness-groom | DH-21 | completed | 11 | 1.77M | 17k | – |
| 68b30c06 | 2026-11-03 15:08 | harness-groom | DH-22 | failed | 10 | 1.37M | 17k | – |
| 782073cb | 2026-11-03 15:08 | harness-groom | DH-23 | completed | 10 | 2.02M | 16k | – |
| da56a3c3 | 2026-11-03 15:21 | harness-groom | DH-25 | failed | 9 | 1.52M | 19k | – |
| 280d1608 | 2026-11-03 15:22 | harness-groom | DH-26 | completed | 5 | 1.02M | 11k | – |
| 1b08e824 | 2026-11-03 15:22 | harness-groom | DH-27 | completed | 10 | 1.85M | 22k | – |
| 2ce74378 | 2026-11-03 15:22 | harness-groom | DH-28 | completed | 6 | 1.04M | 9k | – |
| b6ef6571 | 2026-11-03 15:35 | harness-groom | DH-20 | completed | 3 | 0.60M | 5k | – |
| e918b220 | 2026-11-03 15:35 | harness-groom | DH-24 | completed | 6 | 1.11M | 9k | – |
| 2bd71960 | 2026-11-03 15:35 | harness-groom | DH-28 | failed | 8 | 1.51M | 13k | – |
| f626560d | 2026-11-03 15:36 | harness-groom | DH-25 | completed | 6 | 1.05M | 12k | – |
| 7611755f | 2026-11-03 15:40 | harness-task | DH-20 | failed | 27 | 6.96M | 22k | – |
| ef13e79f | 2026-11-03 16:11 | harness-task | DH-20 | cancelled | 13 | – | – | – |
| 6ae7aef1 | 2026-11-03 16:28 | harness-groom | DH-33 | completed | 18 | 6.66M | 77k | $5.30 |
| f39cda8e | 2026-11-03 16:28 | harness-task | DH-20 | completed | 70 | 3.19M | 39k | $3.04 |
| 66b0d1db | 2026-11-03 17:42 | harness-task | DH-26 | completed | 139 | 19.83M | 168k | $11.85 |
| 6dfa33d0 | 2026-11-03 20:04 | harness-adjudicate | DH-26 | completed | 1 | 0.18M | 2k | $0.34 |
