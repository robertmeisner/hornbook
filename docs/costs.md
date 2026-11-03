# Workflow run costs

Time and tokens each task has used in Archon workflow runs, for comparing tasks, runs and releases.

- **Time** is the wall-clock time of the runs, from start to end.
- **Input, all** is every input token the provider counted. **Cached** is the part read from the provider's prompt cache, which is cheap and fast. **Non-cached** is the rest (new input and cache writes), the part that drives most of the cost; runs whose provider reports no cache reads show –.
- **USD** exists only for runs on the Claude provider, which reports cost; the earlier Codex runs report tokens only.
- Totals are what Archon recorded per run; completeness is not guaranteed. Collected 2026-11-03 from `archon workflow runs` and `archon workflow get`; until DH-23 records this automatically, the coordinator regenerates this file after each batch of runs.

## Per task

| Task | Runs | Workflows | Time | Input, all | Cached | Non-cached | Output | USD |
|---|---|---|---|---|---|---|---|---|
| DH-3 | 1 | groom | 22m | 2.25M | 1.94M | 0.32M | 25k | – |
| DH-4 | 1 | groom | 13m | 1.82M | 1.64M | 0.19M | 29k | – |
| DH-5 | 1 | groom | 10m | 1.60M | 1.40M | 0.20M | 15k | – |
| DH-6 | 3 | groom, task | 48m | 6.39M | 5.75M | 0.64M | 55k | – |
| DH-7 | 1 | groom | 8m | 1.20M | 1.01M | 0.19M | 13k | – |
| DH-8 | 1 | groom | 7m | 1.60M | 1.43M | 0.17M | 15k | – |
| DH-9 | 1 | groom | 7m | 1.01M | 0.91M | 0.10M | 10k | – |
| DH-10 | 1 | groom | 10m | 1.51M | 1.34M | 0.17M | 22k | – |
| DH-11 | 1 | groom | 8m | 1.45M | 1.27M | 0.18M | 14k | – |
| DH-12 | 1 | groom | 7m | 1.01M | 0.85M | 0.16M | 12k | – |
| DH-13 | 1 | groom | 8m | 1.05M | 0.92M | 0.13M | 12k | – |
| DH-14 | 1 | groom | 7m | 1.31M | 1.15M | 0.16M | 13k | – |
| DH-15 | 1 | groom | 5m | 0.93M | 0.80M | 0.12M | 10k | – |
| DH-16 | 1 | groom | 9m | 1.43M | 1.28M | 0.16M | 21k | – |
| DH-17 | 1 | groom | 11m | 1.59M | 1.34M | 0.25M | 19k | – |
| DH-18 | 1 | groom | 7m | 1.15M | 1.02M | 0.13M | 12k | – |
| DH-19 | 4 | groom, task | 59m | 14.35M | 13.43M | 0.92M | 88k | – |
| DH-20 | 5 | groom, task | 1h 59m | 11.99M | 11.39M | 0.61M | 80k | $3.04 |
| DH-21 | 1 | groom | 11m | 1.77M | 1.61M | 0.17M | 17k | – |
| DH-22 | 1 | groom | 10m | 1.37M | 1.20M | 0.17M | 17k | – |
| DH-23 | 1 | groom | 10m | 2.02M | 1.81M | 0.20M | 16k | – |
| DH-24 | 2 | groom | 14m | 2.20M | 1.91M | 0.28M | 20k | – |
| DH-25 | 2 | groom | 15m | 2.57M | 2.21M | 0.36M | 31k | – |
| DH-26 | 3 | groom, task, adjudicate | 2h 25m | 21.03M | 20.24M | 0.79M | 181k | $12.19 |
| DH-27 | 1 | groom | 10m | 1.85M | 1.59M | 0.25M | 22k | – |
| DH-28 | 2 | groom | 14m | 2.55M | 2.21M | 0.33M | 22k | – |
| DH-33 | 3 | groom, adjudicate | 31m | 11.63M | 11.01M | 0.62M | 157k | $10.07 |
| DH-35 | 2 | groom, adjudicate | 19m | 6.50M | 6.08M | 0.42M | 99k | $6.48 |
| DH-37 | 2 | groom, adjudicate | 12m | 5.00M | 4.69M | 0.31M | 70k | $4.69 |
| DH-40 | 2 | groom, adjudicate | 24m | 8.25M | 7.74M | 0.50M | 157k | $8.61 |
| (no task: self-tests, early runs) | 20 | selftest, task | 1h 18m | 16.10M | 14.92M | 1.18M | 98k | – |
| **Total** | 69 | selftest, task, groom, adjudicate | 12h 38m | 136.48M | 126.10M | 10.38M | 1371k | $45.08 |

## Per run

| Run | Started (UTC) | Workflow | Task | Status | Time | Input, all | Cached | Non-cached | Output | USD |
|---|---|---|---|---|---|---|---|---|---|---|
| 16424211 | 2026-11-02 22:59 | harness-selftest | (no task: self-tests, early runs) | failed | 0m | – | – | – | – | – |
| 45cb4191 | 2026-11-02 22:59 | harness-selftest | (no task: self-tests, early runs) | failed | 0m | – | – | – | – | – |
| f0fa5c26 | 2026-11-02 23:00 | harness-selftest | (no task: self-tests, early runs) | completed | 1m | – | – | – | – | – |
| 5e1d3230 | 2026-11-02 23:00 | harness-selftest | (no task: self-tests, early runs) | completed | 0m | – | – | – | – | – |
| 6c96864b | 2026-11-02 23:01 | harness-selftest | (no task: self-tests, early runs) | failed | 0m | – | – | – | – | – |
| e30f748f | 2026-11-02 23:02 | harness-task | (no task: self-tests, early runs) | failed | 5m | 1.11M | 0.96M | 0.15M | 7k | – |
| d090f386 | 2026-11-02 23:11 | harness-selftest | (no task: self-tests, early runs) | completed | 0m | – | – | – | – | – |
| 3f54f3bf | 2026-11-02 23:11 | harness-selftest | (no task: self-tests, early runs) | completed | 0m | – | – | – | – | – |
| e4ad082a | 2026-11-02 23:12 | harness-selftest | (no task: self-tests, early runs) | failed | 0m | – | – | – | – | – |
| 501a562e | 2026-11-02 23:12 | harness-selftest | (no task: self-tests, early runs) | failed | 0m | – | – | – | – | – |
| b00ec8b6 | 2026-11-02 23:13 | harness-task | (no task: self-tests, early runs) | failed | 2m | 0.53M | 0.46M | 0.07M | 5k | – |
| 7c1dedf6 | 2026-11-02 23:17 | harness-task | (no task: self-tests, early runs) | failed | 3m | 0.71M | 0.60M | 0.10M | 6k | – |
| 05456783 | 2026-11-02 23:21 | harness-task | (no task: self-tests, early runs) | failed | 11m | 2.28M | 2.07M | 0.20M | 13k | – |
| d123a3f6 | 2026-11-02 23:36 | harness-task | (no task: self-tests, early runs) | completed | 9m | 1.12M | 1.03M | 0.09M | 8k | – |
| b730ddb3 | 2026-11-03 00:07 | harness-task | (no task: self-tests, early runs) | failed | 14m | 3.38M | 3.20M | 0.18M | 18k | – |
| d00361fb | 2026-11-03 00:23 | harness-task | (no task: self-tests, early runs) | completed | 17m | 3.46M | 3.27M | 0.19M | 21k | – |
| 8b2d769c | 2026-11-03 01:00 | harness-task | (no task: self-tests, early runs) | failed | 13m | 3.52M | 3.32M | 0.20M | 19k | – |
| 4902382d | 2026-11-03 01:29 | harness-selftest | (no task: self-tests, early runs) | completed | 2m | – | – | – | – | – |
| c0d3b914 | 2026-11-03 01:31 | harness-selftest | (no task: self-tests, early runs) | failed | 0m | – | – | – | – | – |
| 29153ff8 | 2026-11-03 01:31 | harness-selftest | (no task: self-tests, early runs) | failed | 1m | – | – | – | – | – |
| c9859315 | 2026-11-03 10:58 | harness-groom | DH-3 | failed | 22m | 2.25M | 1.94M | 0.32M | 25k | – |
| 3ade9888 | 2026-11-03 11:08 | harness-groom | DH-6 | failed | 16m | 2.19M | 1.90M | 0.29M | 21k | – |
| 6df1fe33 | 2026-11-03 11:55 | harness-groom | DH-6 | completed | 0m | 1.39M | 1.20M | 0.19M | 17k | – |
| 5cbf1762 | 2026-11-03 12:08 | harness-task | DH-6 | completed | 32m | 2.81M | 2.65M | 0.17M | 17k | – |
| d4b489a7 | 2026-11-03 13:28 | harness-groom | DH-7 | completed | 8m | 1.20M | 1.01M | 0.19M | 13k | – |
| 5098ebec | 2026-11-03 14:24 | harness-groom | DH-12 | completed | 7m | 1.01M | 0.85M | 0.16M | 12k | – |
| c4c0ea9f | 2026-11-03 14:24 | harness-groom | DH-13 | completed | 8m | 1.05M | 0.92M | 0.13M | 12k | – |
| d6f1a08e | 2026-11-03 14:25 | harness-groom | DH-17 | completed | 11m | 1.59M | 1.34M | 0.25M | 19k | – |
| aa8f0112 | 2026-11-03 14:25 | harness-groom | DH-19 | completed | 12m | 1.87M | 1.65M | 0.22M | 24k | – |
| ba9969ee | 2026-11-03 14:25 | harness-groom | DH-18 | completed | 7m | 1.15M | 1.02M | 0.13M | 12k | – |
| baa80b7e | 2026-11-03 14:25 | harness-groom | DH-19 | failed | 10m | 1.71M | 1.50M | 0.21M | 18k | – |
| 11961485 | 2026-11-03 14:41 | harness-groom | DH-19 | completed | 5m | 1.01M | 0.81M | 0.20M | 9k | – |
| 8681fc1e | 2026-11-03 14:41 | harness-groom | DH-20 | completed | 6m | 1.25M | 1.09M | 0.16M | 14k | – |
| e601d7e0 | 2026-11-03 14:42 | harness-groom | DH-8 | completed | 7m | 1.60M | 1.43M | 0.17M | 15k | – |
| 0d94488e | 2026-11-03 14:42 | harness-groom | DH-16 | failed | 9m | 1.43M | 1.28M | 0.16M | 21k | – |
| 911737bb | 2026-11-03 14:42 | harness-groom | DH-14 | completed | 7m | 1.31M | 1.15M | 0.16M | 13k | – |
| 084f6463 | 2026-11-03 14:48 | harness-task | DH-19 | failed | 32m | 9.76M | 9.47M | 0.29M | 37k | – |
| 6882f271 | 2026-11-03 14:52 | harness-groom | DH-10 | failed | 10m | 1.51M | 1.34M | 0.17M | 22k | – |
| 7e80dd94 | 2026-11-03 14:53 | harness-groom | DH-11 | failed | 8m | 1.45M | 1.27M | 0.18M | 14k | – |
| d613ba87 | 2026-11-03 14:53 | harness-groom | DH-4 | failed | 13m | 1.82M | 1.64M | 0.19M | 29k | – |
| 98cd78ec | 2026-11-03 14:53 | harness-groom | DH-5 | completed | 10m | 1.60M | 1.40M | 0.20M | 15k | – |
| 294b4e8c | 2026-11-03 15:07 | harness-groom | DH-24 | completed | 8m | 1.09M | 0.94M | 0.15M | 11k | – |
| aee03003 | 2026-11-03 15:07 | harness-groom | DH-9 | completed | 7m | 1.01M | 0.91M | 0.10M | 10k | – |
| ebecb776 | 2026-11-03 15:07 | harness-groom | DH-15 | completed | 5m | 0.93M | 0.80M | 0.12M | 10k | – |
| 5253a0d6 | 2026-11-03 15:08 | harness-groom | DH-21 | completed | 11m | 1.77M | 1.61M | 0.17M | 17k | – |
| 68b30c06 | 2026-11-03 15:08 | harness-groom | DH-22 | failed | 10m | 1.37M | 1.20M | 0.17M | 17k | – |
| 782073cb | 2026-11-03 15:08 | harness-groom | DH-23 | completed | 10m | 2.02M | 1.81M | 0.20M | 16k | – |
| da56a3c3 | 2026-11-03 15:21 | harness-groom | DH-25 | failed | 9m | 1.52M | 1.32M | 0.20M | 19k | – |
| 280d1608 | 2026-11-03 15:22 | harness-groom | DH-26 | completed | 5m | 1.02M | 0.87M | 0.15M | 11k | – |
| 1b08e824 | 2026-11-03 15:22 | harness-groom | DH-27 | completed | 10m | 1.85M | 1.59M | 0.25M | 22k | – |
| 2ce74378 | 2026-11-03 15:22 | harness-groom | DH-28 | completed | 6m | 1.04M | 0.92M | 0.12M | 9k | – |
| b6ef6571 | 2026-11-03 15:35 | harness-groom | DH-20 | completed | 3m | 0.60M | 0.53M | 0.07M | 5k | – |
| e918b220 | 2026-11-03 15:35 | harness-groom | DH-24 | completed | 6m | 1.11M | 0.97M | 0.13M | 9k | – |
| 2bd71960 | 2026-11-03 15:35 | harness-groom | DH-28 | failed | 8m | 1.51M | 1.29M | 0.21M | 13k | – |
| f626560d | 2026-11-03 15:36 | harness-groom | DH-25 | completed | 6m | 1.05M | 0.89M | 0.17M | 12k | – |
| 7611755f | 2026-11-03 15:40 | harness-task | DH-20 | failed | 27m | 6.96M | 6.80M | 0.16M | 22k | – |
| ef13e79f | 2026-11-03 16:11 | harness-task | DH-20 | cancelled | 13m | – | – | – | – | – |
| 6ae7aef1 | 2026-11-03 16:28 | harness-groom | DH-33 | completed | 18m | 6.66M | 6.33M | 0.33M | 77k | $5.30 |
| f39cda8e | 2026-11-03 16:28 | harness-task | DH-20 | completed | 1h 10m | 3.19M | 2.97M | 0.22M | 39k | $3.04 |
| 66b0d1db | 2026-11-03 17:42 | harness-task | DH-26 | completed | 2h 19m | 19.83M | 19.23M | 0.60M | 168k | $11.85 |
| 6dfa33d0 | 2026-11-03 20:04 | harness-adjudicate | DH-26 | completed | 1m | 0.18M | 0.14M | 0.04M | 2k | $0.34 |
| bd20c960 | 2026-11-03 20:06 | harness-groom | DH-35 | completed | 18m | 6.34M | 5.94M | 0.40M | 97k | $6.23 |
| fbdb2618 | 2026-11-03 20:07 | harness-groom | DH-40 | completed | 23m | 8.04M | 7.56M | 0.48M | 153k | $8.31 |
| b5862987 | 2026-11-03 20:25 | harness-adjudicate | DH-35 | completed | 1m | 0.16M | 0.14M | 0.02M | 3k | $0.25 |
| 6c39d1d1 | 2026-11-03 20:30 | harness-adjudicate | DH-40 | completed | 1m | 0.20M | 0.18M | 0.02M | 4k | $0.30 |
| f1fbac5c | 2026-11-03 20:32 | harness-groom | DH-37 | completed | 11m | 4.81M | 4.52M | 0.29M | 66k | $4.46 |
| bb3c048f | 2026-11-03 20:32 | harness-groom | DH-33 | completed | 12m | 4.83M | 4.56M | 0.28M | 78k | $4.60 |
| 52800f20 | 2026-11-03 20:43 | harness-adjudicate | DH-37 | completed | 1m | 0.19M | 0.17M | 0.02M | 3k | $0.23 |
| 9169a4f5 | 2026-11-03 20:45 | harness-adjudicate | DH-33 | completed | 1m | 0.14M | 0.13M | 0.01M | 2k | $0.17 |
