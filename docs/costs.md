# Workflow run costs

Time and tokens each task has used in Archon workflow runs, for comparing tasks, runs and releases.

- **Time** is the wall-clock time of the runs, from start to end.
- **Input, all** is every input token the provider counted. **Cached** is the part read from the provider's prompt cache, which is cheap and fast. **Non-cached** is the rest (new input and cache writes), the part that drives most of the cost; runs whose provider reports no cache reads show –.
- **USD** exists only for runs on the Claude provider, which reports cost; the earlier Codex runs report tokens only.
- **Size per task** lists each finished task with its size class, its run text, criteria, plan steps and paths (the estimate, made from the task's approved text), and what its last verified range delivered: files, and changed lines split into code, tests and docs, with its groom and review rounds. Its Runs, Time, Non-cached and USD are the task's figures in Per task. **Size per class** gives the means of each class (S, M, L, XL) over the tasks that have each value, with a dash where none does; `Lines` is code plus tests plus docs. People revise the class bounds, and later the budgets, from these tables; nothing sets them automatically.
- Totals are what Archon recorded per run; completeness is not guaranteed. `hb run` and `hb run --check` regenerate the tables between the `hb:costs` markers from `archon workflow runs` after each run that prints a summary; the coordinator commits the file. Everything outside the markers is kept by hand.

<!-- hb:costs:begin -->

## Per task

| Task | Runs | Workflows | Time | Input, all | Cached | Non-cached | Output | USD |
|---|---|---|---|---|---|---|---|---|
| DH-11 | 2 | adjudicate | 4m | 1.85M | 1.77M | 0.07M | 39k | $2.23 |
| DH-28 | 5 | task, adjudicate | 51m | 2.88M | 2.46M | 0.43M | 13k | $16.47 |
| DH-30 | 9 | groom, adjudicate, task | 1h 42m | 11.36M | 9.97M | 1.38M | 64k | – |
| DH-31 | 7 | groom, adjudicate, task | 1h 09m | 13.80M | 13.04M | 0.76M | 47k | $15.94 |
| DH-34 | 2 | adjudicate | 6m | 1.95M | 1.87M | 0.08M | 47k | $2.52 |
| DH-51 | 5 | task, adjudicate | 1h 51m | 20.55M | 19.50M | 1.05M | 43k | – |
| DH-55 | 3 | task, adjudicate | 39m | 15.43M | 14.48M | 0.96M | 36k | – |
| DH-59 | 3 | adjudicate, groom | 8m | 2.13M | 1.87M | 0.26M | 30k | $1.20 |
| DH-67 | 4 | task, adjudicate | 37m | 9.37M | 8.56M | 0.81M | 26k | – |
| DH-109 | 1 | task | 21m | 13.58M | 13.16M | 0.41M | 178k | $13.10 |
| DH-110 | 8 | task, adjudicate | 1h 54m | 17.14M | 15.84M | 1.29M | 43k | $25.08 |
| DH-111 | 6 | task, adjudicate | 1h 44m | 18.06M | 16.67M | 1.39M | 37k | $22.78 |
| DH-113 | 2 | groom, adjudicate | 1h 08m | 0.23M | 0.19M | 0.05M | 3k | $23.01 |
| DH-142 | 2 | groom, adjudicate | 25m | 0.14M | 0.11M | 0.03M | 3k | $20.35 |
| DH-161 | 2 | groom, adjudicate | 21m | 0.26M | 0.23M | 0.03M | 4k | $18.93 |
| DH-162 | 5 | adjudicate, task | 55m | 6.63M | 5.88M | 0.75M | 26k | – |
| DH-164 | 2 | groom, adjudicate | 19m | 0.19M | 0.16M | 0.03M | 4k | $14.70 |
| DH-165 | 4 | groom, adjudicate | 29m | 1.50M | 1.29M | 0.21M | 12k | $19.30 |
| DH-166 | 1 | task | 16m | 1.73M | 1.56M | 0.17M | 7k | – |
| DH-174 | 4 | adjudicate, groom | 10m | 3.70M | 3.36M | 0.34M | 61k | $2.70 |
| DH-191 | 5 | adjudicate, task | 36m | 8.55M | 7.96M | 0.59M | 59k | $1.63 |
| DH-192 | 2 | adjudicate | 6m | 3.85M | 3.77M | 0.08M | 45k | $3.39 |
| DH-194 | 6 | groom, adjudicate, task | 42m | 19.51M | 18.43M | 1.08M | 62k | – |
| DH-195 | 2 | groom, adjudicate | 20m | 0.14M | 0.11M | 0.03M | 2k | $17.36 |
| DH-196 | 2 | task | 9m | 3.55M | 3.35M | 0.20M | 74k | $4.51 |
| DH-201 | 4 | groom, adjudicate | 34m | 1.70M | 1.46M | 0.24M | 14k | $19.63 |
| DH-205 | 2 | groom, adjudicate | 6m | 1.43M | 1.23M | 0.20M | 10k | – |
| DH-206 | 2 | groom, adjudicate | 3m | 0.90M | 0.70M | 0.21M | 8k | – |
| DH-207 | 2 | groom, adjudicate | 5m | 1.45M | 1.26M | 0.19M | 11k | – |
| DH-208 | 2 | groom, adjudicate | 4m | 1.03M | 0.85M | 0.18M | 8k | – |
| (no task) | 2 | selftest | 2m | – | – | – | – | – |
| **Total** | 108 | selftest, task, adjudicate, groom | 17h 55m | 184.58M | 171.09M | 13.49M | 1015k | $244.83 |

## Size per task

| Task | Class | Run text | Criteria | Plan steps | Paths | Files | Code | Tests | Docs | Groom rounds | Review rounds | Runs | Time | Non-cached | USD |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| DH-1 | S | 413 | 0 | 0 | 0 | – | – | – | – | 0 | – | – | – | – | – |
| DH-6 | M | 4,839 | 9 | 4 | 2 | 2 | 36 | 111 | 0 | 1 | – | – | – | – | – |
| DH-7 | XL | 17,667 | 19 | 8 | 5 | 16 | 226 | 401 | 370 | 8 | 1 | – | – | – | – |
| DH-8 | L | 16,707 | 11 | 6 | 6 | 22 | 207 | 624 | 60 | 4 | – | – | – | – | – |
| DH-9 | XL | 22,910 | 16 | 8 | 1 | 8 | 0 | 0 | 624 | 8 | – | – | – | – | – |
| DH-14 | L | 15,779 | 15 | 12 | 15 | 17 | 492 | 646 | 35 | 5 | 1 | – | – | – | – |
| DH-19 | L | 15,193 | 9 | 5 | 5 | 5 | 0 | 98 | 30 | 12 | – | – | – | – | – |
| DH-20 | M | 3,869 | 7 | 4 | 8 | 5 | 15 | 107 | 5 | 3 | – | – | – | – | – |
| DH-22 | XL | 11,952 | 11 | 32 | 12 | 14 | 238 | 422 | 50 | 5 | – | – | – | – | – |
| DH-23 | L | 16,362 | 12 | 5 | 9 | 9 | 198 | 332 | 26 | 5 | – | – | – | – | – |
| DH-26 | L | 6,458 | 10 | 6 | 10 | 12 | 383 | 349 | 34 | 2 | – | – | – | – | – |
| DH-28 | L | 14,189 | 13 | 16 | 12 | 1 | 0 | 10 | 0 | 10 | 5 | 5 | 51m | 0.43M | $16.47 |
| DH-29 | L | 18,454 | 15 | 9 | 9 | 11 | 267 | 666 | 70 | 3 | 11 | – | – | – | – |
| DH-31 | L | 8,945 | 9 | 8 | 9 | 11 | 132 | 167 | 17 | 2 | 6 | 7 | 1h 09m | 0.76M | $15.94 |
| DH-32 | XL | 19,948 | 15 | 12 | 18 | 19 | 842 | 1,741 | 37 | 2 | 11 | – | – | – | – |
| DH-33 | XL | 20,126 | 11 | 26 | 7 | 7 | 79 | 251 | 21 | 5 | – | – | – | – | – |
| DH-35 | XL | 20,302 | 21 | 6 | 10 | 25 | 145 | 1,062 | 4 | 2 | – | – | – | – | – |
| DH-37 | L | 14,191 | 12 | 14 | 6 | 5 | 71 | 165 | 4 | 2 | – | – | – | – | – |
| DH-39 | L | 18,774 | 15 | 13 | 8 | 8 | 223 | 220 | 40 | 3 | – | – | – | – | – |
| DH-40 | XL | 22,710 | 15 | 15 | 12 | 13 | 282 | 796 | 12 | 2 | – | – | – | – | – |
| DH-41 | XL | 19,509 | 18 | 27 | 11 | 20 | 539 | 1,073 | 236 | 2 | – | – | – | – | – |
| DH-43 | XL | 20,082 | 11 | 7 | 5 | 38 | 922 | 783 | 1,093 | 4 | 3 | – | – | – | – |
| DH-44 | L | 15,939 | 14 | 11 | 10 | 41 | 909 | 1,428 | 268 | 2 | – | – | – | – | – |
| DH-46 | XL | 16,267 | 20 | 8 | 7 | 7 | 16 | 103 | 45 | 2 | – | – | – | – | – |
| DH-47 | L | 16,209 | 10 | 8 | 15 | 15 | 252 | 489 | 16 | 2 | 1 | – | – | – | – |
| DH-57 | L | 13,923 | 10 | 5 | 4 | 18 | 394 | 0 | 27 | 2 | – | – | – | – | – |
| DH-58 | XL | 21,559 | 10 | 9 | 4 | 4 | 0 | 132 | 531 | 2 | – | – | – | – | – |
| DH-66 | L | 13,610 | 15 | 8 | 12 | 12 | 164 | 299 | 22 | 3 | – | – | – | – | – |
| DH-68 | XL | 23,722 | 8 | 7 | 2 | 57 | 786 | 2,517 | 72 | 13 | – | – | – | – | – |
| DH-69 | XL | 21,215 | 11 | 8 | 7 | 7 | 66 | 191 | 23 | 5 | – | – | – | – | – |
| DH-70 | L | 17,553 | 11 | 14 | 13 | 13 | 10 | 45 | 75 | 6 | – | – | – | – | – |
| DH-71 | XL | 16,433 | 13 | 23 | 7 | 7 | 67 | 104 | 7 | 2 | – | – | – | – | – |
| DH-77 | XL | 20,320 | 10 | 11 | 7 | 14 | 361 | 326 | 34 | 4 | – | – | – | – | – |
| DH-78 | L | 17,852 | 15 | 9 | 5 | 16 | 254 | 326 | 17 | 4 | – | – | – | – | – |
| DH-79 | XL | 16,578 | 12 | 25 | 4 | 4 | 173 | 257 | 23 | 2 | – | – | – | – | – |
| DH-88 | M | 10,946 | 8 | 7 | 2 | 2 | 0 | 0 | 70 | 1 | – | – | – | – | – |
| DH-89 | M | 9,309 | 7 | 5 | 4 | 4 | 13 | 31 | 6 | 1 | – | – | – | – | – |
| DH-90 | XL | 15,764 | 13 | 24 | 6 | 6 | 56 | 221 | 4 | 2 | – | – | – | – | – |
| DH-91 | L | 18,096 | 12 | 16 | 14 | 14 | 59 | 153 | 28 | 2 | – | – | – | – | – |
| DH-92 | M | 8,415 | 7 | 6 | 6 | 6 | 5 | 75 | 8 | 2 | – | – | – | – | – |
| DH-93 | M | 8,189 | 7 | 6 | 4 | 4 | 0 | 5 | 5 | 2 | – | – | – | – | – |
| DH-94 | XL | 15,088 | 12 | 21 | 14 | 14 | 76 | 175 | 14 | 1 | – | – | – | – | – |
| DH-95 | L | 14,095 | 12 | 9 | 8 | 8 | 30 | 252 | 11 | 7 | – | – | – | – | – |
| DH-96 | L | 13,058 | 11 | 9 | 5 | 6 | 129 | 365 | 4 | 2 | – | – | – | – | – |
| DH-98 | XL | 14,662 | 16 | 12 | 16 | 17 | 371 | 676 | 65 | 4 | – | – | – | – | – |
| DH-99 | M | 4,854 | 7 | 5 | 6 | 11 | 71 | 0 | 4 | 4 | – | – | – | – | – |
| DH-100 | L | 9,157 | 11 | 4 | 6 | 11 | 146 | 455 | 22 | 2 | – | – | – | – | – |
| DH-102 | L | 13,131 | 8 | 9 | 8 | 33 | 303 | 609 | 161 | 2 | – | – | – | – | – |
| DH-103 | L | 13,379 | 12 | 7 | 11 | 11 | 68 | 265 | 32 | 4 | – | – | – | – | – |
| DH-107 | M | 8,451 | 6 | 6 | 1 | 1 | 0 | 43 | 0 | 2 | 1 | – | – | – | – |
| DH-109 | L | 18,167 | 12 | 10 | 7 | 9 | 191 | 334 | 10 | 3 | 1 | 1 | 21m | 0.41M | $13.10 |
| DH-112 | M | 9,764 | 8 | 5 | 6 | 13 | 258 | 467 | 30 | 2 | – | – | – | – | – |
| DH-121 | XL | 11,207 | 12 | 8 | 16 | 23 | 81 | 709 | 40 | 2 | 3 | – | – | – | – |
| DH-124 | L | 12,337 | 13 | 10 | 2 | 2 | 0 | 63 | 0 | 2 | 2 | – | – | – | – |
| DH-126 | L | 13,374 | 6 | 6 | 5 | 5 | 10 | 75 | 8 | 5 | 1 | – | – | – | – |
| DH-133 | L | 11,309 | 15 | 7 | 12 | 12 | 26 | 214 | 16 | 9 | 2 | – | – | – | – |
| DH-134 | L | 11,723 | 10 | 8 | 9 | 10 | 214 | 409 | 14 | 2 | 2 | – | – | – | – |
| DH-136 | L | 10,130 | 11 | 13 | 7 | 7 | 2 | 32 | 8 | 3 | 3 | – | – | – | – |
| DH-138 | L | 13,407 | 13 | 13 | 14 | 15 | 87 | 345 | 28 | 6 | 3 | – | – | – | – |
| DH-139 | M | 11,031 | 10 | 10 | 7 | 7 | 61 | 176 | 6 | 3 | 3 | – | – | – | – |
| DH-143 | L | 12,240 | 10 | 7 | 13 | 13 | 47 | 245 | 20 | 2 | 1 | – | – | – | – |
| DH-145 | L | 14,821 | 10 | 9 | 10 | 13 | 210 | 384 | 43 | 3 | 2 | – | – | – | – |
| DH-147 | L | 13,656 | 12 | 11 | 12 | 18 | 396 | 570 | 31 | 3 | 8 | – | – | – | – |
| DH-151 | L | 11,239 | 11 | 10 | 9 | 8 | 93 | 357 | 60 | 3 | 3 | – | – | – | – |
| DH-152 | XL | 12,060 | 5 | 15 | 54 | 55 | 55 | 972 | 6 | 6 | 6 | – | – | – | – |
| DH-154 | L | 13,683 | 6 | 10 | 15 | 15 | 370 | 401 | 11 | 6 | 3 | – | – | – | – |
| DH-155 | L | 15,665 | 13 | 10 | 15 | 15 | 56 | 594 | 24 | 3 | 3 | – | – | – | – |
| DH-156 | XL | 16,555 | 23 | 19 | 14 | 17 | 210 | 638 | 286 | 3 | 6 | – | – | – | – |
| DH-158 | L | 11,386 | 12 | 7 | 2 | 2 | 0 | 0 | 152 | 3 | 2 | – | – | – | – |
| DH-159 | XL | 11,840 | 19 | 6 | 6 | 6 | 130 | 400 | 7 | 3 | 2 | – | – | – | – |
| DH-163 | L | 11,024 | 10 | 11 | 9 | 9 | 67 | 313 | 8 | 3 | 4 | – | – | – | – |
| DH-166 | L | 12,074 | 11 | 11 | 15 | 13 | 95 | 339 | 18 | 2 | 9 | 1 | 16m | 0.17M | – |
| DH-168 | M | 11,547 | 10 | 10 | 6 | 7 | 178 | 327 | 8 | 3 | 2 | – | – | – | – |
| DH-169 | L | 13,107 | 7 | 10 | 10 | 11 | 0 | 144 | 11 | 3 | 2 | – | – | – | – |
| DH-170 | M | 8,499 | 9 | 7 | 7 | 7 | 19 | 168 | 6 | 3 | 1 | – | – | – | – |
| DH-191 | L | 10,331 | 15 | 6 | 11 | 15 | 86 | 94 | 43 | 3 | 3 | 5 | 36m | 0.59M | $1.63 |
| DH-196 | M | 5,442 | 8 | 6 | 3 | 3 | 0 | 74 | 0 | 2 | 1 | 2 | 9m | 0.20M | $4.51 |

## Size per class

| Class | Tasks | Run text | Files | Lines | Runs | Time | Non-cached | USD |
|---|---|---|---|---|---|---|---|---|
| S | 1 | 413 | – | – | – | – | – | – |
| M | 13 | 8,089 | 6 | 184 | 2 | 9m | 0.20M | $4.51 |
| L | 40 | 13,768 | 12 | 526 | 4 | 38m | 0.47M | $11.78 |
| XL | 23 | 17,760 | 17 | 1,012 | – | – | – | – |

## Per run

| Run | Started (UTC) | Workflow | Task | Status | Time | Input, all | Cached | Non-cached | Output | USD |
|---|---|---|---|---|---|---|---|---|---|---|
| e0494b46 | 2026-11-07 22:02 | harness-selftest | (no task) | failed | 1m | – | – | – | – | – |
| 09556025 | 2026-11-07 22:27 | harness-task | DH-196 | failed | 0m | – | – | – | – | – |
| 59957ec5 | 2026-11-07 22:27 | harness-adjudicate | DH-34 | failed | 0m | – | – | – | – | – |
| 7426ac84 | 2026-11-07 22:27 | harness-adjudicate | DH-11 | failed | 0m | – | – | – | – | – |
| 907416db | 2026-11-07 22:27 | harness-adjudicate | DH-192 | failed | 0m | – | – | – | – | – |
| bd5bcb15 | 2026-11-07 22:27 | harness-adjudicate | DH-191 | failed | 0m | – | – | – | – | – |
| 1b4259f3 | 2026-11-07 22:28 | harness-adjudicate | DH-192 | completed | 5m | 3.85M | 3.77M | 0.08M | 45k | $3.39 |
| 1bf92031 | 2026-11-07 22:28 | harness-adjudicate | DH-11 | completed | 4m | 1.85M | 1.77M | 0.07M | 39k | $2.23 |
| 478c3002 | 2026-11-07 22:28 | harness-adjudicate | DH-191 | completed | 3m | 1.32M | 1.26M | 0.06M | 29k | $1.63 |
| b9fdffd9 | 2026-11-07 22:28 | harness-adjudicate | DH-34 | completed | 6m | 1.95M | 1.87M | 0.08M | 47k | $2.52 |
| efd60064 | 2026-11-07 22:28 | harness-task | DH-196 | completed | 9m | 3.55M | 3.35M | 0.20M | 74k | $4.51 |
| 169a607b | 2026-11-07 22:32 | harness-groom | DH-201 | failed | 28m | – | – | – | – | $19.63 |
| 54334f1c | 2026-11-07 22:37 | harness-groom | DH-30 | cancelled | 45m | – | – | – | – | – |
| 7b77acd5 | 2026-11-07 22:37 | harness-groom | DH-31 | completed | 21m | – | – | – | – | $15.94 |
| 8519ae34 | 2026-11-07 22:37 | harness-groom | DH-113 | completed | 1h 07m | – | – | – | – | $23.01 |
| 8963d461 | 2026-11-07 22:37 | harness-groom | DH-165 | completed | 23m | – | – | – | – | $19.30 |
| 8c7b7567 | 2026-11-07 22:37 | harness-groom | DH-161 | completed | 19m | – | – | – | – | $18.93 |
| d1ceb0f0 | 2026-11-07 22:37 | harness-groom | DH-195 | completed | 19m | – | – | – | – | $17.36 |
| ef05ec26 | 2026-11-07 22:37 | harness-groom | DH-142 | completed | 24m | – | – | – | – | $20.35 |
| efe76c38 | 2026-11-07 22:37 | harness-groom | DH-164 | completed | 18m | – | – | – | – | $14.70 |
| 599270d3 | 2026-11-07 22:37 | harness-adjudicate | DH-174 | completed | 5m | 2.33M | 2.26M | 0.07M | 49k | $2.70 |
| fba5b8f6 | 2026-11-07 22:37 | harness-adjudicate | DH-59 | completed | 2m | 0.90M | 0.84M | 0.06M | 19k | $1.20 |
| 1663c3ff | 2026-11-07 22:46 | harness-task | DH-51 | failed | 54m | – | – | – | – | – |
| 2ad7819c | 2026-11-07 22:46 | harness-task | DH-28 | completed | 33m | – | – | – | – | $16.47 |
| 43ddbfc5 | 2026-11-07 22:46 | harness-task | DH-110 | completed | 50m | – | – | – | – | $25.08 |
| 84b49d6e | 2026-11-07 22:46 | harness-task | DH-109 | completed | 21m | 13.58M | 13.16M | 0.41M | 178k | $13.10 |
| df65cec8 | 2026-11-07 22:46 | harness-task | DH-111 | completed | 53m | – | – | – | – | $22.78 |
| bf77a15a | 2026-11-07 23:49 | harness-selftest | (no task) | completed | 1m | – | – | – | – | – |
| 26b91f95 | 2026-11-07 23:51 | harness-adjudicate | DH-28 | completed | 1m | 0.11M | 0.08M | 0.03M | 1k | – |
| 2b9ab3c1 | 2026-11-07 23:53 | harness-adjudicate | DH-113 | completed | 1m | 0.23M | 0.19M | 0.05M | 3k | – |
| 37c26dea | 2026-11-07 23:53 | harness-adjudicate | DH-164 | completed | 2m | 0.19M | 0.16M | 0.03M | 4k | – |
| 4277c76a | 2026-11-07 23:53 | harness-adjudicate | DH-165 | completed | 1m | 0.21M | 0.19M | 0.02M | 2k | – |
| 7da7366f | 2026-11-07 23:53 | harness-adjudicate | DH-142 | completed | 1m | 0.14M | 0.11M | 0.03M | 3k | – |
| c80873ab | 2026-11-07 23:53 | harness-adjudicate | DH-31 | completed | 1m | 0.18M | 0.13M | 0.05M | 3k | – |
| 597591a1 | 2026-11-07 23:53 | harness-adjudicate | DH-110 | completed | 1m | 0.10M | 0.06M | 0.03M | 1k | – |
| 8c5cb254 | 2026-11-07 23:53 | harness-adjudicate | DH-161 | completed | 2m | 0.26M | 0.23M | 0.03M | 4k | – |
| 95708403 | 2026-11-07 23:53 | harness-adjudicate | DH-174 | completed | 1m | 0.20M | 0.16M | 0.03M | 3k | – |
| 971e4e4a | 2026-11-07 23:53 | harness-adjudicate | DH-201 | completed | 1m | 0.13M | 0.10M | 0.03M | 2k | – |
| b67fb711 | 2026-11-07 23:53 | harness-adjudicate | DH-195 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| 3206c7e1 | 2026-11-07 23:55 | harness-groom | DH-206 | completed | 2m | 0.82M | 0.63M | 0.19M | 7k | – |
| 89d6e928 | 2026-11-07 23:55 | harness-groom | DH-30 | completed | 3m | 0.95M | 0.75M | 0.20M | 10k | – |
| 107d0d9b | 2026-11-08 00:03 | harness-adjudicate | DH-206 | completed | 1m | 0.08M | 0.07M | 0.01M | 1k | – |
| 3d926198 | 2026-11-08 00:03 | harness-adjudicate | DH-30 | completed | 1m | 0.19M | 0.16M | 0.04M | 2k | – |
| 428afbd6 | 2026-11-08 00:03 | harness-adjudicate | DH-162 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| 0a1db509 | 2026-11-08 00:04 | harness-groom | DH-174 | completed | 3m | 1.04M | 0.83M | 0.21M | 7k | – |
| 9cb8fc13 | 2026-11-08 00:05 | harness-groom | DH-59 | completed | 4m | 1.12M | 0.94M | 0.18M | 10k | – |
| 4d119c86 | 2026-11-08 00:05 | harness-groom | DH-201 | completed | 4m | 1.45M | 1.26M | 0.18M | 10k | – |
| c20562c1 | 2026-11-08 00:05 | harness-groom | DH-165 | completed | 4m | 1.18M | 1.00M | 0.18M | 10k | – |
| 956a9136 | 2026-11-08 00:05 | harness-task | DH-166 | completed | 16m | 1.73M | 1.56M | 0.17M | 7k | – |
| 64004eb0 | 2026-11-08 00:05 | harness-task | DH-31 | failed | 26m | 7.52M | 7.19M | 0.33M | 25k | – |
| 7672acf6 | 2026-11-08 00:05 | harness-task | DH-28 | completed | 13m | 1.79M | 1.54M | 0.25M | 7k | – |
| 89fe4a7d | 2026-11-08 00:05 | harness-task | DH-51 | failed | 32m | 10.38M | 9.89M | 0.49M | 21k | – |
| 8bf9bce4 | 2026-11-08 00:05 | harness-task | DH-111 | failed | 34m | 13.36M | 12.61M | 0.75M | 20k | – |
| d81d1fcf | 2026-11-08 00:05 | harness-task | DH-110 | failed | 29m | 6.42M | 5.97M | 0.45M | 15k | – |
| 630519c0 | 2026-11-08 00:07 | harness-adjudicate | DH-174 | completed | 1m | 0.13M | 0.11M | 0.02M | 2k | – |
| 9a488d6a | 2026-11-08 00:14 | harness-adjudicate | DH-201 | completed | 1m | 0.12M | 0.09M | 0.02M | 2k | – |
| 23e3db81 | 2026-11-08 00:14 | harness-adjudicate | DH-59 | completed | 1m | 0.11M | 0.09M | 0.02M | 2k | – |
| cb5515c8 | 2026-11-08 00:14 | harness-adjudicate | DH-165 | completed | 1m | 0.11M | 0.09M | 0.01M | 1k | – |
| 9aed4f10 | 2026-11-08 00:15 | harness-task | DH-55 | failed | 27m | 10.79M | 10.23M | 0.56M | 20k | – |
| 53ee6bcd | 2026-11-08 00:15 | harness-task | DH-162 | failed | 23m | 1.56M | 1.44M | 0.13M | 6k | – |
| 0e53e3da | 2026-11-08 00:16 | harness-task | DH-30 | failed | 24m | 3.90M | 3.46M | 0.44M | 17k | – |
| 343884c1 | 2026-11-08 00:16 | harness-task | DH-67 | failed | 20m | 5.69M | 5.18M | 0.51M | 14k | – |
| 0a595edd | 2026-11-08 00:16 | harness-task | DH-191 | failed | 25m | 5.97M | 5.61M | 0.36M | 24k | – |
| 1d87e748 | 2026-11-08 00:47 | harness-adjudicate | DH-28 | completed | 1m | 0.14M | 0.11M | 0.03M | 1k | – |
| 5333917e | 2026-11-08 00:47 | harness-adjudicate | DH-191 | completed | 1m | 0.15M | 0.13M | 0.02M | 1k | – |
| 81301f11 | 2026-11-08 00:47 | harness-adjudicate | DH-51 | completed | 1m | 0.18M | 0.14M | 0.03M | 2k | – |
| cdb0330d | 2026-11-08 00:47 | harness-adjudicate | DH-110 | completed | 1m | 0.14M | 0.10M | 0.04M | 2k | – |
| d0c47e60 | 2026-11-08 00:47 | harness-adjudicate | DH-30 | completed | 1m | 0.20M | 0.18M | 0.03M | 2k | – |
| de84a1ea | 2026-11-08 00:47 | harness-adjudicate | DH-31 | completed | 1m | 0.12M | 0.09M | 0.02M | 1k | – |
| 1ec745fa | 2026-11-08 00:47 | harness-adjudicate | DH-67 | completed | 1m | 0.10M | 0.06M | 0.03M | 1k | – |
| 75028469 | 2026-11-08 00:47 | harness-adjudicate | DH-55 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| f761d54e | 2026-11-08 00:47 | harness-adjudicate | DH-111 | completed | 1m | 0.14M | 0.11M | 0.02M | 2k | – |
| f371785d | 2026-11-08 01:02 | harness-task | DH-28 | completed | 4m | 0.84M | 0.73M | 0.11M | 4k | – |
| 9d4567f8 | 2026-11-08 01:02 | harness-task | DH-110 | completed | 18m | 6.02M | 5.65M | 0.37M | 11k | – |
| 4b7f1a2d | 2026-11-08 01:02 | harness-task | DH-111 | failed | 13m | 3.49M | 3.01M | 0.48M | 10k | – |
| 5fe46581 | 2026-11-08 01:03 | harness-task | DH-51 | completed | 23m | 9.86M | 9.36M | 0.50M | 17k | – |
| 4a0d830b | 2026-11-08 01:03 | harness-groom | DH-194 | completed | 5m | 2.01M | 1.74M | 0.27M | 12k | – |
| 39a39b16 | 2026-11-08 01:03 | harness-groom | DH-205 | completed | 5m | 1.29M | 1.11M | 0.18M | 9k | – |
| cf68f12b | 2026-11-08 01:03 | harness-groom | DH-207 | completed | 4m | 1.33M | 1.16M | 0.17M | 9k | – |
| 5c7953f2 | 2026-11-08 01:04 | harness-task | DH-191 | completed | 7m | 1.11M | 0.96M | 0.15M | 5k | – |
| 21925c41 | 2026-11-08 01:04 | harness-groom | DH-208 | completed | 4m | 0.94M | 0.80M | 0.14M | 7k | – |
| 8e8190c2 | 2026-11-08 01:04 | harness-task | DH-162 | failed | 17m | 1.18M | 1.06M | 0.12M | 5k | – |
| 95afab8e | 2026-11-08 01:07 | harness-task | DH-67 | failed | 3m | 0.83M | 0.74M | 0.09M | 4k | – |
| 4e3fe557 | 2026-11-08 01:09 | harness-adjudicate | DH-194 | completed | 1m | 0.13M | 0.12M | 0.02M | 1k | – |
| fd27f5cf | 2026-11-08 01:11 | harness-task | DH-31 | completed | 14m | 4.87M | 4.63M | 0.25M | 11k | – |
| 91cd25e0 | 2026-11-08 01:11 | harness-adjudicate | DH-205 | completed | 1m | 0.14M | 0.12M | 0.02M | 1k | – |
| e1bdf6c3 | 2026-11-08 01:12 | harness-task | DH-30 | failed | 12m | 2.80M | 2.48M | 0.32M | 16k | – |
| 792838e2 | 2026-11-08 01:13 | harness-adjudicate | DH-207 | completed | 1m | 0.11M | 0.10M | 0.02M | 2k | – |
| b5a7f997 | 2026-11-08 01:14 | harness-adjudicate | DH-208 | completed | 1m | 0.08M | 0.05M | 0.04M | 1k | – |
| f92158f4 | 2026-11-08 01:18 | harness-task | DH-194 | failed | 19m | 11.76M | 11.33M | 0.43M | 33k | – |
| f74f0d14 | 2026-11-08 01:27 | harness-adjudicate | DH-110 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 8c5fae5a | 2026-11-08 01:28 | harness-adjudicate | DH-31 | completed | 1m | 0.16M | 0.14M | 0.02M | 1k | – |
| ad6a9014 | 2026-11-08 01:30 | harness-adjudicate | DH-51 | completed | 1m | 0.13M | 0.11M | 0.03M | 2k | – |
| f2a4ab50 | 2026-11-08 01:31 | harness-adjudicate | DH-111 | completed | 1m | 0.13M | 0.10M | 0.02M | 1k | – |
| 727d7981 | 2026-11-08 01:33 | harness-adjudicate | DH-30 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 90f62828 | 2026-11-08 01:36 | harness-task | DH-110 | failed | 13m | 4.22M | 3.87M | 0.36M | 11k | – |
| 5abab606 | 2026-11-08 01:36 | harness-task | DH-31 | completed | 5m | 0.96M | 0.87M | 0.10M | 5k | – |
| 739b1aac | 2026-11-08 01:37 | harness-task | DH-111 | failed | 2m | 0.95M | 0.84M | 0.11M | 4k | – |
| dd6830dc | 2026-11-08 01:37 | harness-task | DH-30 | failed | 14m | 3.06M | 2.75M | 0.32M | 14k | – |
| 8929736b | 2026-11-08 01:39 | harness-adjudicate | DH-194 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| 3b149288 | 2026-11-08 01:42 | harness-task | DH-194 | completed | 15m | 5.37M | 5.05M | 0.31M | 13k | – |
| 5a77c1da | 2026-11-08 01:42 | harness-task | DH-67 | completed | 14m | 2.75M | 2.58M | 0.17M | 7k | – |
| 315c2109 | 2026-11-08 01:43 | harness-task | DH-162 | failed | 15m | 3.63M | 3.19M | 0.45M | 12k | – |
| ca515988 | 2026-11-08 01:49 | harness-task | DH-55 | failed | 11m | 4.50M | 4.13M | 0.37M | 14k | – |
| cda05d9e | 2026-11-08 01:53 | harness-adjudicate | DH-110 | completed | 1m | 0.13M | 0.11M | 0.02M | 2k | – |
| 6900b8b3 | 2026-11-08 01:55 | harness-adjudicate | DH-30 | completed | 1m | 0.13M | 0.11M | 0.02M | 2k | – |
| 89d876e7 | 2026-11-08 02:03 | harness-adjudicate | DH-194 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| a9db64ec | 2026-11-08 02:04 | harness-adjudicate | DH-162 | completed | 1m | 0.12M | 0.09M | 0.03M | 1k | – |

<!-- hb:costs:end -->

## Backlog command times

Measured by hand for DH-77 on 2026-11-04, on this Windows machine, with release 0.12.4 before and the DH-77 branch (commit 278daa3) after. This section is kept by hand: keep it when the run-cost tables above are regenerated.

Reads ran on a clone of a mirror of this project's remote, at ledger tip 2e90bf259be0 (77 tasks). Git processes were counted with `test/count-git.mjs`. Times are medians of three runs (five for the warm reads within the fetch window).

| Command | Before: git processes | Before: time | After, cold cache | After, warm cache |
| --- | --- | --- | --- | --- |
| `status DH-2 --json` | 17 | 2,801 ms | 9 processes, 1,171 ms (`--no-fetch`) | 0 processes, 122 ms (within the fetch window) |
| `status DH-2 --json --no-fetch` | 15 | 1,957 ms | – | 0 processes, 121 ms |
| `list --json` | 99 | 9,611 ms | 70 processes, 4,073 ms (`--no-fetch`) | 0 processes, 132 ms (within the fetch window) |
| `list --json --no-fetch` | 97 | 12,166 ms | – | 0 processes, 134 ms |
| `save DH-19` (one-line notes edit, fresh mirror copy each) | 22 | 2,443 ms | 18 processes, 2,296 ms | 15 processes, 2,549 ms |

A read outside the fetch window adds one `fetch` (for example 295 ms for `status DH-2 --json` with `HB_FETCH_WINDOW=0`).

`npm test` (`duration_ms`):

| | Run 1 | Run 2 |
| --- | --- | --- |
| Before (8bf32e2, 149 tests) | 843,886 | 967,913 |
| After (278daa3, 162 tests) | 534,863 | 545,787 |

### DH-79: writes

Measured by hand for DH-79 on 2026-11-05, on this Windows machine. The before script was `components/backlog` of the claimed commit 9af7685; the after script was that folder at the DH-79 commit b38a240. Both were copied out of the repository with `git archive`.

A mirror of this project's remote was made once, at ledger tip 13b063a4488a. Each measured command ran on its own fresh `git clone --mirror` copy of that mirror and a clone of the copy. Every command on a copy, setup and measured alike, ran as `node --import <file URL of test/count-git.mjs> <script>/task.mjs …`, using the same script throughout, with `HB_FETCH_WINDOW=0` and `HB_READONLY` unset. The setup ran `init` and then `list --json` (which warms the cache). Before a save it also made a one-line edit of DH-19's Implementation Notes. Each measured write pushed one commit onto its copy's hb/backlog and left `backlog/` clean. Times are medians of five runs.

The git process counts do not include the `git unpack-objects` that `git fast-import` starts itself to store a small write's objects loose. The wall times do include it.

| Command | Before: git processes | Before: median | After: git processes | After: median |
| --- | --- | --- | --- | --- |
| `save DH-19` (one-line notes edit) | 15 | 1,987 ms | 4 | 993 ms |
| `claim DH-22` | 13 | 2,129 ms | 6 | 1,244 ms |
| `record DH-22 run --file <run receipt>` | 11 | 2,075 ms | 4 | 1,127 ms |

After the change, a save starts `fetch`, `fast-import`, `push` and `merge`. A claim also runs its fetch of the integration branch and one `rev-parse`. The save median is 50.0% of the before median, which is right at the target of at most half.

`npm test` (`duration_ms`):

| | Run 1 | Run 2 |
| --- | --- | --- |
| Before (9af7685, 205 tests) | 350,384 | 364,470 |
| After (b38a240, 212 tests) | 280,593 | 294,128 |

### DH-88: full test suite

Measured by hand for DH-88 on 2026-11-05, on this Windows machine, at commit 67a4808 (219 tests), with Node v24.19.0 and Git 2.56.0.windows.1. This subsection is kept by hand: keep it when the run-cost tables above are regenerated.

Each run was one full `npm test` from the repository root, with `NODE_OPTIONS` and `NODE_TEST_CONTEXT` unset, the spec reporter on stdout and `components/workflows/.shared/file-times.mjs` writing the per-file times. The first pair ran with `HB_TEST_TMP` unset, so the test root was `C:\Users\rober\.dev-harness\test-tmp`, inside the Defender exclusion of `C:\Users\rober\.dev-harness`. The second pair ran with `HB_TEST_TMP` set to `C:\Users\rober\hb-test-noexcl`. Before and after every run, the command lines of all node.exe processes were saved; none of them contained `--test` or ran npm with a `test` argument, so all four runs were quiet, and the four runs were made one after the other. Before the second pair, the Defender Operational log showed no event 5007 that changed `\Exclusions\` after the last recorded change (2026-11-04 16:08:29), so the path exclusions recorded for DH-68 still held, and `C:\Users\rober\hb-test-noexcl` lies inside none of them.

| Run | Test root | `duration_ms` |
| --- | --- | --- |
| ac1-1 | `C:\Users\rober\.dev-harness\test-tmp` (excluded) | 312,610 |
| ac1-2 | `C:\Users\rober\.dev-harness\test-tmp` (excluded) | 318,491 |
| ac4-1 | `C:\Users\rober\hb-test-noexcl` (not excluded) | 312,935 |
| ac4-2 | `C:\Users\rober\hb-test-noexcl` (not excluded) | 324,406 |

Time per test file in ms, as the per-file reporter gives it: the sum of the file's top-level test durations. Files run in parallel, so the column sums are larger than `duration_ms`.

| Test file | ac1-1 | ac1-2 | ac4-1 | ac4-2 |
| --- | --- | --- | --- | --- |
| `test/backlog-cache.test.mjs` | 264,140 | 268,051 | 261,624 | 266,126 |
| `test/backlog-overlap.test.mjs` | 236,282 | 245,921 | 234,698 | 248,783 |
| `test/backlog-guard-dry-run.test.mjs` | 218,623 | 222,246 | 216,242 | 222,249 |
| `test/backlog-guard-reopen.test.mjs` | 215,184 | 221,121 | 214,875 | 218,711 |
| `test/backlog-fetch-race.test.mjs` | 209,410 | 219,402 | 214,086 | 215,197 |
| `test/backlog-overlap-active.test.mjs` | 196,403 | 209,372 | 196,580 | 206,432 |
| `test/adjudicate-confirmation.test.mjs` | 184,609 | 179,607 | 183,387 | 181,206 |
| `test/backlog-flow.test.mjs` | 178,198 | 184,291 | 182,730 | 182,018 |
| `test/backlog-write.test.mjs` | 174,016 | 175,153 | 172,259 | 190,315 |
| `test/backlog-release.test.mjs` | 165,679 | 168,253 | 166,613 | 177,700 |
| `test/backlog-claims-takeover.test.mjs` | 156,988 | 156,140 | 157,091 | 149,476 |
| `test/backlog-release-restart.test.mjs` | 153,990 | 160,010 | 154,885 | 168,402 |
| `test/backlog-guard-checkout.test.mjs` | 153,459 | 158,668 | 157,475 | 150,951 |
| `test/adjudicate.test.mjs` | 151,315 | 156,532 | 155,469 | 153,535 |
| `test/backlog-release-verify.test.mjs` | 149,484 | 154,377 | 150,098 | 159,835 |
| `test/backlog-authority.test.mjs` | 141,590 | 143,006 | 135,464 | 135,373 |
| `test/backlog-run.test.mjs` | 141,493 | 146,617 | 142,364 | 156,895 |
| `test/deliver-check.test.mjs` | 140,902 | 138,824 | 134,241 | 151,952 |
| `test/backlog-release-reopen.test.mjs` | 140,835 | 145,309 | 140,214 | 154,475 |
| `test/backlog-authority-claimed.test.mjs` | 134,625 | 137,728 | 133,899 | 127,671 |
| `test/adjudicate-deferred.test.mjs` | 131,868 | 131,758 | 128,559 | 125,738 |
| `test/harness.test.mjs` | 129,178 | 125,770 | 125,028 | 135,538 |
| `test/deliver.test.mjs` | 126,708 | 125,682 | 122,684 | 136,425 |
| `test/backlog-authority-agents.test.mjs` | 124,163 | 121,794 | 119,511 | 116,829 |
| `test/backlog-guard.test.mjs` | 116,338 | 114,253 | 111,834 | 103,411 |
| `test/backlog-claims.test.mjs` | 114,322 | 113,272 | 111,120 | 109,868 |
| `test/run-preflight.test.mjs` | 107,765 | 103,379 | 104,073 | 111,423 |
| `test/backlog-delegation-guard.test.mjs` | 106,132 | 105,020 | 102,181 | 98,243 |
| `test/backlog-ready.test.mjs` | 95,027 | 105,115 | 97,673 | 104,581 |
| `test/backlog-builder.test.mjs` | 80,085 | 82,226 | 84,168 | 79,043 |
| `test/doctor-backlog.test.mjs` | 48,242 | 51,679 | 49,209 | 57,609 |
| `test/snapshot.test.mjs` | 47,568 | 44,955 | 42,732 | 48,341 |
| `test/backlog-fetch-window.test.mjs` | 34,391 | 29,806 | 33,637 | 30,404 |
| `test/check-reuse.test.mjs` | 33,861 | 34,794 | 32,257 | 38,189 |
| `test/models.test.mjs` | 24,213 | 24,897 | 26,242 | 29,766 |
| `test/backlog-invariants.test.mjs` | 17,151 | 16,850 | 15,915 | 17,069 |
| `test/check-times.test.mjs` | 7,475 | 6,597 | 7,338 | 6,960 |
| `test/groom-rounds.test.mjs` | 7,415 | 9,536 | 8,457 | 9,194 |
| `test/validate.test.mjs` | 6,811 | 6,702 | 5,983 | 5,883 |
| `test/models-run.test.mjs` | 5,111 | 5,193 | 6,386 | 6,557 |
| `test/backlog-helpers.mjs` | 379 | 174 | 162 | 193 |
| `test/count-git.mjs` | 215 | 121 | 132 | 139 |
| `test/count-node.mjs` | 144 | 111 | 130 | 135 |
| `test/temp-root.mjs` | 136 | 137 | 135 | 226 |
| `test/backlog.test.mjs` | 73 | 25 | 28 | 47 |
| `test/workflows-doc.test.mjs` | 63 | 61 | 54 | 60 |

The first pair, 312,610 and 318,491 ms, is 32,017 and 24,363 ms slower than the DH-79 after runs (280,593 and 294,128 ms on b38a240, 212 tests), with 7 more tests, and both runs are below the 7-minute limit of 420,000 ms.

The 4-minute goal (240,000 ms) is not met: ac1-1 (312,610 ms) is not below 240,000, and ac1-2 (318,491 ms) is not below 240,000. No work toward the 4-minute goal was done here.

## Test suite processes

Measured by hand for DH-78 on 2026-11-05, on this Windows machine. The before runs were on the baseline commit feb5626 (191 tests); the after runs were on the DH-78 commit 8c605d6 (204 tests: the same 191 plus 13 new ones). This section is kept by hand: keep it when the run-cost tables above are regenerated.

Node processes were counted with `test/count-node.mjs`, using a copy kept outside the worktree: `NODE_OPTIONS=--import=file:///<copy>/count-node.mjs HB_TEST_NODE_LOG=<log> npm test`, which writes one line per Node process. The two runs on each commit were made one after the other.

| | Node processes | Of these, task.mjs | Run 1 `duration_ms` | Run 2 `duration_ms` |
| --- | --- | --- | --- | --- |
| Before (feb5626) | 1,325 | 1,134 | 393,261 | 352,622 |
| After (8c605d6) | 391 | 195 | 367,632 | 373,663 |

The process count fell by 70%. The duration barely changed: both after runs are faster than the slower before run and slower than the faster one. No duration limit applies to DH-78; the change is kept for the processor time it frees. The summed durations of the individual tests agree: 6,404 s and 5,671 s before, 5,894 s and 6,120 s after. Most of the suite's time is spent in the git processes the tests start, and test files run in parallel, so removing Node start-ups mostly frees processor time instead of shortening the run. One file on its own did get faster: test/backlog-cache.test.mjs took 350,821 ms inside the before run and 65,766 ms when run alone after the change.

## Model switches

Kept by hand: keep this section when the run-cost tables above are regenerated.

- 2026-11-05: dev-harness switched from the `mix` mapping (Codex gpt-6.1-sol for review, design review, grills and adjudication proposals; Claude Opus for the rest) to the `deepseek-only` set, so every AI step runs on `claude/deepseek-flash` (DeepSeek-V4.1-Flash-1017) through DeepSeek's Anthropic-compatible API (DH-95, Robert: "chce bys zaczal uzywac potem deepseek 4.1 flash (latest) do wykonywania nodeow"). Runs before this date are on `mix`. The test run before the switch (scratch project, run ddb31044, one groom round, four AI steps, 1.73M input tokens of which 1.60M were cache reads) cost US$0.01 on the DeepSeek balance. Claude spend figures above cover only Anthropic; DeepSeek spend is read from the DeepSeek balance.
- 2026-11-05, about 18:40 UTC: the DeepSeek balance ran out (US$0.02, then −0.03), and every DeepSeek step failed with "402 Insufficient Balance". DeepSeek had run every step since about 12:40 UTC, roughly 45 runs, for about US$10 in total. Robert asked to switch back to the `mix` set (Codex gpt-6.1-sol for review, design review, grills and adjudication proposals; Claude Opus for the rest) in release 0.12.21. `"modelSet": "deepseek-only"` switches back once the balance is topped up.
- 2026-11-06, about 00:20 local (UTC+1): dev-harness switched from `mix` (Opus writes at high, Codex gpt-6.1-sol checks) to Haiku writes, Codex gpt-6.1-terra checks, on Robert's request: Claude `haiku` at max effort for plan, implement, fix, groom draft and synthesize; `gpt-6.1-terra` at xhigh for design review, review, both grills and adjudication proposals. Set in the project's `workflow-models.yaml` with `archon.effort: max` and `modelSet: null` in release 0.12.24, until DH-115 ships the named set `haiku-writes-terra-checks`. Runs started before 0.12.24 (DH-25, DH-32, DH-43 builds; DH-121 groom) finish on `mix`.
- 2026-11-06, about 03:00 local: the 0.12.24 switch set harness.json archon.effort to max so the implement loop would run Haiku at max; that broke two tests that resolve model sets against this repository's harness.json (deepseek.test.mjs, model-sets.test.mjs), so the integration branch was red from 0.12.24 to 0.12.25. Release 0.12.26 restores archon.effort high and gives every non-loop Haiku step (plan, fix, groom draft, synthesize) max in workflow-models.yaml; implement runs Haiku at high until DH-115 adds a set-level default effort.
