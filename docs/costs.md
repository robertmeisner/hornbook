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
| DH-2 | 1 | adjudicate | 3m | 1.33M | 1.23M | 0.09M | 13k | $1.24 |
| DH-3 | 1 | groom | 22m | 2.25M | 1.94M | 0.32M | 25k | – |
| DH-4 | 1 | groom | 13m | 1.82M | 1.64M | 0.19M | 29k | – |
| DH-5 | 1 | groom | 10m | 1.60M | 1.40M | 0.20M | 15k | – |
| DH-6 | 3 | groom, task | 49m | 6.39M | 5.75M | 0.64M | 55k | – |
| DH-7 | 8 | groom, adjudicate, task | 2h 07m | 19.96M | 18.84M | 1.11M | 189k | $26.57 |
| DH-8 | 4 | groom, adjudicate, task | 1h 58m | 23.73M | 22.73M | 1.00M | 234k | $14.89 |
| DH-9 | 11 | groom, adjudicate, task | 2h 56m | 49.41M | 47.76M | 1.65M | 402k | $28.77 |
| DH-10 | 1 | groom | 10m | 1.51M | 1.34M | 0.17M | 22k | – |
| DH-11 | 2 | groom | 1h 04m | 18.13M | 16.81M | 1.33M | 749k | $2.34 |
| DH-12 | 1 | groom | 7m | 1.01M | 0.85M | 0.16M | 12k | – |
| DH-13 | 1 | groom | 8m | 1.05M | 0.92M | 0.13M | 12k | – |
| DH-14 | 5 | groom, adjudicate, task | 5h 08m | 26.63M | 25.44M | 1.19M | 568k | $2.54 |
| DH-15 | 1 | groom | 5m | 0.93M | 0.80M | 0.12M | 10k | – |
| DH-16 | 2 | groom | 31m | 10.44M | 9.93M | 0.51M | 120k | $6.41 |
| DH-17 | 3 | groom, adjudicate | 19m | 3.38M | 2.96M | 0.42M | 60k | $2.42 |
| DH-18 | 3 | groom, adjudicate | 28m | 7.11M | 6.61M | 0.50M | 110k | $5.90 |
| DH-19 | 10 | groom, task, adjudicate | 4h 03m | 24.81M | 23.49M | 1.32M | 211k | $33.73 |
| DH-20 | 5 | groom, task | 1h 59m | 11.99M | 11.39M | 0.61M | 80k | $3.04 |
| DH-21 | 3 | groom, adjudicate | 27m | 6.65M | 6.16M | 0.49M | 107k | $5.15 |
| DH-22 | 6 | groom, adjudicate, task | 1h 15m | 26.07M | 24.95M | 1.12M | 217k | $13.78 |
| DH-23 | 5 | groom, adjudicate, task | 2h 03m | 23.50M | 22.41M | 1.09M | 341k | $18.10 |
| DH-24 | 4 | groom, adjudicate | 1h 02m | 23.92M | 22.46M | 1.46M | 548k | $2.35 |
| DH-25 | 10 | groom, adjudicate, task | 15h 10m | 97.12M | 93.85M | 3.27M | 1418k | $46.00 |
| DH-26 | 3 | groom, task, adjudicate | 2h 25m | 21.03M | 20.24M | 0.79M | 181k | $12.19 |
| DH-27 | 3 | groom, adjudicate | 39m | 11.11M | 10.42M | 0.70M | 143k | $7.61 |
| DH-28 | 6 | groom, adjudicate | 1h 06m | 20.61M | 19.15M | 1.46M | 469k | $6.93 |
| DH-29 | 12 | groom, adjudicate, task | 12h 09m | 84.03M | 80.60M | 3.43M | 1218k | $30.03 |
| DH-32 | 28 | groom, adjudicate, task | 28h 35m | 227.74M | 218.89M | 8.84M | 2565k | $52.19 |
| DH-33 | 4 | groom, adjudicate, task | 1h 51m | 17.17M | 16.22M | 0.95M | 221k | $14.76 |
| DH-34 | 1 | groom | 35m | 20.28M | 19.46M | 0.82M | 427k | $2.04 |
| DH-35 | 3 | groom, adjudicate, task | 1h 26m | 13.74M | 12.91M | 0.83M | 186k | $12.56 |
| DH-37 | 3 | groom, adjudicate, task | 1h 58m | 10.55M | 9.92M | 0.63M | 128k | $9.23 |
| DH-39 | 7 | groom, adjudicate, task | 2h 57m | 21.72M | 20.52M | 1.20M | 226k | $13.72 |
| DH-40 | 4 | groom, adjudicate, task | 3h 32m | 33.69M | 32.27M | 1.42M | 424k | $25.57 |
| DH-41 | 5 | groom, adjudicate, task | 4h 48m | 86.16M | 84.17M | 1.99M | 651k | $53.58 |
| DH-43 | 5 | groom, adjudicate, task | 4h 20m | 40.02M | 38.53M | 1.49M | 406k | $22.84 |
| DH-44 | 6 | groom, adjudicate, task | 4h 38m | 37.11M | 35.32M | 1.79M | 292k | $22.56 |
| DH-45 | 1 | groom | 13m | 3.59M | 3.43M | 0.16M | 46k | $2.81 |
| DH-46 | 4 | groom, adjudicate, task | 56m | 10.64M | 9.99M | 0.65M | 189k | $11.65 |
| DH-47 | 7 | groom, adjudicate, task | 3h 53m | 47.64M | 46.06M | 1.58M | 571k | $8.80 |
| DH-50 | 2 | groom, adjudicate | 20m | 7.62M | 7.24M | 0.38M | 110k | $6.61 |
| DH-51 | 2 | groom, adjudicate | 27m | 9.78M | 9.34M | 0.45M | 122k | $7.76 |
| DH-52 | 2 | groom, adjudicate | 35m | 12.55M | 11.89M | 0.65M | 354k | $1.42 |
| DH-53 | 3 | groom, adjudicate, task | 2h 47m | 9.95M | 9.48M | 0.47M | 134k | $25.05 |
| DH-55 | 5 | groom, adjudicate, task | 6h 56m | 66.89M | 64.83M | 2.06M | 957k | $13.30 |
| DH-56 | 2 | groom, adjudicate | 25m | 8.03M | 7.57M | 0.47M | 152k | $8.17 |
| DH-57 | 3 | groom, adjudicate, task | 1h 15m | 12.07M | 11.51M | 0.56M | 168k | $11.79 |
| DH-58 | 3 | groom, adjudicate, task | 1h 52m | 16.57M | 15.84M | 0.74M | 176k | $12.16 |
| DH-59 | 8 | groom, adjudicate | 2h 28m | 56.29M | 53.74M | 2.55M | 1177k | $33.59 |
| DH-62 | 2 | groom, adjudicate | 21m | 7.44M | 7.03M | 0.41M | 123k | $7.05 |
| DH-66 | 3 | groom, adjudicate, task | 52m | 16.57M | 15.73M | 0.83M | 171k | $11.85 |
| DH-67 | 1 | groom | 7m | 2.23M | 2.09M | 0.14M | 37k | $2.24 |
| DH-68 | 14 | groom, adjudicate, task | 7h 32m | 81.91M | 78.30M | 3.61M | 887k | $59.91 |
| DH-69 | 4 | groom, adjudicate, task | 1h 44m | 15.13M | 14.12M | 1.01M | 212k | $14.62 |
| DH-70 | 5 | groom, adjudicate, task | 1h 01m | 21.36M | 20.20M | 1.15M | 261k | $17.16 |
| DH-71 | 3 | groom, adjudicate, task | 45m | 9.06M | 8.50M | 0.55M | 130k | $7.57 |
| DH-72 | 2 | groom, adjudicate | 20m | 6.62M | 6.25M | 0.36M | 91k | $5.86 |
| DH-74 | 2 | groom, adjudicate | 25m | 7.23M | 6.87M | 0.36M | 96k | $6.02 |
| DH-75 | 2 | groom, adjudicate | 11m | 2.03M | 1.76M | 0.27M | 39k | $1.75 |
| DH-77 | 6 | groom, adjudicate, task | 2h 51m | 32.57M | 31.23M | 1.34M | 434k | $25.12 |
| DH-78 | 6 | groom, adjudicate, task | 1h 56m | 24.43M | 22.90M | 1.53M | 269k | $15.98 |
| DH-79 | 3 | groom, adjudicate, task | 1h 13m | 13.44M | 12.74M | 0.70M | 223k | $11.41 |
| DH-80 | 2 | groom, adjudicate | 18m | 6.12M | 5.77M | 0.34M | 93k | $5.63 |
| DH-81 | 2 | groom, adjudicate | 12m | 4.98M | 4.69M | 0.29M | 65k | $4.42 |
| DH-82 | 3 | groom, adjudicate | 11m | 3.33M | 3.07M | 0.26M | 58k | $3.76 |
| DH-83 | 2 | groom, adjudicate | 12m | 3.86M | 3.58M | 0.28M | 73k | $4.31 |
| DH-85 | 2 | groom, adjudicate | 18m | 7.30M | 6.92M | 0.38M | 97k | $6.24 |
| DH-86 | 2 | groom, adjudicate | 12m | 4.24M | 3.97M | 0.27M | 64k | $4.12 |
| DH-87 | 2 | groom, adjudicate | 12m | 4.46M | 4.20M | 0.26M | 54k | $3.85 |
| DH-88 | 2 | groom, task | 45m | 4.60M | 4.28M | 0.32M | 61k | $3.07 |
| DH-89 | 2 | groom, task | 25m | 3.60M | 3.30M | 0.29M | 51k | $3.14 |
| DH-90 | 3 | groom, adjudicate, task | 1h 07m | 8.22M | 7.65M | 0.58M | 159k | $8.14 |
| DH-91 | 3 | groom, adjudicate, task | 40m | 9.90M | 9.32M | 0.58M | 129k | $7.87 |
| DH-92 | 3 | groom, adjudicate, task | 21m | 4.64M | 4.22M | 0.41M | 47k | $2.65 |
| DH-93 | 3 | groom, adjudicate, task | 28m | 3.94M | 3.58M | 0.36M | 41k | $2.27 |
| DH-94 | 2 | groom, task | 32m | 5.08M | 4.67M | 0.41M | 59k | $3.53 |
| DH-95 | 9 | groom, adjudicate, task | 1h 38m | 20.25M | 18.57M | 1.67M | 241k | $12.31 |
| DH-96 | 4 | groom, adjudicate, task | 1h 18m | 11.56M | 10.76M | 0.81M | 166k | $7.82 |
| DH-98 | 4 | groom, adjudicate, task | 1h 37m | 43.19M | 41.86M | 1.33M | 480k | $34.58 |
| DH-99 | 3 | groom, adjudicate | 28m | 7.17M | 6.62M | 0.56M | 93k | $4.75 |
| DH-100 | 3 | groom, adjudicate, task | 50m | 7.41M | 6.88M | 0.53M | 98k | $4.95 |
| DH-101 | 2 | groom, adjudicate | 13m | 2.67M | 2.32M | 0.35M | 41k | $1.73 |
| DH-102 | 4 | groom, adjudicate, task | 2h 18m | 1.96M | 1.85M | 0.10M | 33k | $38.60 |
| DH-103 | 5 | groom, adjudicate, task | 2h 30m | 3.37M | 3.23M | 0.14M | 80k | $44.71 |
| DH-104 | 2 | groom, adjudicate | 48m | 4.17M | 4.04M | 0.13M | 77k | $24.43 |
| DH-105 | 2 | groom, adjudicate | 35m | 1.85M | 1.78M | 0.07M | 31k | $14.66 |
| DH-106 | 2 | groom, adjudicate | 57m | 5.28M | 5.19M | 0.09M | 64k | $27.47 |
| DH-107 | 5 | groom, adjudicate, task | 7h 24m | 6.81M | 6.23M | 0.58M | 219k | $11.31 |
| DH-108 | 2 | groom, adjudicate | 33m | 0.88M | 0.82M | 0.06M | 45k | $14.64 |
| DH-109 | 3 | groom, adjudicate | 31m | 1.20M | 1.13M | 0.07M | 35k | $16.56 |
| DH-110 | 2 | groom, adjudicate | 52m | 3.66M | 3.55M | 0.10M | 46k | $33.23 |
| DH-111 | 2 | groom, adjudicate | 50m | 4.08M | 3.99M | 0.10M | 63k | $29.05 |
| DH-112 | 5 | groom, adjudicate, task | 2h 32m | 7.68M | 7.17M | 0.52M | 69k | $18.59 |
| DH-113 | 2 | groom | 31m | – | – | – | – | $11.72 |
| DH-115 | 2 | groom, adjudicate | 20m | 2.84M | 2.47M | 0.38M | 31k | $1.90 |
| DH-116 | 2 | groom, adjudicate | 37m | 11.73M | 10.94M | 0.79M | 372k | $1.55 |
| DH-117 | 3 | groom, adjudicate | 1h 43m | 15.27M | 13.83M | 1.44M | 809k | $2.31 |
| DH-118 | 2 | groom, adjudicate | 44m | 9.72M | 8.89M | 0.83M | 410k | $1.37 |
| DH-119 | 2 | groom, adjudicate | 49m | 10.71M | 9.85M | 0.86M | 415k | $1.41 |
| DH-120 | 2 | groom, adjudicate | 48m | 18.40M | 17.60M | 0.80M | 452k | $1.85 |
| DH-121 | 6 | groom, adjudicate, task | 7h 32m | 48.37M | 46.53M | 1.84M | 565k | $6.25 |
| DH-124 | 4 | groom, adjudicate, task | 1h 18m | 13.72M | 12.65M | 1.07M | 485k | $1.65 |
| DH-126 | 6 | groom, adjudicate, task | 4h 00m | 22.20M | 20.50M | 1.70M | 877k | $2.91 |
| DH-133 | 8 | groom, adjudicate, task | 4h 54m | 61.66M | 58.35M | 3.31M | 1840k | $7.15 |
| DH-134 | 4 | groom, adjudicate, task | 1h 55m | 21.68M | 20.51M | 1.17M | 546k | $2.40 |
| DH-136 | 5 | groom, adjudicate, task | 4h 41m | 23.20M | 21.65M | 1.55M | 694k | $2.39 |
| DH-138 | 7 | groom, adjudicate, task | 4h 57m | 50.37M | 47.81M | 2.56M | 1101k | $5.16 |
| DH-139 | 4 | groom, adjudicate, task | 4h 30m | 40.54M | 39.09M | 1.45M | 639k | $3.22 |
| DH-142 | 5 | groom, adjudicate | 3h 07m | 50.19M | 47.35M | 2.83M | 1630k | $6.09 |
| DH-143 | 4 | groom, adjudicate, task | 1h 58m | 22.75M | 21.51M | 1.24M | 595k | $2.55 |
| DH-145 | 4 | groom, adjudicate, task | 3h 29m | 43.18M | 41.41M | 1.77M | 824k | $4.15 |
| DH-146 | 4 | groom, adjudicate | 2h 54m | 50.45M | 48.76M | 1.68M | 968k | $4.83 |
| DH-147 | 8 | groom, adjudicate, task | 6h 43m | 105.47M | 102.19M | 3.28M | 1395k | $9.07 |
| DH-151 | 4 | groom, adjudicate, task | 3h 03m | 25.84M | 24.01M | 1.84M | 729k | $3.13 |
| DH-152 | 8 | groom, adjudicate, task | 6h 36m | 65.59M | 61.50M | 4.08M | 1741k | $7.90 |
| DH-153 | 5 | groom, adjudicate, task | 6h 20m | 74.22M | 71.96M | 2.26M | 997k | $6.42 |
| DH-154 | 7 | groom, adjudicate, task | 4h 53m | 94.96M | 91.78M | 3.18M | 1775k | $9.01 |
| DH-155 | 4 | groom, adjudicate, task | 1h 50m | 30.89M | 29.24M | 1.65M | 753k | $3.35 |
| DH-156 | 9 | groom, adjudicate, task | 7h 21m | 43.99M | 41.69M | 2.30M | 983k | $4.43 |
| DH-157 | 4 | groom, adjudicate, task | 2h 43m | 52.35M | 50.27M | 2.09M | 960k | $4.44 |
| DH-158 | 4 | groom, adjudicate, task | 2h 03m | 30.79M | 29.42M | 1.37M | 665k | $2.99 |
| DH-159 | 4 | groom, adjudicate, task | 1h 58m | 28.84M | 27.27M | 1.58M | 759k | $3.30 |
| DH-160 | 2 | groom | 1h 53m | 58.11M | 56.02M | 2.10M | 1320k | $5.98 |
| DH-162 | 10 | groom, adjudicate, task | 9h 00m | 81.74M | 78.21M | 3.54M | 1386k | $7.20 |
| DH-163 | 5 | groom, adjudicate, task | 6h 39m | 29.19M | 27.71M | 1.48M | 587k | $2.74 |
| DH-166 | 9 | groom, adjudicate, task | 7h 22m | 99.49M | 96.16M | 3.33M | 1553k | $9.42 |
| DH-167 | 2 | groom, adjudicate | 35m | 13.42M | 12.72M | 0.70M | 395k | $1.55 |
| DH-168 | 4 | groom, adjudicate, task | 2h 24m | 45.63M | 43.92M | 1.71M | 787k | $4.32 |
| DH-169 | 4 | groom, adjudicate, task | 2h 54m | 18.75M | 17.43M | 1.32M | 664k | $2.49 |
| DH-170 | 4 | groom, adjudicate, task | 2h 00m | 23.32M | 21.91M | 1.40M | 631k | $2.48 |
| DH-171 | 1 | groom | 53m | 24.86M | 23.85M | 1.00M | 618k | $2.70 |
| DH-172 | 3 | groom, adjudicate | 48m | 14.79M | 13.84M | 0.95M | 435k | $1.53 |
| DH-173 | 2 | groom, adjudicate | 48m | 23.73M | 22.71M | 1.01M | 564k | $2.60 |
| DH-174 | 2 | groom, adjudicate | 52m | 27.33M | 26.30M | 1.03M | 569k | $2.67 |
| DH-175 | 2 | groom, adjudicate | 31m | 13.32M | 12.77M | 0.54M | 322k | $1.44 |
| DH-177 | 2 | groom, adjudicate | 41m | 13.97M | 13.10M | 0.87M | 443k | $1.63 |
| DH-178 | 4 | groom, adjudicate | 1h 59m | 36.96M | 34.82M | 2.14M | 1363k | $4.38 |
| DH-179 | 2 | groom, adjudicate | 30m | 6.85M | 6.27M | 0.57M | 274k | $0.99 |
| DH-180 | 2 | groom, adjudicate | 1h 04m | 20.51M | 19.39M | 1.12M | 617k | $2.40 |
| DH-181 | 2 | groom, adjudicate | 49m | 14.29M | 13.43M | 0.86M | 447k | $1.62 |
| DH-182 | 2 | groom, adjudicate | 1h 07m | 7.43M | 6.69M | 0.74M | 392k | $0.93 |
| DH-183 | 2 | groom, adjudicate | 1h 00m | 17.42M | 16.46M | 0.96M | 492k | $1.92 |
| DH-185 | 4 | groom, adjudicate | 1h 57m | 31.64M | 29.71M | 1.93M | 1237k | $4.31 |
| DH-187 | 2 | groom, adjudicate | 30m | 8.39M | 7.73M | 0.66M | 318k | $1.13 |
| DH-191 | 1 | groom | 43m | 19.99M | 19.13M | 0.85M | 484k | $2.14 |
| DH-192 | 1 | groom | 49m | 21.45M | 20.47M | 0.98M | 546k | $2.26 |
| DH-197 | 1 | groom | 20m | 11.59M | 11.20M | 0.39M | 251k | $1.47 |
| (no task) | 25 | selftest, task | 2h 08m | 16.10M | 14.92M | 1.18M | 98k | – |
| **Total** | 602 | selftest, task, groom, adjudicate | 331h 19m | 3514.95M | 3350.07M | 164.88M | 63945k | $1428.28 |

## Size per task

| Task | Class | Run text | Criteria | Plan steps | Paths | Files | Code | Tests | Docs | Groom rounds | Review rounds | Runs | Time | Non-cached | USD |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| DH-1 | S | 413 | 0 | 0 | 0 | – | – | – | – | 0 | – | – | – | – | – |
| DH-6 | M | 4,839 | 9 | 4 | 2 | 2 | 36 | 111 | 0 | 1 | – | 3 | 49m | 0.64M | – |
| DH-7 | XL | 17,667 | 19 | 8 | 5 | 16 | 226 | 401 | 370 | 8 | 1 | 8 | 2h 07m | 1.11M | $26.57 |
| DH-8 | L | 16,707 | 11 | 6 | 6 | 22 | 207 | 624 | 60 | 4 | – | 4 | 1h 58m | 1.00M | $14.89 |
| DH-9 | XL | 22,910 | 16 | 8 | 1 | 8 | 0 | 0 | 624 | 8 | – | 11 | 2h 56m | 1.65M | $28.77 |
| DH-14 | L | 15,779 | 15 | 12 | 15 | 17 | 492 | 646 | 35 | 5 | 1 | 5 | 5h 08m | 1.19M | $2.54 |
| DH-19 | L | 15,193 | 9 | 5 | 5 | 5 | 0 | 98 | 30 | 12 | – | 10 | 4h 03m | 1.32M | $33.73 |
| DH-20 | M | 3,869 | 7 | 4 | 8 | 5 | 15 | 107 | 5 | 3 | – | 5 | 1h 59m | 0.61M | $3.04 |
| DH-22 | XL | 11,952 | 11 | 32 | 12 | 14 | 238 | 422 | 50 | 5 | – | 6 | 1h 15m | 1.12M | $13.78 |
| DH-23 | L | 16,362 | 12 | 5 | 9 | 9 | 198 | 332 | 26 | 5 | – | 5 | 2h 03m | 1.09M | $18.10 |
| DH-26 | L | 6,458 | 10 | 6 | 10 | 12 | 383 | 349 | 34 | 2 | – | 3 | 2h 25m | 0.79M | $12.19 |
| DH-29 | L | 18,454 | 15 | 9 | 9 | 11 | 267 | 666 | 70 | 3 | 11 | 12 | 12h 09m | 3.43M | $30.03 |
| DH-32 | XL | 19,948 | 15 | 12 | 18 | 19 | 842 | 1,741 | 37 | 2 | 11 | 28 | 28h 35m | 8.84M | $52.19 |
| DH-33 | XL | 20,126 | 11 | 26 | 7 | 7 | 79 | 251 | 21 | 5 | – | 4 | 1h 51m | 0.95M | $14.76 |
| DH-35 | XL | 20,302 | 21 | 6 | 10 | 25 | 145 | 1,062 | 4 | 2 | – | 3 | 1h 26m | 0.83M | $12.56 |
| DH-37 | L | 14,191 | 12 | 14 | 6 | 5 | 71 | 165 | 4 | 2 | – | 3 | 1h 58m | 0.63M | $9.23 |
| DH-39 | L | 18,774 | 15 | 13 | 8 | 8 | 223 | 220 | 40 | 3 | – | 7 | 2h 57m | 1.20M | $13.72 |
| DH-40 | XL | 22,710 | 15 | 15 | 12 | 13 | 282 | 796 | 12 | 2 | – | 4 | 3h 32m | 1.42M | $25.57 |
| DH-41 | XL | 19,509 | 18 | 27 | 11 | 20 | 539 | 1,073 | 236 | 2 | – | 5 | 4h 48m | 1.99M | $53.58 |
| DH-43 | XL | 20,082 | 11 | 7 | 5 | 38 | 922 | 783 | 1,093 | 4 | 3 | 5 | 4h 20m | 1.49M | $22.84 |
| DH-44 | L | 15,939 | 14 | 11 | 10 | 41 | 909 | 1,428 | 268 | 2 | – | 6 | 4h 38m | 1.79M | $22.56 |
| DH-46 | XL | 16,267 | 20 | 8 | 7 | 7 | 16 | 103 | 45 | 2 | – | 4 | 56m | 0.65M | $11.65 |
| DH-47 | L | 16,209 | 10 | 8 | 15 | 15 | 252 | 489 | 16 | 2 | 1 | 7 | 3h 53m | 1.58M | $8.80 |
| DH-57 | L | 13,923 | 10 | 5 | 4 | 18 | 394 | 0 | 27 | 2 | – | 3 | 1h 15m | 0.56M | $11.79 |
| DH-58 | XL | 21,559 | 10 | 9 | 4 | 4 | 0 | 132 | 531 | 2 | – | 3 | 1h 52m | 0.74M | $12.16 |
| DH-66 | L | 13,610 | 15 | 8 | 12 | 12 | 164 | 299 | 22 | 3 | – | 3 | 52m | 0.83M | $11.85 |
| DH-68 | XL | 23,722 | 8 | 7 | 2 | 57 | 786 | 2,517 | 72 | 13 | – | 14 | 7h 32m | 3.61M | $59.91 |
| DH-69 | XL | 21,215 | 11 | 8 | 7 | 7 | 66 | 191 | 23 | 5 | – | 4 | 1h 44m | 1.01M | $14.62 |
| DH-70 | L | 17,553 | 11 | 14 | 13 | 13 | 10 | 45 | 75 | 6 | – | 5 | 1h 01m | 1.15M | $17.16 |
| DH-71 | XL | 16,433 | 13 | 23 | 7 | 7 | 67 | 104 | 7 | 2 | – | 3 | 45m | 0.55M | $7.57 |
| DH-77 | XL | 20,320 | 10 | 11 | 7 | 14 | 361 | 326 | 34 | 4 | – | 6 | 2h 51m | 1.34M | $25.12 |
| DH-78 | L | 17,852 | 15 | 9 | 5 | 16 | 254 | 326 | 17 | 4 | – | 6 | 1h 56m | 1.53M | $15.98 |
| DH-79 | XL | 16,578 | 12 | 25 | 4 | 4 | 173 | 257 | 23 | 2 | – | 3 | 1h 13m | 0.70M | $11.41 |
| DH-88 | M | 10,946 | 8 | 7 | 2 | 2 | 0 | 0 | 70 | 1 | – | 2 | 45m | 0.32M | $3.07 |
| DH-89 | M | 9,309 | 7 | 5 | 4 | 4 | 13 | 31 | 6 | 1 | – | 2 | 25m | 0.29M | $3.14 |
| DH-90 | XL | 15,764 | 13 | 24 | 6 | 6 | 56 | 221 | 4 | 2 | – | 3 | 1h 07m | 0.58M | $8.14 |
| DH-91 | L | 18,096 | 12 | 16 | 14 | 14 | 59 | 153 | 28 | 2 | – | 3 | 40m | 0.58M | $7.87 |
| DH-92 | M | 8,415 | 7 | 6 | 6 | 6 | 5 | 75 | 8 | 2 | – | 3 | 21m | 0.41M | $2.65 |
| DH-93 | M | 8,189 | 7 | 6 | 4 | 4 | 0 | 5 | 5 | 2 | – | 3 | 28m | 0.36M | $2.27 |
| DH-94 | XL | 15,088 | 12 | 21 | 14 | 14 | 76 | 175 | 14 | 1 | – | 2 | 32m | 0.41M | $3.53 |
| DH-95 | L | 14,095 | 12 | 9 | 8 | 8 | 30 | 252 | 11 | 7 | – | 9 | 1h 38m | 1.67M | $12.31 |
| DH-96 | L | 13,058 | 11 | 9 | 5 | 6 | 129 | 365 | 4 | 2 | – | 4 | 1h 18m | 0.81M | $7.82 |
| DH-98 | XL | 14,662 | 16 | 12 | 16 | 17 | 371 | 676 | 65 | 4 | – | 4 | 1h 37m | 1.33M | $34.58 |
| DH-99 | M | 4,854 | 7 | 5 | 6 | 11 | 71 | 0 | 4 | 4 | – | 3 | 28m | 0.56M | $4.75 |
| DH-100 | L | 9,157 | 11 | 4 | 6 | 11 | 146 | 455 | 22 | 2 | – | 3 | 50m | 0.53M | $4.95 |
| DH-102 | L | 13,131 | 8 | 9 | 8 | 33 | 303 | 609 | 161 | 2 | – | 4 | 2h 18m | 0.10M | $38.60 |
| DH-103 | L | 13,379 | 12 | 7 | 11 | 11 | 68 | 265 | 32 | 4 | – | 5 | 2h 30m | 0.14M | $44.71 |
| DH-107 | M | 8,451 | 6 | 6 | 1 | 1 | 0 | 43 | 0 | 2 | 1 | 5 | 7h 24m | 0.58M | $11.31 |
| DH-112 | M | 9,764 | 8 | 5 | 6 | 13 | 258 | 467 | 30 | 2 | – | 5 | 2h 32m | 0.52M | $18.59 |
| DH-121 | XL | 11,207 | 12 | 8 | 16 | 23 | 81 | 709 | 40 | 2 | 3 | 6 | 7h 32m | 1.84M | $6.25 |
| DH-124 | L | 12,337 | 13 | 10 | 2 | 2 | 0 | 63 | 0 | 2 | 2 | 4 | 1h 18m | 1.07M | $1.65 |
| DH-126 | L | 13,374 | 6 | 6 | 5 | 5 | 10 | 75 | 8 | 5 | 1 | 6 | 4h 00m | 1.70M | $2.91 |
| DH-133 | L | 11,309 | 15 | 7 | 12 | 12 | 26 | 214 | 16 | 9 | 2 | 8 | 4h 54m | 3.31M | $7.15 |
| DH-134 | L | 11,723 | 10 | 8 | 9 | 10 | 214 | 409 | 14 | 2 | 2 | 4 | 1h 55m | 1.17M | $2.40 |
| DH-136 | L | 10,130 | 11 | 13 | 7 | 7 | 2 | 32 | 8 | 3 | 3 | 5 | 4h 41m | 1.55M | $2.39 |
| DH-138 | L | 13,407 | 13 | 13 | 14 | 15 | 87 | 345 | 28 | 6 | 3 | 7 | 4h 57m | 2.56M | $5.16 |
| DH-139 | M | 11,031 | 10 | 10 | 7 | 7 | 61 | 176 | 6 | 3 | 3 | 4 | 4h 30m | 1.45M | $3.22 |
| DH-143 | L | 12,240 | 10 | 7 | 13 | 13 | 47 | 245 | 20 | 2 | 1 | 4 | 1h 58m | 1.24M | $2.55 |
| DH-145 | L | 14,821 | 10 | 9 | 10 | 13 | 210 | 384 | 43 | 3 | 2 | 4 | 3h 29m | 1.77M | $4.15 |
| DH-147 | L | 13,656 | 12 | 11 | 12 | 18 | 396 | 570 | 31 | 3 | 8 | 8 | 6h 43m | 3.28M | $9.07 |
| DH-151 | L | 11,239 | 11 | 10 | 9 | 8 | 93 | 357 | 60 | 3 | 3 | 4 | 3h 03m | 1.84M | $3.13 |
| DH-152 | XL | 12,060 | 5 | 15 | 54 | 55 | 55 | 972 | 6 | 6 | 6 | 8 | 6h 36m | 4.08M | $7.90 |
| DH-154 | L | 13,683 | 6 | 10 | 15 | 15 | 370 | 401 | 11 | 6 | 3 | 7 | 4h 53m | 3.18M | $9.01 |
| DH-155 | L | 15,665 | 13 | 10 | 15 | 15 | 56 | 594 | 24 | 3 | 3 | 4 | 1h 50m | 1.65M | $3.35 |
| DH-156 | XL | 16,555 | 23 | 19 | 14 | 17 | 210 | 638 | 286 | 3 | 6 | 9 | 7h 21m | 2.30M | $4.43 |
| DH-158 | L | 11,386 | 12 | 7 | 2 | 2 | 0 | 0 | 152 | 3 | 2 | 4 | 2h 03m | 1.37M | $2.99 |
| DH-159 | XL | 11,840 | 19 | 6 | 6 | 6 | 130 | 400 | 7 | 3 | 2 | 4 | 1h 58m | 1.58M | $3.30 |
| DH-163 | L | 11,024 | 10 | 11 | 9 | 9 | 67 | 313 | 8 | 3 | 4 | 5 | 6h 39m | 1.48M | $2.74 |
| DH-168 | M | 11,547 | 10 | 10 | 6 | 7 | 178 | 327 | 8 | 3 | 2 | 4 | 2h 24m | 1.71M | $4.32 |
| DH-169 | L | 13,107 | 7 | 10 | 10 | 11 | 0 | 144 | 11 | 3 | 2 | 4 | 2h 54m | 1.32M | $2.49 |
| DH-170 | M | 8,499 | 9 | 7 | 7 | 7 | 19 | 168 | 6 | 3 | 1 | 4 | 2h 00m | 1.40M | $2.48 |

## Size per class

| Class | Tasks | Run text | Files | Lines | Runs | Time | Non-cached | USD |
|---|---|---|---|---|---|---|---|---|
| S | 1 | 413 | – | – | – | – | – | – |
| M | 12 | 8,309 | 6 | 193 | 4 | 2h 00m | 0.74M | $5.35 |
| L | 35 | 13,915 | 13 | 557 | 5 | 3h 10m | 1.44M | $11.43 |
| XL | 23 | 17,760 | 17 | 1,012 | 6 | 4h 06m | 1.74M | $20.05 |

## Per run

| Run | Started (UTC) | Workflow | Task | Status | Time | Input, all | Cached | Non-cached | Output | USD |
|---|---|---|---|---|---|---|---|---|---|---|
| 16424211 | 2026-11-02 22:59 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| 45cb4191 | 2026-11-02 22:59 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| f0fa5c26 | 2026-11-02 23:00 | harness-selftest | (no task) | completed | 1m | – | – | – | – | – |
| 5e1d3230 | 2026-11-02 23:00 | harness-selftest | (no task) | completed | 0m | – | – | – | – | – |
| 6c96864b | 2026-11-02 23:01 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| e30f748f | 2026-11-02 23:02 | harness-task | (no task) | failed | 5m | 1.11M | 0.96M | 0.15M | 7k | – |
| d090f386 | 2026-11-02 23:11 | harness-selftest | (no task) | completed | 0m | – | – | – | – | – |
| 3f54f3bf | 2026-11-02 23:11 | harness-selftest | (no task) | completed | 0m | – | – | – | – | – |
| e4ad082a | 2026-11-02 23:12 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| 501a562e | 2026-11-02 23:12 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| b00ec8b6 | 2026-11-02 23:13 | harness-task | (no task) | failed | 2m | 0.53M | 0.46M | 0.07M | 5k | – |
| 7c1dedf6 | 2026-11-02 23:17 | harness-task | (no task) | failed | 3m | 0.71M | 0.60M | 0.10M | 6k | – |
| 05456783 | 2026-11-02 23:21 | harness-task | (no task) | failed | 11m | 2.28M | 2.07M | 0.20M | 13k | – |
| d123a3f6 | 2026-11-02 23:36 | harness-task | (no task) | completed | 9m | 1.12M | 1.03M | 0.09M | 8k | – |
| b730ddb3 | 2026-11-03 00:07 | harness-task | (no task) | failed | 14m | 3.38M | 3.20M | 0.18M | 18k | – |
| d00361fb | 2026-11-03 00:23 | harness-task | (no task) | completed | 17m | 3.46M | 3.27M | 0.19M | 21k | – |
| 8b2d769c | 2026-11-03 01:00 | harness-task | (no task) | failed | 13m | 3.52M | 3.32M | 0.20M | 19k | – |
| 4902382d | 2026-11-03 01:29 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| c0d3b914 | 2026-11-03 01:31 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| 29153ff8 | 2026-11-03 01:31 | harness-selftest | (no task) | failed | 1m | – | – | – | – | – |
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
| b8a1fa2f | 2026-11-03 20:26 | harness-task | DH-35 | completed | 1h 08m | 7.24M | 6.83M | 0.41M | 87k | $6.08 |
| 6c39d1d1 | 2026-11-03 20:30 | harness-adjudicate | DH-40 | completed | 1m | 0.20M | 0.18M | 0.02M | 4k | $0.30 |
| bb3c048f | 2026-11-03 20:32 | harness-groom | DH-33 | completed | 12m | 4.83M | 4.56M | 0.28M | 78k | $4.60 |
| f1fbac5c | 2026-11-03 20:32 | harness-groom | DH-37 | completed | 11m | 4.81M | 4.52M | 0.29M | 66k | $4.46 |
| 52800f20 | 2026-11-03 20:43 | harness-adjudicate | DH-37 | completed | 1m | 0.19M | 0.17M | 0.02M | 3k | $0.23 |
| 9169a4f5 | 2026-11-03 20:45 | harness-adjudicate | DH-33 | completed | 1m | 0.14M | 0.13M | 0.01M | 2k | $0.17 |
| b9676e43 | 2026-11-03 21:35 | harness-task | DH-40 | completed | 3h 07m | 25.29M | 24.41M | 0.88M | 264k | $16.59 |
| ae0c1c31 | 2026-11-03 22:01 | harness-groom | DH-46 | completed | 9m | 3.26M | 3.05M | 0.21M | 47k | $3.10 |
| c204bc26 | 2026-11-03 22:01 | harness-groom | DH-9 | cancelled | 10m | – | – | – | – | – |
| c00137a5 | 2026-11-03 22:01 | harness-groom | DH-39 | cancelled | 10m | – | – | – | – | – |
| 6b952a71 | 2026-11-04 00:44 | harness-adjudicate | DH-40 | completed | 1m | 0.15M | 0.12M | 0.04M | 3k | $0.37 |
| 79750176 | 2026-11-04 00:49 | harness-groom | DH-46 | completed | 11m | 3.37M | 3.16M | 0.22M | 50k | $3.25 |
| 7bb21251 | 2026-11-04 00:49 | harness-groom | DH-9 | completed | 10m | 3.64M | 3.35M | 0.29M | 61k | $4.12 |
| a068dd89 | 2026-11-04 00:49 | harness-task | DH-33 | completed | 1h 20m | 5.54M | 5.21M | 0.33M | 64k | $4.69 |
| 942b2213 | 2026-11-04 00:49 | harness-groom | DH-39 | completed | 17m | 6.99M | 6.63M | 0.36M | 93k | $5.98 |
| 3a55a1cb | 2026-11-04 00:49 | harness-groom | DH-7 | completed | 10m | 3.39M | 3.18M | 0.21M | 47k | $3.16 |
| 0456716d | 2026-11-04 00:57 | harness-groom | DH-58 | completed | 12m | 5.15M | 4.85M | 0.29M | 71k | $4.64 |
| 4e81cc8f | 2026-11-04 01:00 | harness-adjudicate | DH-7 | completed | 2m | 0.19M | 0.17M | 0.02M | 2k | $0.22 |
| ba645275 | 2026-11-04 01:00 | harness-adjudicate | DH-9 | completed | 2m | 0.20M | 0.18M | 0.02M | 3k | $0.27 |
| cde3223d | 2026-11-04 01:01 | harness-adjudicate | DH-46 | completed | 1m | 0.13M | 0.12M | 0.01M | 2k | $0.14 |
| 389311d3 | 2026-11-04 01:04 | harness-task | DH-9 | failed | 0m | – | – | – | – | – |
| 46aa40ef | 2026-11-04 01:09 | harness-adjudicate | DH-39 | completed | 1m | 0.20M | 0.17M | 0.02M | 4k | $0.28 |
| f0fa4c8e | 2026-11-04 01:10 | harness-adjudicate | DH-58 | completed | 1m | 0.19M | 0.17M | 0.02M | 3k | $0.25 |
| a7dc2b81 | 2026-11-04 01:11 | harness-groom | DH-9 | completed | 12m | 7.29M | 6.98M | 0.32M | 66k | $5.14 |
| 83c32d3d | 2026-11-04 01:11 | harness-groom | DH-7 | completed | 8m | 4.46M | 4.22M | 0.24M | 48k | $3.61 |
| 328bc99b | 2026-11-04 01:20 | harness-adjudicate | DH-7 | completed | 1m | 0.24M | 0.21M | 0.02M | 4k | $0.30 |
| 5c566d99 | 2026-11-04 01:23 | harness-adjudicate | DH-9 | completed | 2m | 0.59M | 0.56M | 0.03M | 6k | $0.46 |
| d90bfc95 | 2026-11-04 01:27 | harness-groom | DH-9 | completed | 16m | 8.03M | 7.68M | 0.34M | 100k | $6.17 |
| 6934234e | 2026-11-04 01:28 | harness-groom | DH-59 | completed | 15m | 5.79M | 5.47M | 0.32M | 94k | $5.45 |
| 9113073d | 2026-11-04 01:44 | harness-adjudicate | DH-59 | completed | 1m | 0.21M | 0.19M | 0.02M | 2k | $0.20 |
| 2861b01b | 2026-11-04 01:45 | harness-adjudicate | DH-9 | completed | 1m | 0.17M | 0.15M | 0.01M | 3k | $0.18 |
| 25076592 | 2026-11-04 01:48 | harness-groom | DH-59 | completed | 14m | 5.47M | 5.14M | 0.33M | 75k | $5.03 |
| 962bc708 | 2026-11-04 01:48 | harness-task | DH-9 | completed | 1h 55m | 28.38M | 27.88M | 0.50M | 153k | $12.18 |
| 4aecfea7 | 2026-11-04 02:02 | harness-adjudicate | DH-59 | completed | 1m | 0.15M | 0.14M | 0.02M | 2k | $0.19 |
| bc9c4319 | 2026-11-04 02:11 | harness-task | DH-58 | completed | 1h 39m | 11.23M | 10.81M | 0.42M | 102k | $7.28 |
| c7928f44 | 2026-11-04 03:45 | harness-adjudicate | DH-9 | completed | 1m | 0.10M | 0.07M | 0.03M | 1k | $0.26 |
| 8d32cbd9 | 2026-11-04 03:52 | harness-selftest | (no task) | completed | 13m | – | – | – | – | – |
| b8f9b70c | 2026-11-04 04:05 | harness-task | DH-37 | completed | 1h 46m | 5.55M | 5.23M | 0.32M | 58k | $4.54 |
| 34f60938 | 2026-11-04 04:05 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| cd666fd2 | 2026-11-04 04:10 | harness-groom | DH-66 | completed | 18m | 7.23M | 6.77M | 0.46M | 92k | $6.71 |
| cbf1c557 | 2026-11-04 04:29 | harness-adjudicate | DH-66 | completed | 1m | 0.17M | 0.14M | 0.02M | 4k | $0.27 |
| f70bb291 | 2026-11-04 04:34 | harness-groom | DH-67 | completed | 7m | 2.23M | 2.09M | 0.14M | 37k | $2.24 |
| 43f9af4d | 2026-11-04 04:57 | harness-groom | DH-68 | completed | 19m | 4.52M | 4.26M | 0.26M | 78k | $4.38 |
| 5c95a907 | 2026-11-04 04:57 | harness-groom | DH-69 | completed | 16m | 4.63M | 4.31M | 0.31M | 65k | $4.54 |
| 6921b7e1 | 2026-11-04 05:13 | harness-groom | DH-69 | completed | 17m | 6.18M | 5.82M | 0.36M | 96k | $5.85 |
| 3d1a6bf0 | 2026-11-04 05:17 | harness-groom | DH-68 | completed | 25m | 5.62M | 5.32M | 0.30M | 102k | $5.37 |
| 8c0125f7 | 2026-11-04 05:31 | harness-adjudicate | DH-69 | completed | 1m | 0.14M | 0.10M | 0.04M | 2k | $0.32 |
| ff777401 | 2026-11-04 05:44 | harness-groom | DH-68 | completed | 14m | 5.80M | 5.51M | 0.28M | 85k | $4.99 |
| 5f5616b4 | 2026-11-04 05:59 | harness-adjudicate | DH-68 | completed | 1m | 0.11M | 0.10M | 0.01M | 1k | $0.11 |
| d0eacfc4 | 2026-11-04 06:00 | harness-task | DH-69 | completed | 1h 10m | 4.19M | 3.88M | 0.31M | 49k | $3.91 |
| 14842127 | 2026-11-04 07:13 | harness-task | DH-68 | failed | 3h 28m | 29.07M | 28.24M | 0.83M | 226k | $16.12 |
| a99b153e | 2026-11-04 07:18 | harness-adjudicate | DH-2 | completed | 3m | 1.33M | 1.23M | 0.09M | 13k | $1.24 |
| 37682d6f | 2026-11-04 10:59 | harness-groom | DH-77 | cancelled | 2m | – | – | – | – | – |
| a9683147 | 2026-11-04 10:59 | harness-groom | DH-77 | cancelled | 14m | – | – | – | – | – |
| 86e2f30c | 2026-11-04 11:15 | harness-groom | DH-77 | completed | 25m | 9.08M | 8.63M | 0.44M | 145k | $8.06 |
| dbef7bde | 2026-11-04 11:43 | harness-groom | DH-77 | completed | 16m | 6.37M | 6.03M | 0.34M | 104k | $5.93 |
| e9c1889e | 2026-11-04 11:59 | harness-adjudicate | DH-77 | completed | 1m | 0.26M | 0.22M | 0.04M | 3k | $0.41 |
| 1f09e899 | 2026-11-04 12:01 | harness-task | DH-77 | completed | 1h 53m | 16.86M | 16.35M | 0.51M | 181k | $10.72 |
| 3efcd608 | 2026-11-04 13:57 | harness-groom | DH-78 | completed | 19m | 6.88M | 6.50M | 0.38M | 111k | $6.44 |
| 7bded505 | 2026-11-04 13:57 | harness-groom | DH-68 | completed | 18m | 7.16M | 6.80M | 0.36M | 97k | $6.11 |
| cc9de0aa | 2026-11-04 14:16 | harness-adjudicate | DH-68 | completed | 1m | 0.20M | 0.15M | 0.04M | 2k | $0.39 |
| 6dd29f10 | 2026-11-04 14:17 | harness-adjudicate | DH-78 | completed | 1m | 0.15M | 0.13M | 0.02M | 3k | $0.23 |
| d3e6ece3 | 2026-11-04 14:22 | harness-task | DH-68 | completed | 2h 07m | 14.74M | 14.17M | 0.57M | 128k | $9.30 |
| 7bf7b9cb | 2026-11-04 14:27 | harness-groom | DH-79 | completed | 20m | 4.91M | 4.55M | 0.36M | 130k | $6.30 |
| 93cf95d4 | 2026-11-04 14:43 | harness-groom | DH-8 | completed | 51m | 10.78M | 10.37M | 0.41M | 104k | $7.34 |
| c5f96600 | 2026-11-04 14:48 | harness-adjudicate | DH-79 | completed | 2m | 0.15M | 0.13M | 0.02M | 3k | $0.20 |
| ac2408d2 | 2026-11-04 15:09 | harness-groom | DH-71 | completed | 20m | 5.34M | 5.04M | 0.30M | 83k | $4.93 |
| 222f064d | 2026-11-04 15:09 | harness-groom | DH-74 | completed | 24m | 7.00M | 6.66M | 0.34M | 92k | $5.75 |
| c8ec76df | 2026-11-04 15:09 | harness-groom | DH-28 | completed | 19m | 5.69M | 5.37M | 0.32M | 91k | $5.39 |
| 18c1d83c | 2026-11-04 15:09 | harness-groom | DH-51 | completed | 26m | 9.45M | 9.03M | 0.42M | 117k | $7.40 |
| 6aba5c8c | 2026-11-04 15:30 | harness-adjudicate | DH-71 | completed | 2m | 0.19M | 0.17M | 0.02M | 2k | $0.23 |
| 00db63e1 | 2026-11-04 15:30 | harness-adjudicate | DH-28 | completed | 2m | 0.18M | 0.16M | 0.02M | 2k | $0.19 |
| 44015912 | 2026-11-04 15:30 | harness-groom | DH-19 | completed | 15m | 6.09M | 5.80M | 0.29M | 80k | $5.00 |
| e58b7272 | 2026-11-04 15:30 | harness-groom | DH-53 | completed | 29m | 9.70M | 9.26M | 0.44M | 131k | $7.91 |
| 052a7902 | 2026-11-04 15:34 | harness-adjudicate | DH-74 | completed | 2m | 0.23M | 0.21M | 0.02M | 4k | $0.27 |
| 5040f500 | 2026-11-04 15:34 | harness-groom | DH-18 | completed | 19m | 5.77M | 5.42M | 0.35M | 93k | $5.65 |
| 127132fb | 2026-11-04 15:34 | harness-adjudicate | DH-8 | completed | 1m | 0.24M | 0.21M | 0.02M | 4k | $0.30 |
| 444cf178 | 2026-11-04 15:34 | harness-groom | DH-27 | completed | 25m | 8.61M | 8.21M | 0.40M | 111k | $6.98 |
| a6616294 | 2026-11-04 15:36 | harness-adjudicate | DH-51 | completed | 1m | 0.34M | 0.31M | 0.03M | 5k | $0.36 |
| d47e1bc5 | 2026-11-04 15:45 | harness-adjudicate | DH-19 | completed | 1m | 0.15M | 0.13M | 0.02M | 3k | $0.25 |
| de882274 | 2026-11-04 15:46 | harness-groom | DH-23 | completed | 24m | 7.89M | 7.55M | 0.34M | 94k | $6.00 |
| 4ace95ca | 2026-11-04 15:54 | harness-adjudicate | DH-18 | completed | 2m | 0.19M | 0.17M | 0.02M | 4k | $0.25 |
| f4d65f2b | 2026-11-04 15:54 | harness-groom | DH-41 | completed | 57m | 14.23M | 13.76M | 0.47M | 134k | $9.06 |
| 8cadf5a6 | 2026-11-04 16:01 | harness-adjudicate | DH-27 | completed | 5m | 0.65M | 0.61M | 0.04M | 10k | $0.63 |
| d66c806a | 2026-11-04 16:01 | harness-groom | DH-57 | completed | 16m | 4.73M | 4.47M | 0.26M | 55k | $3.96 |
| 83e987b1 | 2026-11-04 16:01 | harness-adjudicate | DH-53 | completed | 3m | 0.24M | 0.22M | 0.02M | 3k | $0.28 |
| 27ec4650 | 2026-11-04 16:01 | harness-groom | DH-72 | completed | 18m | 6.36M | 6.01M | 0.35M | 88k | $5.64 |
| 83ac12cf | 2026-11-04 16:11 | harness-groom | DH-44 | completed | 20m | 5.49M | 5.12M | 0.37M | 95k | $5.81 |
| fb16d4e1 | 2026-11-04 16:11 | harness-adjudicate | DH-23 | completed | 1m | 0.17M | 0.16M | 0.02M | 2k | $0.20 |
| 3f4e7142 | 2026-11-04 16:18 | harness-adjudicate | DH-57 | completed | 1m | 0.18M | 0.16M | 0.02M | 2k | $0.21 |
| c09b7236 | 2026-11-04 16:18 | harness-groom | DH-45 | completed | 13m | 3.59M | 3.43M | 0.16M | 46k | $2.81 |
| 047fd8e0 | 2026-11-04 16:20 | harness-adjudicate | DH-72 | completed | 2m | 0.26M | 0.24M | 0.02M | 3k | $0.22 |
| fe40f932 | 2026-11-04 16:20 | harness-groom | DH-16 | completed | 22m | 9.01M | 8.66M | 0.35M | 99k | $6.41 |
| e6eb56ed | 2026-11-04 16:31 | harness-adjudicate | DH-44 | completed | 1m | 0.15M | 0.13M | 0.02M | 3k | $0.23 |
| c55e97b3 | 2026-11-04 17:07 | harness-adjudicate | DH-41 | completed | 1m | 0.29M | 0.27M | 0.03M | 5k | $0.34 |
| f1848c4c | 2026-11-04 17:07 | harness-groom | DH-81 | completed | 11m | 4.78M | 4.51M | 0.27M | 63k | $4.17 |
| 14d9eed2 | 2026-11-04 17:19 | harness-adjudicate | DH-81 | completed | 1m | 0.20M | 0.18M | 0.02M | 2k | $0.25 |
| 58de2712 | 2026-11-04 17:19 | harness-groom | DH-22 | completed | 21m | 10.42M | 10.09M | 0.34M | 88k | $6.36 |
| b40c2a6f | 2026-11-04 17:19 | harness-groom | DH-21 | completed | 14m | 4.59M | 4.30M | 0.29M | 83k | $4.78 |
| dbf569f9 | 2026-11-04 17:19 | harness-groom | DH-47 | completed | 15m | 5.90M | 5.60M | 0.30M | 83k | $5.09 |
| e6fafcf5 | 2026-11-04 17:33 | harness-adjudicate | DH-21 | completed | 2m | 0.29M | 0.26M | 0.03M | 6k | $0.37 |
| 33349abd | 2026-11-04 17:33 | harness-groom | DH-17 | completed | 7m | 1.68M | 1.52M | 0.16M | 39k | $2.25 |
| 1a225534 | 2026-11-04 17:34 | harness-adjudicate | DH-47 | completed | 1m | 0.27M | 0.25M | 0.02M | 3k | $0.28 |
| 0626c054 | 2026-11-04 17:35 | harness-groom | DH-43 | completed | 19m | 6.28M | 5.95M | 0.33M | 100k | $5.75 |
| b1245526 | 2026-11-04 17:40 | harness-adjudicate | DH-22 | completed | 1m | 0.15M | 0.13M | 0.02M | 2k | $0.22 |
| 7fbb4924 | 2026-11-04 17:40 | harness-groom | DH-55 | completed | 25m | 9.75M | 9.34M | 0.41M | 126k | $7.55 |
| eeae89c0 | 2026-11-04 17:41 | harness-adjudicate | DH-17 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | $0.17 |
| d1c1e734 | 2026-11-04 17:41 | harness-groom | DH-50 | completed | 19m | 7.39M | 7.03M | 0.36M | 106k | $6.30 |
| 40d5d03b | 2026-11-04 17:55 | harness-groom | DH-43 | completed | 14m | 4.75M | 4.48M | 0.27M | 76k | $4.47 |
| ecddf2c7 | 2026-11-04 18:03 | harness-adjudicate | DH-50 | completed | 1m | 0.23M | 0.21M | 0.02M | 4k | $0.31 |
| cdd8be0c | 2026-11-04 18:06 | harness-adjudicate | DH-55 | completed | 2m | 0.50M | 0.47M | 0.03M | 6k | $0.43 |
| 93f4668f | 2026-11-04 18:06 | harness-groom | DH-56 | completed | 23m | 7.68M | 7.24M | 0.44M | 145k | $7.77 |
| cd05284a | 2026-11-04 18:06 | harness-groom | DH-62 | completed | 20m | 7.08M | 6.70M | 0.38M | 117k | $6.65 |
| d0a93f50 | 2026-11-04 18:09 | harness-adjudicate | DH-43 | completed | 1m | 0.19M | 0.17M | 0.02M | 3k | $0.28 |
| 9d024bdd | 2026-11-04 18:27 | harness-adjudicate | DH-62 | completed | 1m | 0.36M | 0.33M | 0.03M | 6k | $0.39 |
| a19767b8 | 2026-11-04 18:30 | harness-adjudicate | DH-56 | completed | 1m | 0.36M | 0.33M | 0.03M | 6k | $0.40 |
| c10e1f0f | 2026-11-04 18:33 | harness-groom | DH-80 | completed | 16m | 5.90M | 5.58M | 0.32M | 88k | $5.33 |
| 0e667a4f | 2026-11-04 18:33 | harness-groom | DH-85 | completed | 16m | 7.10M | 6.75M | 0.35M | 94k | $5.97 |
| 6faf0012 | 2026-11-04 18:33 | harness-groom | DH-82 | completed | 9m | 3.02M | 2.78M | 0.23M | 54k | $3.39 |
| 29e51d36 | 2026-11-04 18:33 | harness-groom | DH-86 | completed | 11m | 4.06M | 3.81M | 0.25M | 61k | $3.90 |
| c34daa90 | 2026-11-04 18:42 | harness-adjudicate | DH-82 | failed | 1m | 0.20M | 0.19M | 0.02M | 3k | $0.22 |
| c015ebaf | 2026-11-04 18:42 | harness-groom | DH-87 | completed | 12m | 4.31M | 4.07M | 0.24M | 52k | $3.67 |
| 2cbf6542 | 2026-11-04 18:44 | harness-groom | DH-68 | completed | 11m | 4.24M | 4.02M | 0.22M | 55k | $3.57 |
| af6c5e81 | 2026-11-04 18:44 | harness-adjudicate | DH-82 | completed | 1m | 0.11M | 0.10M | 0.02M | 1k | $0.15 |
| d8115b97 | 2026-11-04 18:44 | harness-adjudicate | DH-86 | completed | 1m | 0.18M | 0.17M | 0.02M | 3k | $0.22 |
| bfabc802 | 2026-11-04 18:50 | harness-adjudicate | DH-85 | completed | 1m | 0.20M | 0.17M | 0.02M | 3k | $0.27 |
| f736b594 | 2026-11-04 18:50 | harness-adjudicate | DH-80 | completed | 1m | 0.22M | 0.19M | 0.02M | 4k | $0.30 |
| c2c35e21 | 2026-11-04 18:54 | harness-adjudicate | DH-87 | completed | 1m | 0.14M | 0.13M | 0.02M | 2k | $0.18 |
| 8eeab27a | 2026-11-04 18:54 | harness-groom | DH-89 | completed | 6m | 2.09M | 1.95M | 0.14M | 31k | $2.03 |
| 5f228c53 | 2026-11-04 18:54 | harness-groom | DH-90 | completed | 20m | 4.74M | 4.41M | 0.33M | 112k | $5.65 |
| d78faf4d | 2026-11-04 18:55 | harness-adjudicate | DH-68 | completed | 1m | 0.13M | 0.12M | 0.01M | 1k | $0.13 |
| e1e00cf8 | 2026-11-04 19:14 | harness-adjudicate | DH-90 | completed | 1m | 0.15M | 0.13M | 0.02M | 4k | $0.25 |
| 3c7a4502 | 2026-11-04 19:16 | harness-groom | DH-83 | completed | 11m | 3.67M | 3.41M | 0.26M | 70k | $4.05 |
| d55ecd18 | 2026-11-04 19:27 | harness-adjudicate | DH-83 | completed | 1m | 0.19M | 0.17M | 0.02M | 3k | $0.26 |
| 84da2c83 | 2026-11-04 22:31 | harness-groom | DH-68 | completed | 9m | 4.88M | 4.58M | 0.31M | 50k | $4.31 |
| 22d19583 | 2026-11-04 22:40 | harness-adjudicate | DH-68 | completed | 1m | 0.18M | 0.14M | 0.04M | 2k | $0.38 |
| 756f2143 | 2026-11-04 22:43 | harness-groom | DH-68 | completed | 4m | 2.14M | 2.02M | 0.12M | 23k | $1.80 |
| 9f352363 | 2026-11-04 22:48 | harness-task | DH-68 | completed | 15m | 3.12M | 2.86M | 0.25M | 35k | $2.96 |
| 737be2ad | 2026-11-04 23:38 | harness-groom | DH-70 | completed | 31m | 12.15M | 11.61M | 0.54M | 160k | $9.74 |
| cc16c63e | 2026-11-04 23:38 | harness-task | DH-8 | completed | 59m | 11.11M | 10.71M | 0.39M | 111k | $7.25 |
| c053700a | 2026-11-05 00:10 | harness-adjudicate | DH-70 | completed | 2m | 0.20M | 0.16M | 0.05M | 4k | $0.48 |
| 6d951e42 | 2026-11-05 00:16 | harness-groom | DH-70 | completed | 13m | 6.15M | 5.80M | 0.35M | 67k | $5.18 |
| 9aed7ea0 | 2026-11-05 00:16 | harness-groom | DH-91 | completed | 13m | 5.58M | 5.28M | 0.30M | 79k | $4.96 |
| cf0fb3fb | 2026-11-05 00:29 | harness-adjudicate | DH-70 | completed | 1m | 0.15M | 0.13M | 0.02M | 2k | $0.20 |
| 745e4148 | 2026-11-05 00:30 | harness-adjudicate | DH-91 | completed | 1m | 0.15M | 0.13M | 0.02M | 2k | $0.20 |
| 5fd435e7 | 2026-11-05 00:45 | harness-groom | DH-75 | completed | 9m | 1.92M | 1.68M | 0.24M | 38k | $1.75 |
| 059960ff | 2026-11-05 00:45 | harness-task | DH-70 | completed | 15m | 2.70M | 2.51M | 0.19M | 28k | $1.55 |
| 0cac7791 | 2026-11-05 00:56 | harness-adjudicate | DH-75 | completed | 2m | 0.11M | 0.08M | 0.03M | 2k | – |
| 0a48d7d4 | 2026-11-05 01:09 | harness-groom | DH-92 | completed | 7m | 2.34M | 2.11M | 0.23M | 24k | $1.45 |
| fa67d8ea | 2026-11-05 01:09 | harness-task | DH-91 | completed | 26m | 4.17M | 3.91M | 0.26M | 48k | $2.71 |
| b9a39051 | 2026-11-05 01:16 | harness-adjudicate | DH-92 | completed | 1m | 0.17M | 0.13M | 0.03M | 2k | – |
| 2395d0ed | 2026-11-05 01:43 | harness-task | DH-92 | completed | 13m | 2.13M | 1.98M | 0.15M | 21k | $1.20 |
| 6ce21524 | 2026-11-05 02:06 | harness-task | DH-78 | completed | 1h 06m | 12.66M | 12.10M | 0.56M | 108k | $6.43 |
| c170db27 | 2026-11-05 03:14 | harness-groom | DH-78 | completed | 7m | 2.04M | 1.72M | 0.32M | 23k | $1.54 |
| 967be0a9 | 2026-11-05 03:21 | harness-adjudicate | DH-78 | completed | 2m | 0.29M | 0.24M | 0.04M | 3k | – |
| 7ac0223e | 2026-11-05 03:24 | harness-task | DH-78 | completed | 21m | 2.41M | 2.20M | 0.21M | 21k | $1.33 |
| 4a5421a6 | 2026-11-05 03:53 | harness-groom | DH-93 | completed | 9m | 2.87M | 2.66M | 0.21M | 28k | $1.67 |
| 3114b5e3 | 2026-11-05 04:03 | harness-adjudicate | DH-93 | completed | 1m | 0.13M | 0.10M | 0.03M | 2k | – |
| 5870e191 | 2026-11-05 04:05 | harness-task | DH-93 | completed | 18m | 0.94M | 0.82M | 0.12M | 12k | $0.60 |
| a038432d | 2026-11-05 04:35 | harness-task | DH-79 | completed | 51m | 8.38M | 8.06M | 0.32M | 90k | $4.90 |
| ff9cb009 | 2026-11-05 05:34 | harness-task | DH-90 | completed | 46m | 3.34M | 3.11M | 0.23M | 44k | $2.25 |
| 3a2fc241 | 2026-11-05 06:21 | harness-groom | DH-88 | completed | 10m | 1.77M | 1.63M | 0.14M | 29k | $1.52 |
| 36b07e4c | 2026-11-05 06:33 | harness-task | DH-88 | completed | 35m | 2.83M | 2.65M | 0.18M | 32k | $1.55 |
| 7837e8e3 | 2026-11-05 07:17 | harness-task | DH-66 | completed | 32m | 9.17M | 8.82M | 0.35M | 75k | $4.87 |
| 2b0f4256 | 2026-11-05 07:46 | harness-groom | DH-94 | completed | 8m | 1.93M | 1.75M | 0.18M | 25k | $1.48 |
| 1db5dbf8 | 2026-11-05 07:54 | harness-task | DH-71 | completed | 24m | 3.53M | 3.29M | 0.24M | 45k | $2.42 |
| 3cc3f45e | 2026-11-05 07:56 | harness-groom | DH-95 | completed | 19m | 7.33M | 6.92M | 0.41M | 78k | $4.15 |
| 419d69d7 | 2026-11-05 07:56 | harness-groom | DH-39 | cancelled | 56m | – | – | – | – | – |
| 3986a795 | 2026-11-05 07:59 | harness-groom | DH-39 | completed | 9m | 2.87M | 2.69M | 0.19M | 24k | $1.52 |
| 307010b1 | 2026-11-05 08:16 | harness-adjudicate | DH-95 | completed | 2m | 0.15M | 0.11M | 0.04M | 2k | – |
| b1f35163 | 2026-11-05 08:21 | harness-task | DH-39 | completed | 1h 22m | 11.47M | 10.88M | 0.59M | 102k | $5.93 |
| da26983a | 2026-11-05 08:21 | harness-task | DH-89 | completed | 20m | 1.51M | 1.35M | 0.16M | 21k | $1.11 |
| d44005d8 | 2026-11-05 08:51 | harness-groom | DH-95 | cancelled | 14m | – | – | – | – | – |
| 9483fb32 | 2026-11-05 08:53 | harness-groom | DH-96 | completed | 16m | 3.21M | 2.88M | 0.33M | 54k | $2.71 |
| fcda171f | 2026-11-05 09:06 | harness-groom | DH-95 | completed | 19m | 5.32M | 4.81M | 0.51M | 83k | $3.96 |
| 9755c423 | 2026-11-05 09:09 | harness-adjudicate | DH-96 | completed | 2m | 0.21M | 0.16M | 0.04M | 3k | – |
| 53f37c12 | 2026-11-05 09:14 | harness-groom | DH-22 | completed | 14m | 5.72M | 5.48M | 0.24M | 50k | $3.11 |
| 6e7f54f5 | 2026-11-05 09:26 | harness-adjudicate | DH-95 | completed | 3m | 0.34M | 0.29M | 0.05M | 4k | – |
| 737fc0e8 | 2026-11-05 09:30 | harness-adjudicate | DH-95 | completed | 2m | 0.16M | 0.12M | 0.04M | 2k | – |
| 151dbb0f | 2026-11-05 09:33 | harness-groom | DH-98 | completed | 14m | 5.48M | 5.15M | 0.33M | 59k | $3.37 |
| 96bf9766 | 2026-11-05 09:33 | harness-groom | DH-95 | completed | 13m | 4.38M | 4.05M | 0.32M | 33k | $2.29 |
| fc1e1ef7 | 2026-11-05 09:43 | harness-adjudicate | DH-39 | completed | 2m | 0.20M | 0.16M | 0.04M | 2k | – |
| 178ba765 | 2026-11-05 09:46 | harness-task | DH-94 | completed | 25m | 3.15M | 2.92M | 0.23M | 34k | $2.06 |
| 9b52f581 | 2026-11-05 09:47 | harness-adjudicate | DH-95 | completed | 2m | 0.20M | 0.16M | 0.05M | 2k | – |
| 8acc299a | 2026-11-05 09:50 | harness-groom | DH-98 | completed | 16m | 5.03M | 4.71M | 0.32M | 59k | $3.17 |
| dbad5be8 | 2026-11-05 09:51 | harness-groom | DH-99 | completed | 17m | 4.39M | 4.11M | 0.28M | 54k | $2.82 |
| e0647b21 | 2026-11-05 09:54 | harness-groom | DH-100 | completed | 12m | 2.73M | 2.50M | 0.23M | 42k | $2.18 |
| 1bfe9937 | 2026-11-05 10:07 | harness-adjudicate | DH-100 | completed | 3m | 0.32M | 0.26M | 0.06M | 3k | – |
| 08c5c545 | 2026-11-05 10:08 | harness-adjudicate | DH-98 | completed | 2m | 0.27M | 0.23M | 0.04M | 3k | – |
| 54a2add6 | 2026-11-05 10:09 | harness-groom | DH-99 | completed | 9m | 2.56M | 2.32M | 0.24M | 37k | $1.93 |
| 43a9f920 | 2026-11-05 10:09 | harness-groom | DH-101 | completed | 10m | 2.41M | 2.11M | 0.31M | 39k | $1.73 |
| 10d9b3f7 | 2026-11-05 10:18 | harness-adjudicate | DH-99 | completed | 1m | 0.22M | 0.19M | 0.04M | 2k | – |
| c2ea4d98 | 2026-11-05 10:21 | harness-adjudicate | DH-101 | completed | 2m | 0.26M | 0.21M | 0.04M | 3k | – |
| 803f135d | 2026-11-05 10:21 | harness-task | DH-95 | completed | 24m | 2.36M | 2.12M | 0.24M | 36k | $1.91 |
| 924ddad0 | 2026-11-05 10:22 | harness-task | DH-100 | completed | 36m | 4.36M | 4.12M | 0.23M | 53k | $2.77 |
| 51956dc3 | 2026-11-05 10:59 | harness-task | DH-22 | completed | 28m | 8.25M | 7.94M | 0.31M | 58k | $4.08 |
| accbeab5 | 2026-11-05 11:05 | harness-task | DH-96 | completed | 59m | 7.99M | 7.62M | 0.37M | 107k | $5.11 |
| 2f8a673b | 2026-11-05 11:47 | harness-adjudicate | DH-22 | completed | 1m | 0.15M | 0.11M | 0.04M | 2k | – |
| 99d58411 | 2026-11-05 12:04 | harness-adjudicate | DH-96 | completed | 1m | 0.16M | 0.10M | 0.06M | 2k | – |
| 31470611 | 2026-11-05 12:20 | harness-task | DH-98 | completed | 1h 04m | 32.40M | 31.77M | 0.63M | 360k | $28.04 |
| 72a3be1e | 2026-11-05 12:20 | harness-task | DH-19 | failed | 46m | – | – | – | – | $6.14 |
| 731e99bb | 2026-11-05 13:07 | harness-groom | DH-19 | completed | 22m | – | – | – | – | $13.00 |
| d51c0289 | 2026-11-05 13:25 | harness-task | DH-53 | failed | 2h 15m | – | – | – | – | $16.86 |
| 528ccf83 | 2026-11-05 13:26 | harness-task | DH-57 | failed | 58m | 7.16M | 6.88M | 0.28M | 111k | $7.62 |
| 7e41ac14 | 2026-11-05 13:29 | harness-adjudicate | DH-19 | completed | 6m | 4.21M | 4.13M | 0.08M | 40k | $3.48 |
| d32cb4c0 | 2026-11-05 13:52 | harness-task | DH-19 | completed | 1h 33m | – | – | – | – | $5.85 |
| 89e0565a | 2026-11-05 13:54 | harness-groom | DH-102 | completed | 45m | – | – | – | – | $15.64 |
| e0e96810 | 2026-11-05 13:54 | harness-groom | DH-29 | completed | 52m | – | – | – | – | $20.83 |
| 07ad52e1 | 2026-11-05 14:28 | harness-groom | DH-103 | completed | 44m | – | – | – | – | $13.80 |
| aed28745 | 2026-11-05 14:41 | harness-adjudicate | DH-102 | completed | 9m | 0.67M | 0.62M | 0.05M | 17k | $0.97 |
| 29abd1eb | 2026-11-05 14:49 | harness-adjudicate | DH-29 | completed | 9m | 1.67M | 1.59M | 0.07M | 33k | $1.99 |
| ac1a3af0 | 2026-11-05 14:54 | harness-task | DH-102 | completed | 1h 18m | – | – | – | – | $20.70 |
| 681c05b3 | 2026-11-05 15:14 | harness-adjudicate | DH-103 | completed | 7m | 1.76M | 1.69M | 0.07M | 41k | $2.24 |
| b7300fac | 2026-11-05 15:23 | harness-groom | DH-103 | completed | 23m | – | – | – | – | $12.70 |
| 235f11c6 | 2026-11-05 15:46 | harness-adjudicate | DH-103 | completed | 5m | 1.61M | 1.54M | 0.07M | 38k | $2.09 |
| 6361e2be | 2026-11-05 15:54 | harness-task | DH-103 | completed | 1h 10m | – | – | – | – | $13.88 |
| 20eae541 | 2026-11-05 15:54 | harness-task | DH-46 | completed | 34m | 3.87M | 3.66M | 0.21M | 91k | $5.16 |
| 88926e75 | 2026-11-05 16:13 | harness-adjudicate | DH-102 | completed | 5m | 1.29M | 1.23M | 0.05M | 17k | $1.29 |
| 23fe2c48 | 2026-11-05 16:33 | harness-groom | DH-32 | completed | 34m | – | – | – | – | $18.32 |
| bfc0bc07 | 2026-11-05 16:33 | harness-groom | DH-104 | completed | 33m | – | – | – | – | $19.85 |
| 89a19252 | 2026-11-05 16:33 | harness-groom | DH-105 | completed | 27m | – | – | – | – | $12.65 |
| 0ae0dfe6 | 2026-11-05 16:37 | harness-groom | DH-106 | completed | 49m | – | – | – | – | $22.82 |
| f1c30cdb | 2026-11-05 16:44 | harness-groom | DH-107 | completed | 18m | – | – | – | – | $9.67 |
| a9802a6a | 2026-11-05 17:03 | harness-adjudicate | DH-107 | completed | 2m | 0.63M | 0.59M | 0.05M | 14k | $0.88 |
| e90e40ba | 2026-11-05 17:07 | harness-groom | DH-108 | completed | 26m | – | – | – | – | $12.81 |
| 25be08c0 | 2026-11-05 17:09 | harness-adjudicate | DH-32 | completed | 16m | 4.79M | 4.69M | 0.11M | 66k | $4.55 |
| c339af90 | 2026-11-05 17:10 | harness-adjudicate | DH-104 | completed | 14m | 4.17M | 4.04M | 0.13M | 77k | $4.58 |
| 272f67f4 | 2026-11-05 17:10 | harness-adjudicate | DH-105 | completed | 8m | 1.85M | 1.78M | 0.07M | 31k | $2.01 |
| 455072bb | 2026-11-05 17:11 | harness-groom | DH-109 | failed | 1m | – | – | – | – | – |
| 9b04775a | 2026-11-05 17:12 | harness-groom | DH-7 | completed | 23m | – | – | – | – | $13.42 |
| 929213ac | 2026-11-05 17:12 | harness-groom | DH-25 | completed | 44m | – | – | – | – | $24.53 |
| 1a417cbb | 2026-11-05 17:12 | harness-task | DH-44 | cancelled | 1h 33m | – | – | – | – | – |
| ed113445 | 2026-11-05 17:13 | harness-task | DH-41 | failed | 1h 31m | 38.45M | 37.69M | 0.75M | 331k | $30.89 |
| a96282ec | 2026-11-05 17:14 | harness-groom | DH-110 | completed | 41m | – | – | – | – | $29.77 |
| f0ef3e33 | 2026-11-05 17:18 | harness-groom | DH-111 | completed | 37m | – | – | – | – | $24.99 |
| 6ec3b51b | 2026-11-05 17:29 | harness-adjudicate | DH-106 | completed | 8m | 5.28M | 5.19M | 0.09M | 64k | $4.65 |
| 4b61e94f | 2026-11-05 17:34 | harness-groom | DH-109 | completed | 23m | – | – | – | – | $14.78 |
| 837d1e1d | 2026-11-05 17:56 | harness-adjudicate | DH-110 | completed | 11m | 3.66M | 3.55M | 0.10M | 46k | $3.46 |
| 01920032 | 2026-11-05 17:57 | harness-adjudicate | DH-111 | completed | 12m | 4.08M | 3.99M | 0.10M | 63k | $4.06 |
| 12666f74 | 2026-11-05 17:57 | harness-adjudicate | DH-7 | completed | 7m | 1.20M | 1.15M | 0.05M | 21k | $1.36 |
| f51aa7dd | 2026-11-05 17:58 | harness-adjudicate | DH-25 | completed | 38m | 2.10M | 2.01M | 0.08M | 50k | $2.67 |
| 949f6ac6 | 2026-11-05 17:58 | harness-groom | DH-112 | completed | 22m | – | – | – | – | $14.14 |
| 34dcc120 | 2026-11-05 17:59 | harness-adjudicate | DH-108 | completed | 8m | 0.88M | 0.82M | 0.06M | 45k | $1.83 |
| 17894042 | 2026-11-05 17:59 | harness-adjudicate | DH-109 | completed | 7m | 1.20M | 1.13M | 0.07M | 35k | $1.79 |
| 88bf588b | 2026-11-05 18:08 | harness-groom | DH-113 | cancelled | 2m | – | – | – | – | – |
| ecb56501 | 2026-11-05 18:15 | harness-groom | DH-59 | failed | 29m | – | – | – | – | $18.08 |
| c8f5d15c | 2026-11-05 18:15 | harness-groom | DH-113 | failed | 29m | – | – | – | – | $11.72 |
| c8fcbe3f | 2026-11-05 18:21 | harness-adjudicate | DH-112 | completed | 3m | 0.95M | 0.89M | 0.06M | 16k | $1.15 |
| 08e7fd95 | 2026-11-05 18:25 | harness-task | DH-112 | cancelled | 20m | – | – | – | – | – |
| 759dec50 | 2026-11-05 18:26 | harness-task | DH-23 | failed | 19m | 4.84M | 4.65M | 0.19M | 144k | $6.87 |
| c6cd6678 | 2026-11-05 18:55 | harness-task | DH-112 | failed | 1h 47m | 6.73M | 6.27M | 0.46M | 53k | $3.29 |
| 555a0ed8 | 2026-11-05 18:55 | harness-task | DH-23 | completed | 1h 08m | 8.59M | 8.24M | 0.35M | 85k | $5.04 |
| 65deed28 | 2026-11-05 18:55 | harness-task | DH-44 | failed | 2h 40m | 31.09M | 29.80M | 1.30M | 190k | $16.52 |
| b7c51cab | 2026-11-05 18:56 | harness-task | DH-41 | completed | 2h 17m | 33.05M | 32.36M | 0.69M | 180k | $13.29 |
| 354d6df8 | 2026-11-05 20:32 | harness-groom | DH-115 | completed | 17m | 2.67M | 2.33M | 0.34M | 30k | $1.90 |
| 15124499 | 2026-11-05 21:03 | harness-adjudicate | DH-112 | completed | 0m | – | – | – | – | – |
| 68a97cca | 2026-11-05 21:14 | harness-adjudicate | DH-41 | completed | 1m | 0.15M | 0.09M | 0.06M | 1k | – |
| 3883aa67 | 2026-11-05 21:30 | harness-adjudicate | DH-115 | completed | 2m | 0.18M | 0.14M | 0.04M | 1k | – |
| 674a8454 | 2026-11-05 21:40 | harness-adjudicate | DH-44 | completed | 2m | 0.21M | 0.15M | 0.05M | 3k | – |
| deed2f76 | 2026-11-05 21:43 | harness-adjudicate | DH-44 | completed | 1m | 0.16M | 0.11M | 0.05M | 1k | – |
| 9c3497d8 | 2026-11-05 21:48 | harness-selftest | (no task) | completed | 14m | – | – | – | – | – |
| c43e10bf | 2026-11-05 22:04 | harness-task | DH-7 | completed | 1h 08m | 9.28M | 8.91M | 0.38M | 53k | $4.49 |
| 3875423d | 2026-11-05 22:04 | harness-task | DH-25 | failed | 2h 42m | 29.44M | 28.96M | 0.47M | 161k | $12.22 |
| b13ae2c5 | 2026-11-05 22:04 | harness-task | DH-32 | failed | 0m | – | – | – | – | – |
| e3d7ab96 | 2026-11-05 22:04 | harness-task | DH-43 | failed | 3h 43m | 28.54M | 27.74M | 0.80M | 223k | $12.35 |
| 9355eeb8 | 2026-11-05 22:05 | harness-task | DH-32 | failed | 2h 39m | 40.98M | 40.10M | 0.88M | 188k | $14.19 |
| d480cf51 | 2026-11-05 23:58 | harness-groom | DH-121 | completed | 19m | 4.59M | 4.24M | 0.36M | 43k | $2.82 |
| 6929dc30 | 2026-11-06 00:03 | harness-groom | DH-116 | completed | 34m | 11.53M | 10.80M | 0.73M | 369k | $1.55 |
| 121ec0cd | 2026-11-06 00:19 | harness-adjudicate | DH-121 | completed | 2m | 0.14M | 0.09M | 0.05M | 2k | – |
| 88f96a49 | 2026-11-06 00:24 | harness-task | DH-121 | cancelled | 1h 52m | – | – | – | – | – |
| adb1c24d | 2026-11-06 00:38 | harness-adjudicate | DH-116 | completed | 3m | 0.19M | 0.14M | 0.06M | 3k | – |
| b417f851 | 2026-11-06 00:39 | harness-groom | DH-118 | completed | 41m | 9.55M | 8.76M | 0.78M | 407k | $1.37 |
| 5495b752 | 2026-11-06 00:45 | harness-adjudicate | DH-32 | completed | 3m | 0.24M | 0.18M | 0.06M | 4k | – |
| af2f1ac3 | 2026-11-06 00:49 | harness-task | DH-25 | cancelled | 1h 27m | – | – | – | – | – |
| de9f99a1 | 2026-11-06 00:50 | harness-adjudicate | DH-32 | completed | 4m | 0.19M | 0.14M | 0.06M | 4k | – |
| a3490bc5 | 2026-11-06 01:02 | harness-task | DH-32 | cancelled | 1h 14m | – | – | – | – | – |
| fd7f1e14 | 2026-11-06 01:21 | harness-adjudicate | DH-118 | completed | 3m | 0.18M | 0.13M | 0.05M | 3k | – |
| 5749f299 | 2026-11-06 01:27 | harness-groom | DH-120 | completed | 44m | 18.21M | 17.46M | 0.75M | 448k | $1.85 |
| 87d2ffa7 | 2026-11-06 01:50 | harness-adjudicate | DH-43 | completed | 3m | 0.25M | 0.19M | 0.06M | 4k | – |
| 38ae1ba0 | 2026-11-06 01:55 | harness-task | DH-107 | cancelled | 20m | – | – | – | – | – |
| 5710f06e | 2026-11-06 02:16 | harness-task | DH-121 | failed | 3h 53m | 17.36M | 16.82M | 0.54M | 234k | $1.36 |
| 46b479b6 | 2026-11-06 02:17 | harness-task | DH-32 | failed | 3h 18m | 11.86M | 11.41M | 0.45M | 204k | $1.14 |
| 01bafefa | 2026-11-06 02:17 | harness-adjudicate | DH-120 | completed | 3m | 0.19M | 0.14M | 0.05M | 4k | – |
| 2f82f946 | 2026-11-06 02:18 | harness-task | DH-25 | failed | 3h 58m | 22.85M | 22.14M | 0.71M | 277k | $2.15 |
| 1f89c51d | 2026-11-06 02:18 | harness-task | DH-107 | cancelled | 4h 48m | – | – | – | – | – |
| d31e9483 | 2026-11-06 02:23 | harness-groom | DH-119 | completed | 43m | 10.34M | 9.55M | 0.79M | 410k | $1.41 |
| 5ffbc842 | 2026-11-06 03:11 | harness-adjudicate | DH-119 | completed | 6m | 0.37M | 0.30M | 0.07M | 5k | – |
| 461a8198 | 2026-11-06 03:21 | harness-groom | DH-117 | failed | 49m | 8.19M | 7.48M | 0.71M | 414k | $1.19 |
| 5bdd697a | 2026-11-06 04:16 | harness-groom | DH-117 | completed | 50m | 6.87M | 6.19M | 0.69M | 390k | $1.12 |
| 57ff061e | 2026-11-06 05:10 | harness-adjudicate | DH-117 | completed | 4m | 0.20M | 0.16M | 0.05M | 4k | – |
| f6caad54 | 2026-11-06 05:18 | harness-groom | DH-52 | completed | 32m | 12.28M | 11.72M | 0.57M | 350k | $1.42 |
| 86f2033a | 2026-11-06 05:52 | harness-adjudicate | DH-52 | completed | 3m | 0.27M | 0.18M | 0.09M | 4k | – |
| 62ed4ffa | 2026-11-06 05:56 | harness-groom | DH-14 | completed | 47m | 24.90M | 23.97M | 0.92M | 548k | $2.54 |
| 9e4c8252 | 2026-11-06 06:17 | harness-task | DH-25 | cancelled | 49m | – | – | – | – | – |
| 5f1a3c85 | 2026-11-06 06:44 | harness-adjudicate | DH-14 | completed | 2m | 0.20M | 0.14M | 0.06M | 4k | – |
| a04730d5 | 2026-11-06 06:47 | harness-groom | DH-59 | failed | 47m | 25.22M | 24.29M | 0.93M | 540k | $2.59 |
| 1aaa62ae | 2026-11-06 07:08 | harness-groom | DH-124 | completed | 24m | 6.70M | 6.24M | 0.46M | 290k | $0.96 |
| 52969124 | 2026-11-06 07:32 | harness-adjudicate | DH-124 | completed | 2m | 0.23M | 0.19M | 0.04M | 2k | – |
| 663497f7 | 2026-11-06 07:35 | harness-task | DH-124 | completed | 50m | 6.60M | 6.07M | 0.53M | 190k | $0.69 |
| 05d6d43e | 2026-11-06 07:35 | harness-adjudicate | DH-59 | completed | 2m | 0.34M | 0.30M | 0.05M | 4k | – |
| fd4451da | 2026-11-06 07:39 | harness-groom | DH-59 | failed | 38m | 19.11M | 18.21M | 0.89M | 460k | $2.06 |
| d6face5b | 2026-11-06 08:26 | harness-adjudicate | DH-124 | completed | 3m | 0.20M | 0.15M | 0.04M | 2k | – |
| c710392a | 2026-11-06 09:01 | harness-task | DH-121 | failed | 1h 23m | 26.09M | 25.24M | 0.85M | 284k | $2.07 |
| f08dbc09 | 2026-11-06 09:02 | harness-task | DH-32 | failed | 1h 24m | 30.63M | 29.60M | 1.02M | 328k | $2.38 |
| 43c24267 | 2026-11-06 09:02 | harness-task | DH-25 | failed | 3h 33m | 20.27M | 19.80M | 0.47M | 233k | $1.73 |
| b6237705 | 2026-11-06 10:26 | harness-adjudicate | DH-121 | completed | 3m | 0.18M | 0.13M | 0.05M | 3k | – |
| 3ca000a7 | 2026-11-06 10:30 | harness-adjudicate | DH-32 | completed | 5m | 0.39M | 0.32M | 0.07M | 6k | – |
| eb882897 | 2026-11-06 10:32 | harness-task | DH-107 | completed | 1h 56m | 6.18M | 5.64M | 0.54M | 205k | $0.75 |
| b36581a7 | 2026-11-06 10:32 | harness-groom | DH-133 | failed | 56m | 16.09M | 15.14M | 0.95M | 543k | $2.05 |
| 2ed85b73 | 2026-11-06 10:37 | harness-adjudicate | DH-32 | completed | 1m | – | – | – | – | – |
| 5f6d1077 | 2026-11-06 10:38 | harness-task | DH-32 | failed | 2h 15m | 22.63M | 21.85M | 0.79M | 309k | $2.02 |
| bdf4a808 | 2026-11-06 10:47 | harness-selftest | (no task) | cancelled | 10m | – | – | – | – | – |
| 6e1e6c29 | 2026-11-06 11:34 | harness-adjudicate | DH-133 | completed | 6m | 0.28M | 0.23M | 0.05M | 5k | – |
| 5c5abca9 | 2026-11-06 11:35 | harness-groom | DH-134 | completed | 33m | 7.67M | 7.17M | 0.49M | 249k | $0.96 |
| c0a4cc23 | 2026-11-06 11:46 | harness-groom | DH-133 | failed | 53m | 14.21M | 13.33M | 0.88M | 567k | $2.01 |
| 3b341ca3 | 2026-11-06 12:10 | harness-adjudicate | DH-134 | completed | 3m | 0.22M | 0.17M | 0.05M | 3k | – |
| 10b8e244 | 2026-11-06 12:31 | harness-task | DH-134 | completed | 1h 17m | 13.79M | 13.16M | 0.63M | 294k | $1.44 |
| bf108575 | 2026-11-06 12:39 | harness-groom | DH-136 | completed | 29m | 8.72M | 8.12M | 0.60M | 315k | $1.12 |
| 51e898c4 | 2026-11-06 12:40 | harness-task | DH-14 | cancelled | 4h 07m | – | – | – | – | – |
| 9c54a981 | 2026-11-06 12:41 | harness-adjudicate | DH-133 | completed | 3m | 0.16M | 0.11M | 0.04M | 4k | – |
| eb80f4d1 | 2026-11-06 12:45 | harness-groom | DH-133 | failed | 39m | 11.39M | 10.70M | 0.69M | 441k | $1.44 |
| 84e93ac0 | 2026-11-06 12:55 | harness-adjudicate | DH-32 | completed | 2m | 0.18M | 0.13M | 0.05M | 3k | – |
| c5d7c7a4 | 2026-11-06 13:09 | harness-adjudicate | DH-136 | completed | 3m | 0.19M | 0.17M | 0.03M | 3k | – |
| c34a1296 | 2026-11-06 13:10 | harness-adjudicate | DH-32 | completed | 2m | 0.12M | 0.08M | 0.04M | 2k | – |
| 1408ca8d | 2026-11-06 13:16 | harness-task | DH-32 | completed | 2h 34m | 14.59M | 14.00M | 0.59M | 160k | $1.03 |
| 373be352 | 2026-11-06 13:16 | harness-task | DH-136 | failed | 2h 15m | 5.43M | 5.11M | 0.31M | 170k | $0.54 |
| 8fbd368c | 2026-11-06 13:28 | harness-adjudicate | DH-133 | completed | 4m | 0.25M | 0.21M | 0.04M | 4k | – |
| 81ecafb8 | 2026-11-06 13:51 | harness-adjudicate | DH-134 | completed | 2m | – | – | – | – | – |
| 70330fa4 | 2026-11-06 14:37 | harness-task | DH-133 | completed | 2h 08m | 19.11M | 18.49M | 0.62M | 274k | $1.65 |
| 2c555b70 | 2026-11-06 15:34 | harness-task | DH-136 | failed | 1h 52m | 8.74M | 8.17M | 0.57M | 205k | $0.73 |
| 11dbee93 | 2026-11-06 15:46 | harness-groom | DH-139 | completed | 42m | 11.80M | 11.10M | 0.70M | 352k | $1.25 |
| 9dca5333 | 2026-11-06 15:54 | harness-adjudicate | DH-32 | completed | 4m | 0.20M | 0.14M | 0.05M | 2k | – |
| 11a8d959 | 2026-11-06 16:33 | harness-adjudicate | DH-139 | completed | 5m | 0.27M | 0.23M | 0.05M | 4k | – |
| 06b79347 | 2026-11-06 16:33 | harness-task | DH-32 | completed | 1h 17m | 6.50M | 5.97M | 0.53M | 151k | $0.56 |
| 69c69cf9 | 2026-11-06 16:47 | harness-adjudicate | DH-133 | completed | 4m | 0.18M | 0.15M | 0.03M | 2k | – |
| d108ae85 | 2026-11-06 16:58 | harness-adjudicate | DH-14 | completed | 6m | 0.23M | 0.18M | 0.05M | 4k | – |
| d845cf6b | 2026-11-06 16:59 | harness-task | DH-47 | failed | 3h 00m | 35.82M | 35.04M | 0.79M | 355k | $2.89 |
| cad02230 | 2026-11-06 16:59 | harness-task | DH-139 | failed | 3h 42m | 28.35M | 27.69M | 0.66M | 280k | $1.97 |
| f132c8dd | 2026-11-06 16:59 | harness-groom | DH-142 | failed | 59m | 20.28M | 19.44M | 0.83M | 502k | $2.21 |
| ab28b745 | 2026-11-06 16:59 | harness-groom | DH-138 | failed | 48m | 16.12M | 15.33M | 0.80M | 446k | $1.90 |
| 498d1ad3 | 2026-11-06 17:29 | harness-adjudicate | DH-136 | completed | 2m | 0.12M | 0.08M | 0.04M | 2k | – |
| f2dd0287 | 2026-11-06 17:49 | harness-adjudicate | DH-138 | completed | 2m | 0.21M | 0.16M | 0.05M | 3k | – |
| 42651a97 | 2026-11-06 17:53 | harness-adjudicate | DH-32 | completed | 2m | 0.13M | 0.08M | 0.05M | 2k | – |
| fe51bb57 | 2026-11-06 17:53 | harness-groom | DH-138 | completed | 44m | 17.08M | 16.28M | 0.80M | 420k | $1.85 |
| 7997979b | 2026-11-06 18:00 | harness-adjudicate | DH-142 | completed | 4m | 0.32M | 0.25M | 0.07M | 4k | – |
| 7facce4d | 2026-11-06 18:03 | harness-task | DH-32 | cancelled | 2h 43m | – | – | – | – | – |
| fa5544f6 | 2026-11-06 18:06 | harness-groom | DH-142 | failed | 53m | 12.75M | 11.85M | 0.90M | 526k | $1.77 |
| eddf3edb | 2026-11-06 18:13 | harness-groom | DH-145 | failed | 56m | 15.13M | 14.26M | 0.87M | 465k | $1.74 |
| 52abfb73 | 2026-11-06 18:19 | harness-groom | DH-25 | failed | 1h 04m | 19.90M | 18.72M | 1.18M | 666k | $2.70 |
| 6b217521 | 2026-11-06 18:20 | harness-task | DH-29 | cancelled | 2h 26m | – | – | – | – | – |
| 11ab2688 | 2026-11-06 18:20 | harness-groom | DH-143 | completed | 49m | 12.84M | 12.17M | 0.67M | 366k | $1.50 |
| 3b63dcfe | 2026-11-06 18:21 | harness-groom | DH-126 | failed | 52m | 10.86M | 10.07M | 0.78M | 456k | $1.45 |
| 9585dcea | 2026-11-06 18:41 | harness-adjudicate | DH-138 | completed | 7m | 0.26M | 0.20M | 0.07M | 4k | – |
| 466c3b8a | 2026-11-06 18:52 | harness-groom | DH-146 | failed | 49m | 11.56M | 10.79M | 0.77M | 408k | $1.52 |
| 5623e66f | 2026-11-06 18:55 | harness-task | DH-138 | cancelled | 1h 51m | – | – | – | – | – |
| 5f0f1595 | 2026-11-06 19:04 | harness-adjudicate | DH-142 | completed | 5m | 0.34M | 0.27M | 0.06M | 5k | – |
| 2a48fd70 | 2026-11-06 19:12 | harness-adjudicate | DH-145 | completed | 4m | 0.33M | 0.30M | 0.03M | 5k | – |
| 1595f3c5 | 2026-11-06 19:13 | harness-groom | DH-142 | failed | 1h 06m | 16.50M | 15.54M | 0.96M | 592k | $2.11 |
| 170154d6 | 2026-11-06 19:14 | harness-adjudicate | DH-143 | completed | 4m | 0.23M | 0.19M | 0.04M | 4k | – |
| 8e7e5984 | 2026-11-06 19:15 | harness-groom | DH-147 | completed | 1h 09m | 26.57M | 25.74M | 0.84M | 463k | $2.49 |
| 8da81d46 | 2026-11-06 19:29 | harness-adjudicate | DH-126 | completed | 8m | 0.33M | 0.29M | 0.05M | 5k | – |
| e9b756e5 | 2026-11-06 19:47 | harness-groom | DH-126 | cancelled | 1h 00m | – | – | – | – | – |
| f259f1a0 | 2026-11-06 19:50 | harness-adjudicate | DH-146 | completed | 5m | 0.20M | 0.16M | 0.04M | 3k | – |
| c7501817 | 2026-11-06 19:58 | harness-groom | DH-146 | cancelled | 49m | – | – | – | – | – |
| adb7e16a | 2026-11-06 20:00 | harness-adjudicate | DH-47 | completed | 2m | 0.15M | 0.11M | 0.04M | 2k | – |
| da70ac4b | 2026-11-06 20:12 | harness-task | DH-143 | cancelled | 34m | – | – | – | – | – |
| d81efc67 | 2026-11-06 21:50 | harness-adjudicate | DH-147 | completed | 2m | 0.20M | 0.15M | 0.05M | 4k | – |
| 47a1350b | 2026-11-06 21:50 | harness-groom | DH-152 | failed | 45m | 11.56M | 10.59M | 0.97M | 564k | $1.78 |
| 1c4c193e | 2026-11-06 21:50 | harness-task | DH-143 | completed | 31m | 9.68M | 9.15M | 0.53M | 226k | $1.05 |
| d9032dc2 | 2026-11-06 21:51 | harness-task | DH-138 | failed | 1h 22m | 16.42M | 15.61M | 0.81M | 224k | $1.41 |
| 640569cc | 2026-11-06 21:53 | harness-adjudicate | DH-139 | completed | 1m | 0.12M | 0.08M | 0.04M | 2k | – |
| 9e0fdb28 | 2026-11-06 21:56 | harness-task | DH-47 | cancelled | 8m | – | – | – | – | – |
| 9c5090b3 | 2026-11-06 22:05 | harness-task | DH-47 | completed | 26m | 5.49M | 5.06M | 0.43M | 128k | $0.54 |
| 0a36634c | 2026-11-06 22:33 | harness-adjudicate | DH-47 | completed | 1m | – | – | – | – | – |
| 49ca1d17 | 2026-11-06 22:35 | harness-task | DH-147 | failed | 1h 57m | 47.97M | 47.04M | 0.93M | 441k | $3.85 |
| 5b75e3c1 | 2026-11-06 22:35 | harness-task | DH-145 | failed | 2h 27m | 27.51M | 26.67M | 0.84M | 350k | $2.41 |
| 3a3ca44e | 2026-11-06 22:35 | harness-task | DH-29 | failed | 2h 59m | 37.78M | 36.76M | 1.02M | 412k | $3.07 |
| 76885aa4 | 2026-11-06 22:36 | harness-groom | DH-151 | failed | 38m | 11.91M | 11.04M | 0.86M | 428k | $1.49 |
| 90c6272d | 2026-11-06 22:36 | harness-groom | DH-153 | completed | 31m | 10.97M | 10.39M | 0.59M | 342k | $1.39 |
| 8fb20d37 | 2026-11-06 22:36 | harness-groom | DH-126 | completed | 25m | 8.21M | 7.68M | 0.52M | 276k | $1.07 |
| ed90e253 | 2026-11-06 22:36 | harness-groom | DH-146 | failed | 1h 12m | 38.68M | 37.81M | 0.87M | 557k | $3.31 |
| eaa571d7 | 2026-11-06 22:38 | harness-task | DH-32 | failed | 3h 57m | 26.51M | 25.10M | 1.42M | 319k | $2.70 |
| 0eb0d18e | 2026-11-06 22:38 | harness-adjudicate | DH-152 | completed | 3m | 0.21M | 0.16M | 0.05M | 5k | – |
| 93f62b45 | 2026-11-06 22:44 | harness-groom | DH-152 | failed | 40m | 10.05M | 9.35M | 0.70M | 450k | $1.53 |
| 7f09857e | 2026-11-06 23:02 | harness-adjudicate | DH-126 | completed | 3m | 0.25M | 0.20M | 0.05M | 4k | – |
| c3651d9f | 2026-11-06 23:08 | harness-task | DH-126 | completed | 1h 32m | 2.55M | 2.26M | 0.30M | 136k | $0.40 |
| 6e17f7dd | 2026-11-06 23:08 | harness-adjudicate | DH-153 | completed | 3m | 0.30M | 0.25M | 0.05M | 4k | – |
| 441090b1 | 2026-11-06 23:13 | harness-groom | DH-154 | failed | 1h 01m | 24.13M | 23.13M | 0.99M | 661k | $2.81 |
| b729391e | 2026-11-06 23:14 | harness-adjudicate | DH-138 | completed | 2m | 0.28M | 0.23M | 0.05M | 3k | – |
| 0abdb2de | 2026-11-06 23:15 | harness-adjudicate | DH-151 | completed | 3m | 0.27M | 0.21M | 0.05M | 4k | – |
| f90781cf | 2026-11-06 23:29 | harness-adjudicate | DH-152 | completed | 5m | 0.14M | 0.11M | 0.03M | 3k | – |
| 1399ee08 | 2026-11-06 23:40 | harness-task | DH-152 | failed | 2h 38m | 31.79M | 30.27M | 1.52M | 478k | $3.54 |
| 6a2ad0f3 | 2026-11-07 00:16 | harness-adjudicate | DH-154 | completed | 3m | 0.29M | 0.26M | 0.03M | 6k | – |
| b21677dc | 2026-11-07 00:21 | harness-groom | DH-154 | failed | 56m | 21.91M | 20.90M | 1.01M | 645k | $2.53 |
| 77173490 | 2026-11-07 00:33 | harness-groom | DH-155 | completed | 35m | 9.35M | 8.57M | 0.77M | 411k | $1.33 |
| e371aff0 | 2026-11-07 00:44 | harness-adjudicate | DH-147 | completed | 4m | 0.23M | 0.17M | 0.06M | 4k | – |
| d6adf769 | 2026-11-07 00:53 | harness-task | DH-147 | completed | 1h 25m | 14.86M | 14.16M | 0.71M | 250k | $1.43 |
| be79a183 | 2026-11-07 01:07 | harness-adjudicate | DH-145 | completed | 3m | 0.21M | 0.18M | 0.03M | 3k | – |
| e50ff760 | 2026-11-07 01:08 | harness-groom | DH-156 | completed | 51m | 18.79M | 17.91M | 0.88M | 539k | $2.26 |
| 7176d3b1 | 2026-11-07 01:10 | harness-adjudicate | DH-155 | completed | 2m | 0.14M | 0.09M | 0.05M | 3k | – |
| 4d313c80 | 2026-11-07 01:24 | harness-adjudicate | DH-154 | completed | 4m | 0.28M | 0.22M | 0.06M | 4k | – |
| 2fb0c162 | 2026-11-07 01:30 | harness-groom | DH-159 | completed | 39m | 9.62M | 8.91M | 0.72M | 370k | $1.22 |
| 2ad70b66 | 2026-11-07 01:31 | harness-groom | DH-157 | failed | 44m | 14.29M | 13.40M | 0.90M | 517k | $1.69 |
| 4831151c | 2026-11-07 01:31 | harness-groom | DH-158 | completed | 33m | 15.00M | 14.38M | 0.63M | 359k | $1.49 |
| fac89c56 | 2026-11-07 01:35 | harness-adjudicate | DH-154 | completed | 3m | 0.20M | 0.14M | 0.06M | 4k | – |
| 934bd82f | 2026-11-07 01:59 | harness-groom | DH-166 | failed | 21m | 11.07M | 10.74M | 0.34M | 244k | $1.32 |
| ae9eed22 | 2026-11-07 02:00 | harness-groom | DH-166 | completed | 33m | 9.97M | 9.34M | 0.64M | 394k | $1.49 |
| c2d58998 | 2026-11-07 02:35 | harness-adjudicate | DH-166 | completed | 3m | 0.30M | 0.26M | 0.04M | 4k | – |
| d0107397 | 2026-11-07 02:36 | harness-adjudicate | DH-147 | completed | 2m | 0.12M | 0.10M | 0.02M | 3k | – |
| 449b7252 | 2026-11-07 02:36 | harness-adjudicate | DH-32 | completed | 2m | 0.24M | 0.20M | 0.04M | 4k | – |
| 2a4928ea | 2026-11-07 02:36 | harness-adjudicate | DH-29 | completed | 3m | 0.51M | 0.45M | 0.06M | 6k | – |
| 3c07d3fd | 2026-11-07 02:37 | harness-adjudicate | DH-156 | completed | 3m | 0.25M | 0.20M | 0.05M | 4k | – |
| 699f43c6 | 2026-11-07 02:37 | harness-adjudicate | DH-158 | completed | 3m | 0.25M | 0.21M | 0.04M | 4k | – |
| 6314f167 | 2026-11-07 02:37 | harness-adjudicate | DH-159 | completed | 3m | 0.25M | 0.19M | 0.06M | 5k | – |
| 567d7f8d | 2026-11-07 02:38 | harness-adjudicate | DH-152 | completed | 3m | 0.15M | 0.11M | 0.04M | 3k | – |
| 2ce4a28a | 2026-11-07 02:57 | harness-task | DH-147 | completed | 2h 03m | 15.39M | 14.75M | 0.64M | 228k | $1.30 |
| 285d11c1 | 2026-11-07 02:57 | harness-task | DH-32 | failed | 2h 13m | 16.83M | 16.00M | 0.82M | 270k | $1.41 |
| 14587a7b | 2026-11-07 02:57 | harness-task | DH-29 | failed | 2h 09m | 12.32M | 11.53M | 0.79M | 272k | $1.26 |
| c3bde873 | 2026-11-07 02:57 | harness-task | DH-152 | failed | 2h 21m | 11.37M | 10.66M | 0.71M | 235k | $1.05 |
| 6f2652f9 | 2026-11-07 02:58 | harness-groom | DH-168 | failed | 42m | 19.17M | 18.35M | 0.83M | 441k | $2.01 |
| c4d480fc | 2026-11-07 02:58 | harness-adjudicate | DH-157 | completed | 2m | 0.21M | 0.17M | 0.03M | 4k | – |
| 953d8f41 | 2026-11-07 03:09 | harness-task | DH-155 | completed | 1h 10m | 21.24M | 20.46M | 0.78M | 336k | $2.02 |
| 1b57e569 | 2026-11-07 03:09 | harness-task | DH-156 | cancelled | 2h 51m | – | – | – | – | – |
| 3753fd6f | 2026-11-07 03:09 | harness-task | DH-151 | failed | 2h 20m | 13.45M | 12.58M | 0.87M | 295k | $1.64 |
| e5129f7b | 2026-11-07 03:10 | harness-groom | DH-169 | completed | 39m | 11.01M | 10.21M | 0.80M | 445k | $1.66 |
| 72bdf3ed | 2026-11-07 03:48 | harness-adjudicate | DH-168 | completed | 3m | 0.30M | 0.26M | 0.04M | 5k | – |
| ee3b4c34 | 2026-11-07 03:52 | harness-adjudicate | DH-169 | completed | 2m | 0.16M | 0.13M | 0.03M | 3k | – |
| 4dc05504 | 2026-11-07 04:01 | harness-task | DH-169 | completed | 2h 11m | 7.46M | 6.99M | 0.47M | 215k | $0.83 |
| 5828dafb | 2026-11-07 04:21 | harness-adjudicate | DH-155 | completed | 2m | 0.17M | 0.12M | 0.05M | 4k | – |
| cd380a8b | 2026-11-07 04:33 | harness-task | DH-159 | completed | 1h 13m | 18.79M | 18.02M | 0.77M | 381k | $2.08 |
| 4b02cf4f | 2026-11-07 05:02 | harness-adjudicate | DH-147 | completed | 1m | 0.12M | 0.08M | 0.04M | 2k | – |
| 264781a9 | 2026-11-07 05:09 | harness-adjudicate | DH-29 | completed | 3m | 0.21M | 0.17M | 0.05M | 5k | – |
| 84d4b49b | 2026-11-07 05:17 | harness-adjudicate | DH-32 | completed | 3m | 0.23M | 0.17M | 0.05M | 4k | – |
| ec759085 | 2026-11-07 05:28 | harness-adjudicate | DH-152 | completed | 2m | 0.32M | 0.26M | 0.07M | 3k | – |
| b1daa8ea | 2026-11-07 05:28 | harness-task | DH-32 | failed | 2h 11m | 34.55M | 33.57M | 0.99M | 309k | $2.59 |
| 27c62850 | 2026-11-07 05:28 | harness-task | DH-29 | failed | 1h 24m | 12.68M | 12.00M | 0.68M | 212k | $1.14 |
| 57c4040e | 2026-11-07 05:29 | harness-task | DH-168 | completed | 1h 37m | 25.99M | 25.20M | 0.79M | 338k | $2.32 |
| 1f2af3b7 | 2026-11-07 05:33 | harness-adjudicate | DH-151 | completed | 2m | 0.22M | 0.17M | 0.05M | 3k | – |
| 20218b66 | 2026-11-07 05:52 | harness-adjudicate | DH-159 | completed | 2m | 0.18M | 0.14M | 0.03M | 2k | – |
| 381e21da | 2026-11-07 06:13 | harness-adjudicate | DH-169 | completed | 2m | 0.11M | 0.09M | 0.02M | 2k | – |
| d6f3b06f | 2026-11-07 06:14 | harness-adjudicate | DH-156 | completed | 3m | 0.17M | 0.14M | 0.03M | 3k | – |
| c458087f | 2026-11-07 06:30 | harness-task | DH-156 | cancelled | 51m | – | – | – | – | – |
| f6fa9e8d | 2026-11-07 06:36 | harness-task | DH-158 | completed | 1h 25m | 15.27M | 14.59M | 0.67M | 298k | $1.51 |
| 93158ca7 | 2026-11-07 06:37 | harness-task | DH-157 | failed | 1h 54m | 37.48M | 36.38M | 1.10M | 434k | $2.76 |
| e2807671 | 2026-11-07 06:37 | harness-task | DH-154 | completed | 2h 44m | 48.01M | 47.03M | 0.98M | 453k | $3.67 |
| 9c343c16 | 2026-11-07 06:55 | harness-adjudicate | DH-29 | completed | 2m | 0.24M | 0.21M | 0.03M | 3k | – |
| 69043c13 | 2026-11-07 06:58 | harness-groom | DH-163 | completed | 33m | 15.53M | 14.70M | 0.83M | 373k | $1.59 |
| b7f623ee | 2026-11-07 06:58 | harness-groom | DH-160 | failed | 52m | 21.26M | 20.29M | 0.98M | 623k | $2.53 |
| 25f92558 | 2026-11-07 07:05 | harness-task | DH-29 | cancelled | 17m | – | – | – | – | – |
| 92792456 | 2026-11-07 07:09 | harness-adjudicate | DH-168 | completed | 2m | 0.17M | 0.12M | 0.05M | 2k | – |
| 80499ca5 | 2026-11-07 07:23 | harness-task | DH-29 | completed | 1h 42m | 18.49M | 17.79M | 0.70M | 272k | $1.75 |
| 3c641ac1 | 2026-11-07 07:25 | harness-task | DH-156 | failed | 1h 30m | 18.36M | 17.55M | 0.81M | 281k | $1.69 |
| a7c5e231 | 2026-11-07 07:34 | harness-adjudicate | DH-163 | completed | 2m | 0.24M | 0.20M | 0.04M | 3k | – |
| 49dafc26 | 2026-11-07 07:51 | harness-task | DH-163 | cancelled | 3h 33m | – | – | – | – | – |
| f432376b | 2026-11-07 07:51 | harness-adjudicate | DH-32 | completed | 3m | 0.23M | 0.19M | 0.04M | 4k | – |
| 6a4818f8 | 2026-11-07 07:53 | harness-groom | DH-162 | completed | 30m | 14.80M | 14.23M | 0.57M | 299k | $1.26 |
| 757727c8 | 2026-11-07 07:53 | harness-groom | DH-167 | completed | 33m | 13.15M | 12.51M | 0.65M | 392k | $1.55 |
| 1486957d | 2026-11-07 08:13 | harness-task | DH-32 | completed | 1h 26m | 15.26M | 14.60M | 0.65M | 220k | $1.30 |
| 5d8b212c | 2026-11-07 08:13 | harness-adjudicate | DH-158 | completed | 2m | 0.27M | 0.23M | 0.04M | 4k | – |
| 8967adac | 2026-11-07 08:27 | harness-adjudicate | DH-162 | completed | 2m | 0.17M | 0.12M | 0.05M | 3k | – |
| f1b1425a | 2026-11-07 08:29 | harness-adjudicate | DH-167 | completed | 2m | 0.26M | 0.21M | 0.05M | 3k | – |
| d79de19b | 2026-11-07 08:40 | harness-adjudicate | DH-157 | completed | 3m | 0.37M | 0.31M | 0.06M | 5k | – |
| c7b1fdb9 | 2026-11-07 08:40 | harness-task | DH-162 | failed | 1h 50m | 17.24M | 16.60M | 0.63M | 258k | $1.58 |
| ad108ee9 | 2026-11-07 08:51 | harness-groom | DH-170 | failed | 35m | 13.30M | 12.52M | 0.78M | 408k | $1.42 |
| 3fefd8d5 | 2026-11-07 08:58 | harness-adjudicate | DH-156 | completed | 3m | 0.36M | 0.31M | 0.05M | 6k | – |
| 3f309d58 | 2026-11-07 09:05 | harness-task | DH-156 | completed | 1h 08m | 5.91M | 5.47M | 0.44M | 147k | $0.48 |
| 5b4643b7 | 2026-11-07 09:08 | harness-adjudicate | DH-29 | completed | 1m | 0.12M | 0.09M | 0.03M | 2k | – |
| 0b8da14e | 2026-11-07 09:25 | harness-adjudicate | DH-154 | completed | 2m | 0.14M | 0.09M | 0.05M | 2k | – |
| f8e7373b | 2026-11-07 09:40 | harness-adjudicate | DH-170 | completed | 2m | 0.30M | 0.25M | 0.05M | 4k | – |
| cb9275e7 | 2026-11-07 09:43 | harness-adjudicate | DH-32 | completed | 2m | 0.28M | 0.24M | 0.04M | 3k | – |
| e813fe7f | 2026-11-07 09:52 | harness-adjudicate | DH-170 | completed | 2m | 0.29M | 0.24M | 0.06M | 3k | – |
| c43d53ac | 2026-11-07 09:53 | harness-adjudicate | DH-32 | completed | 2m | 0.19M | 0.13M | 0.06M | 2k | – |
| f039ef87 | 2026-11-07 10:06 | harness-task | DH-170 | completed | 1h 20m | 9.42M | 8.91M | 0.52M | 217k | $1.06 |
| 41826000 | 2026-11-07 10:15 | harness-adjudicate | DH-156 | completed | 1m | 0.14M | 0.10M | 0.03M | 2k | – |
| 136118c5 | 2026-11-07 10:15 | harness-task | DH-166 | failed | 2h 03m | 29.12M | 28.30M | 0.82M | 313k | $2.38 |
| ad9a4b28 | 2026-11-07 10:16 | harness-groom | DH-160 | failed | 1h 01m | 36.85M | 35.73M | 1.12M | 697k | $3.45 |
| e06ba5e9 | 2026-11-07 10:16 | harness-task | DH-153 | failed | 3h 22m | 33.82M | 33.21M | 0.61M | 324k | $2.74 |
| e3301652 | 2026-11-07 10:35 | harness-adjudicate | DH-162 | completed | 2m | 0.25M | 0.18M | 0.06M | 4k | – |
| e31fca23 | 2026-11-07 10:37 | harness-groom | DH-171 | completed | 53m | 24.86M | 23.85M | 1.00M | 618k | $2.70 |
| 6a6fe440 | 2026-11-07 11:08 | harness-groom | DH-172 | failed | 42m | 14.16M | 13.33M | 0.83M | 426k | $1.53 |
| 2570f785 | 2026-11-07 11:17 | harness-task | DH-55 | failed | 3h 42m | 38.05M | 37.25M | 0.80M | 453k | $3.50 |
| 5f0bce29 | 2026-11-07 11:23 | harness-task | DH-162 | failed | 2h 32m | 14.38M | 13.65M | 0.73M | 332k | $1.63 |
| f1de5b68 | 2026-11-07 11:29 | harness-adjudicate | DH-163 | completed | 3m | 0.37M | 0.28M | 0.09M | 4k | – |
| e03eb40a | 2026-11-07 11:39 | harness-groom | DH-173 | failed | 45m | 23.54M | 22.59M | 0.96M | 560k | $2.60 |
| eaf2b9f9 | 2026-11-07 11:39 | harness-groom | DH-174 | failed | 48m | 26.93M | 25.95M | 0.98M | 564k | $2.67 |
| 81099085 | 2026-11-07 11:40 | harness-groom | DH-175 | completed | 28m | 13.13M | 12.62M | 0.52M | 319k | $1.44 |
| a7b8b9cd | 2026-11-07 11:44 | harness-task | DH-163 | completed | 2h 28m | 13.05M | 12.53M | 0.52M | 207k | $1.14 |
| 8bd244b2 | 2026-11-07 11:59 | harness-adjudicate | DH-172 | completed | 4m | 0.44M | 0.37M | 0.06M | 5k | – |
| aa5ed5dd | 2026-11-07 12:16 | harness-adjudicate | DH-172 | completed | 2m | 0.20M | 0.14M | 0.06M | 4k | – |
| 26f72295 | 2026-11-07 12:16 | harness-adjudicate | DH-175 | completed | 2m | 0.18M | 0.16M | 0.03M | 3k | – |
| 583f8ccb | 2026-11-07 12:32 | harness-adjudicate | DH-173 | completed | 3m | 0.18M | 0.13M | 0.05M | 4k | – |
| 8053bf33 | 2026-11-07 12:32 | harness-adjudicate | DH-166 | completed | 3m | 0.17M | 0.12M | 0.05M | 2k | – |
| 4aa80477 | 2026-11-07 12:42 | harness-adjudicate | DH-174 | completed | 4m | 0.41M | 0.35M | 0.06M | 5k | – |
| f2a4fbc2 | 2026-11-07 13:00 | harness-groom | DH-177 | failed | 38m | 13.74M | 12.93M | 0.81M | 439k | $1.63 |
| 4e182748 | 2026-11-07 13:03 | harness-groom | DH-178 | failed | 59m | 17.96M | 16.96M | 1.00M | 688k | $2.11 |
| 2b2d1400 | 2026-11-07 13:22 | harness-groom | DH-179 | completed | 27m | 6.64M | 6.11M | 0.52M | 271k | $0.99 |
| 1f7e921a | 2026-11-07 13:41 | harness-groom | DH-180 | failed | 1h 00m | 20.11M | 19.07M | 1.04M | 609k | $2.40 |
| 292e761c | 2026-11-07 13:45 | harness-task | DH-166 | completed | 2h 53m | 36.10M | 35.35M | 0.75M | 355k | $2.92 |
| bf21535e | 2026-11-07 13:45 | harness-task | DH-153 | failed | 2h 21m | 28.86M | 27.89M | 0.97M | 323k | $2.29 |
| 8a43d2ab | 2026-11-07 13:45 | harness-adjudicate | DH-177 | completed | 3m | 0.24M | 0.18M | 0.06M | 4k | – |
| 8d6f102d | 2026-11-07 14:00 | harness-adjudicate | DH-179 | completed | 3m | 0.21M | 0.16M | 0.05M | 3k | – |
| 24017ab6 | 2026-11-07 14:00 | harness-adjudicate | DH-162 | completed | 3m | 0.23M | 0.18M | 0.05M | 3k | – |
| 0010e180 | 2026-11-07 14:06 | harness-adjudicate | DH-178 | completed | 3m | 0.34M | 0.29M | 0.04M | 5k | – |
| 5391236e | 2026-11-07 14:19 | harness-task | DH-162 | completed | 2h 34m | 21.04M | 20.38M | 0.65M | 271k | $1.76 |
| 0734bd64 | 2026-11-07 14:31 | harness-groom | DH-178 | failed | 53m | 18.26M | 17.24M | 1.02M | 663k | $2.27 |
| c0f85255 | 2026-11-07 14:47 | harness-adjudicate | DH-180 | completed | 4m | 0.39M | 0.32M | 0.07M | 7k | – |
| 9b30618a | 2026-11-07 15:05 | harness-groom | DH-183 | failed | 56m | 17.07M | 16.16M | 0.91M | 487k | $1.92 |
| b348d469 | 2026-11-07 15:05 | harness-groom | DH-181 | failed | 46m | 13.94M | 13.15M | 0.79M | 442k | $1.62 |
| bbdd5c22 | 2026-11-07 15:05 | harness-groom | DH-182 | completed | 1h 04m | 7.22M | 6.51M | 0.71M | 388k | $0.93 |
| 47422310 | 2026-11-07 15:05 | harness-task | DH-55 | failed | 2h 19m | 10.76M | 10.32M | 0.45M | 202k | $1.05 |
| 576ef965 | 2026-11-07 15:24 | harness-groom | DH-185 | failed | 1h 05m | 16.84M | 15.92M | 0.92M | 701k | $2.53 |
| 1c3c13e6 | 2026-11-07 15:29 | harness-adjudicate | DH-178 | completed | 4m | 0.41M | 0.33M | 0.08M | 7k | – |
| bd169b7b | 2026-11-07 16:12 | harness-adjudicate | DH-153 | completed | 4m | 0.27M | 0.23M | 0.04M | 4k | – |
| 0111a8a2 | 2026-11-07 16:19 | harness-adjudicate | DH-181 | completed | 3m | 0.35M | 0.28M | 0.07M | 5k | – |
| 0a6a6926 | 2026-11-07 16:19 | harness-adjudicate | DH-183 | completed | 3m | 0.35M | 0.30M | 0.05M | 5k | – |
| df9ce903 | 2026-11-07 16:19 | harness-adjudicate | DH-182 | completed | 3m | 0.22M | 0.19M | 0.03M | 4k | – |
| 4b7f3bae | 2026-11-07 16:35 | harness-groom | DH-187 | completed | 28m | 8.14M | 7.51M | 0.62M | 314k | $1.13 |
| 43c8c27d | 2026-11-07 16:46 | harness-adjudicate | DH-166 | completed | 2m | 0.17M | 0.12M | 0.05M | 3k | – |
| f7ebb295 | 2026-11-07 16:56 | harness-task | DH-166 | completed | 1h 23m | 12.40M | 11.79M | 0.62M | 236k | $1.29 |
| 96b73fb1 | 2026-11-07 16:56 | harness-adjudicate | DH-162 | completed | 4m | 0.37M | 0.31M | 0.05M | 3k | – |
| 190810ac | 2026-11-07 17:09 | harness-adjudicate | DH-187 | completed | 3m | 0.26M | 0.22M | 0.04M | 4k | – |
| 2741d48d | 2026-11-07 17:09 | harness-adjudicate | DH-185 | completed | 3m | 0.32M | 0.26M | 0.06M | 5k | – |
| bb842c78 | 2026-11-07 17:14 | harness-task | DH-162 | failed | 1h 22m | 13.08M | 12.41M | 0.68M | 208k | $0.98 |
| 4a0e1510 | 2026-11-07 17:29 | harness-groom | DH-185 | failed | 47m | 14.18M | 13.28M | 0.91M | 526k | $1.79 |
| b8c213e2 | 2026-11-07 17:34 | harness-task | DH-55 | failed | 27m | 7.83M | 7.46M | 0.38M | 169k | $0.77 |
| 41e02c07 | 2026-11-07 17:51 | harness-groom | DH-191 | completed | 43m | 19.99M | 19.13M | 0.85M | 484k | $2.14 |
| 922918ac | 2026-11-07 18:18 | harness-adjudicate | DH-185 | completed | 2m | 0.31M | 0.26M | 0.05M | 5k | – |
| 73e517da | 2026-11-07 18:20 | harness-adjudicate | DH-166 | completed | 1m | 0.18M | 0.15M | 0.03M | 2k | – |
| 8cfea453 | 2026-11-07 18:23 | harness-groom | DH-192 | failed | 49m | 21.45M | 20.47M | 0.98M | 546k | $2.26 |
| cf2b6216 | 2026-11-07 18:38 | harness-adjudicate | DH-162 | completed | 2m | 0.19M | 0.15M | 0.04M | 3k | – |
| ecc9760e | 2026-11-07 18:44 | harness-groom | DH-28 | completed | 29m | 11.95M | 11.23M | 0.72M | 350k | $1.34 |
| 72217b1e | 2026-11-07 18:44 | harness-groom | DH-24 | failed | 45m | 21.40M | 20.29M | 1.12M | 523k | $2.35 |
| 58d0b28c | 2026-11-07 19:22 | harness-groom | DH-34 | completed | 35m | 20.28M | 19.46M | 0.82M | 427k | $2.04 |
| 952c7e8e | 2026-11-07 19:22 | harness-groom | DH-11 | completed | 55m | 16.69M | 15.54M | 1.15M | 735k | $2.34 |
| 38b90ba7 | 2026-11-07 19:22 | harness-groom | DH-197 | failed | 20m | 11.59M | 11.20M | 0.39M | 251k | $1.47 |
| 92e07a57 | 2026-11-07 19:30 | harness-adjudicate | DH-24 | completed | 2m | 0.32M | 0.26M | 0.06M | 4k | – |
| f5bc8235 | 2026-11-07 19:30 | harness-adjudicate | DH-28 | completed | 2m | 0.24M | 0.17M | 0.06M | 3k | – |
| 7d426b28 | 2026-11-07 20:24 | harness-selftest | (no task) | failed | 11m | – | – | – | – | – |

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
