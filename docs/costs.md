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
| DH-3 | 1 | groom | 4m | 1.04M | 0.89M | 0.15M | 7k | – |
| DH-4 | 4 | groom, adjudicate | 12m | 2.93M | 2.43M | 0.50M | 24k | – |
| DH-5 | 2 | groom, adjudicate | 5m | 1.22M | 1.01M | 0.21M | 9k | – |
| DH-10 | 25 | groom, adjudicate, task | 1h 42m | 19.57M | 16.81M | 2.76M | 131k | – |
| DH-11 | 5 | adjudicate, groom | 14m | 4.26M | 3.78M | 0.48M | 59k | $2.23 |
| DH-12 | 1 | groom | 4m | 0.66M | 0.58M | 0.08M | 4k | – |
| DH-13 | 2 | groom, adjudicate | 4m | 1.08M | 0.91M | 0.17M | 7k | – |
| DH-15 | 4 | groom, adjudicate | 11m | 2.15M | 1.81M | 0.35M | 18k | – |
| DH-25 | 29 | groom, adjudicate, task | 3h 44m | 42.26M | 39.26M | 3.00M | 151k | – |
| DH-28 | 5 | task, adjudicate | 51m | 2.88M | 2.46M | 0.43M | 13k | $16.47 |
| DH-30 | 16 | groom, adjudicate, task | 3h 16m | 24.54M | 22.23M | 2.30M | 128k | – |
| DH-31 | 7 | groom, adjudicate, task | 1h 09m | 13.80M | 13.04M | 0.76M | 47k | $15.94 |
| DH-34 | 27 | adjudicate, groom, task | 1h 43m | 15.84M | 13.64M | 2.20M | 135k | $2.52 |
| DH-36 | 2 | groom, adjudicate | 4m | 1.26M | 1.04M | 0.22M | 10k | – |
| DH-38 | 2 | groom, adjudicate | 6m | 1.30M | 1.05M | 0.25M | 12k | – |
| DH-42 | 12 | groom, adjudicate, task | 54m | 10.99M | 9.59M | 1.40M | 86k | – |
| DH-48 | 4 | groom, adjudicate | 12m | 3.33M | 2.78M | 0.55M | 29k | – |
| DH-49 | 4 | groom, adjudicate | 13m | 3.37M | 2.75M | 0.62M | 30k | – |
| DH-51 | 37 | task, adjudicate | 7h 43m | 96.86M | 91.37M | 5.49M | 245k | – |
| DH-52 | 8 | task, adjudicate | 1h 03m | 14.57M | 13.42M | 1.14M | 54k | – |
| DH-53 | 5 | groom, adjudicate, task | 34m | 6.85M | 6.22M | 0.63M | 33k | – |
| DH-54 | 2 | groom, adjudicate | 6m | 1.65M | 1.39M | 0.27M | 13k | – |
| DH-55 | 13 | task, adjudicate | 2h 04m | 35.42M | 32.43M | 2.99M | 112k | – |
| DH-59 | 3 | adjudicate, groom | 8m | 2.13M | 1.87M | 0.26M | 30k | $1.20 |
| DH-60 | 2 | groom, adjudicate | 5m | 1.76M | 1.47M | 0.29M | 12k | – |
| DH-61 | 1 | groom | 4m | 1.52M | 1.24M | 0.28M | 11k | – |
| DH-62 | 2 | task | 56m | 11.47M | 11.21M | 0.26M | 27k | – |
| DH-63 | 1 | groom | 1m | – | – | – | – | – |
| DH-65 | 2 | groom, adjudicate | 6m | 1.90M | 1.66M | 0.23M | 13k | – |
| DH-67 | 4 | task, adjudicate | 37m | 9.37M | 8.56M | 0.81M | 26k | – |
| DH-73 | 5 | groom, adjudicate, task | 22m | 8.66M | 8.24M | 0.42M | 39k | – |
| DH-109 | 1 | task | 21m | 13.58M | 13.16M | 0.41M | 178k | $13.10 |
| DH-110 | 14 | task, adjudicate | 2h 41m | 28.22M | 26.05M | 2.16M | 79k | $25.08 |
| DH-111 | 7 | task, adjudicate | 1h 57m | 20.10M | 18.58M | 1.52M | 44k | $22.78 |
| DH-113 | 2 | groom, adjudicate | 1h 08m | 0.23M | 0.19M | 0.05M | 3k | $23.01 |
| DH-123 | 2 | groom, adjudicate | 6m | 1.99M | 1.70M | 0.29M | 13k | – |
| DH-125 | 2 | groom, adjudicate | 5m | 1.38M | 1.17M | 0.21M | 11k | – |
| DH-127 | 2 | groom, adjudicate | 4m | 1.03M | 0.84M | 0.19M | 10k | – |
| DH-128 | 2 | groom, adjudicate | 4m | 1.22M | 1.04M | 0.18M | 8k | – |
| DH-129 | 2 | groom, adjudicate | 3m | 1.06M | 0.85M | 0.20M | 7k | – |
| DH-132 | 4 | groom, adjudicate | 11m | 3.24M | 2.67M | 0.57M | 21k | – |
| DH-135 | 2 | groom, adjudicate | 8m | 1.88M | 1.57M | 0.31M | 15k | – |
| DH-137 | 2 | groom, adjudicate | 3m | 0.92M | 0.77M | 0.14M | 7k | – |
| DH-140 | 2 | groom, adjudicate | 5m | 1.22M | 0.99M | 0.22M | 10k | – |
| DH-142 | 10 | groom, adjudicate, task, integrate | 1h 04m | 27.51M | 26.73M | 0.78M | 58k | $20.35 |
| DH-144 | 1 | groom | 2m | 0.52M | 0.45M | 0.07M | 4k | – |
| DH-146 | 3 | groom, adjudicate | 8m | 1.43M | 1.17M | 0.26M | 11k | – |
| DH-148 | 2 | groom, adjudicate | 6m | 1.06M | 0.87M | 0.20M | 11k | – |
| DH-150 | 2 | groom, adjudicate | 5m | 0.91M | 0.74M | 0.17M | 8k | – |
| DH-153 | 3 | task | 36m | 3.58M | 3.32M | 0.26M | 14k | – |
| DH-161 | 3 | groom, adjudicate, task | 43m | 3.81M | 3.45M | 0.36M | 17k | $18.93 |
| DH-162 | 13 | adjudicate, task | 2h 10m | 22.39M | 20.42M | 1.97M | 77k | – |
| DH-164 | 2 | groom, adjudicate | 19m | 0.19M | 0.16M | 0.03M | 4k | $14.70 |
| DH-165 | 4 | groom, adjudicate | 29m | 1.50M | 1.29M | 0.21M | 12k | $19.30 |
| DH-166 | 1 | task | 16m | 1.73M | 1.56M | 0.17M | 7k | – |
| DH-171 | 2 | groom | 7m | 1.81M | 1.51M | 0.29M | 13k | – |
| DH-173 | 6 | groom, adjudicate, task, integrate | 24m | 6.06M | 5.44M | 0.62M | 34k | – |
| DH-174 | 4 | adjudicate, groom | 10m | 3.70M | 3.36M | 0.34M | 61k | $2.70 |
| DH-176 | 3 | groom, task | 15m | 1.19M | 1.03M | 0.16M | 9k | – |
| DH-178 | 3 | task, integrate | 28m | 5.37M | 5.18M | 0.19M | 12k | – |
| DH-179 | 1 | task | 6m | 0.75M | 0.64M | 0.10M | 4k | – |
| DH-181 | 18 | task, adjudicate | 2h 36m | 30.49M | 27.67M | 2.82M | 118k | – |
| DH-184 | 2 | groom, adjudicate | 5m | 0.98M | 0.80M | 0.18M | 9k | – |
| DH-186 | 2 | groom, adjudicate | 5m | 1.11M | 0.93M | 0.18M | 8k | – |
| DH-188 | 2 | groom, adjudicate | 4m | 0.89M | 0.75M | 0.13M | 8k | – |
| DH-189 | 4 | groom, adjudicate | 10m | 2.26M | 1.94M | 0.32M | 16k | – |
| DH-190 | 4 | groom, adjudicate, task | 20m | 4.22M | 3.89M | 0.33M | 18k | – |
| DH-191 | 5 | adjudicate, task | 36m | 8.55M | 7.96M | 0.59M | 59k | $1.63 |
| DH-192 | 10 | adjudicate, groom | 25m | 9.46M | 8.52M | 0.94M | 89k | $3.39 |
| DH-193 | 1 | groom | 2m | 0.53M | 0.47M | 0.07M | 4k | – |
| DH-194 | 17 | groom, adjudicate, task | 2h 47m | 47.96M | 44.93M | 3.03M | 153k | – |
| DH-195 | 3 | groom, adjudicate, task | 29m | 2.14M | 1.91M | 0.22M | 11k | $17.36 |
| DH-196 | 2 | task | 9m | 3.55M | 3.35M | 0.20M | 74k | $4.51 |
| DH-198 | 1 | groom | 2m | 0.45M | 0.39M | 0.06M | 4k | – |
| DH-199 | 2 | groom | 5m | 0.49M | 0.43M | 0.06M | 4k | – |
| DH-200 | 2 | groom | 4m | 0.50M | 0.43M | 0.07M | 4k | – |
| DH-201 | 4 | groom, adjudicate | 34m | 1.70M | 1.46M | 0.24M | 14k | $19.63 |
| DH-202 | 2 | groom, adjudicate | 5m | 1.11M | 0.94M | 0.17M | 8k | – |
| DH-203 | 1 | groom | 2m | 0.60M | 0.53M | 0.07M | 4k | – |
| DH-204 | 3 | groom, adjudicate | 8m | 1.94M | 1.68M | 0.26M | 15k | – |
| DH-205 | 2 | groom, adjudicate | 6m | 1.43M | 1.23M | 0.20M | 10k | – |
| DH-206 | 13 | groom, adjudicate, task | 2h 38m | 33.37M | 31.53M | 1.84M | 101k | – |
| DH-207 | 7 | groom, adjudicate, task | 43m | 7.71M | 7.02M | 0.70M | 33k | – |
| DH-208 | 23 | groom, adjudicate, task | 2h 34m | 26.13M | 23.16M | 2.97M | 131k | – |
| DH-209 | 1 | groom | 3m | 0.49M | 0.40M | 0.09M | 4k | – |
| DH-210 | 1 | groom | 2m | 0.41M | 0.36M | 0.05M | 4k | – |
| DH-211 | 4 | groom, adjudicate | 11m | 2.24M | 1.89M | 0.35M | 15k | – |
| DH-212 | 2 | groom | 3m | 0.90M | 0.77M | 0.13M | 6k | – |
| DH-213 | 9 | groom, adjudicate, task | 51m | 16.32M | 14.93M | 1.39M | 63k | – |
| DH-214 | 24 | groom, adjudicate, task | 3h 15m | 53.29M | 49.93M | 3.36M | 194k | – |
| DH-215 | 37 | groom, adjudicate, task | 4h 19m | 95.43M | 89.64M | 5.78M | 339k | – |
| DH-216 | 4 | groom, adjudicate | 14m | 3.23M | 2.71M | 0.52M | 31k | – |
| DH-217 | 2 | groom, adjudicate | 3m | 0.96M | 0.78M | 0.18M | 6k | – |
| DH-218 | 18 | groom, adjudicate, task | 1h 49m | 15.24M | 13.64M | 1.59M | 65k | – |
| DH-219 | 2 | groom, adjudicate | 5m | 1.23M | 1.04M | 0.19M | 11k | – |
| DH-220 | 4 | groom, adjudicate | 10m | 2.40M | 2.04M | 0.36M | 19k | – |
| DH-221 | 3 | groom, adjudicate | 8m | 2.21M | 1.87M | 0.34M | 16k | – |
| DH-222 | 4 | groom, adjudicate | 8m | 2.28M | 1.91M | 0.37M | 19k | – |
| DH-223 | 9 | groom, adjudicate, task | 37m | 13.75M | 12.52M | 1.23M | 58k | – |
| DH-224 | 15 | groom, adjudicate, task | 1h 30m | 26.57M | 25.20M | 1.37M | 82k | – |
| DH-225 | 1 | groom | 2m | 0.50M | 0.42M | 0.08M | 4k | – |
| DH-226 | 2 | groom, adjudicate | 4m | 1.20M | 1.02M | 0.18M | 9k | – |
| DH-227 | 2 | groom, adjudicate | 3m | 0.90M | 0.76M | 0.14M | 6k | – |
| DH-228 | 6 | groom, adjudicate | 11m | 3.63M | 3.07M | 0.56M | 27k | – |
| DH-229 | 2 | groom, adjudicate | 4m | 1.51M | 1.27M | 0.24M | 10k | – |
| DH-230 | 2 | groom, adjudicate | 4m | 1.11M | 0.94M | 0.17M | 9k | – |
| DH-231 | 3 | groom, adjudicate | 5m | 1.76M | 1.44M | 0.32M | 14k | – |
| DH-232 | 2 | groom, adjudicate | 3m | 1.15M | 0.98M | 0.17M | 8k | – |
| DH-233 | 2 | groom, adjudicate | 4m | 1.72M | 1.43M | 0.29M | 11k | – |
| DH-234 | 2 | groom, adjudicate | 4m | 1.48M | 1.24M | 0.25M | 11k | – |
| DH-235 | 1 | groom | 2m | 0.70M | 0.62M | 0.08M | 6k | – |
| DH-236 | 8 | groom, adjudicate, task | 1h 03m | 9.58M | 8.65M | 0.93M | 45k | – |
| DH-237 | 2 | groom, adjudicate | 4m | 1.20M | 1.02M | 0.18M | 9k | – |
| DH-238 | 2 | groom, adjudicate | 4m | 1.13M | 0.98M | 0.15M | 9k | – |
| DH-239 | 2 | groom, adjudicate | 5m | 0.88M | 0.76M | 0.12M | 8k | – |
| DH-240 | 2 | groom, adjudicate | 4m | 0.98M | 0.81M | 0.18M | 8k | – |
| DH-241 | 4 | groom, adjudicate | 8m | 1.27M | 1.05M | 0.21M | 8k | – |
| DH-242 | 2 | groom, adjudicate | 5m | 1.10M | 0.93M | 0.17M | 8k | – |
| DH-243 | 1 | groom | 2m | 0.50M | 0.42M | 0.08M | 4k | – |
| DH-244 | 1 | groom | 2m | 0.46M | 0.38M | 0.07M | 3k | – |
| DH-245 | 7 | groom, adjudicate, task | 32m | 9.32M | 8.52M | 0.80M | 37k | – |
| DH-246 | 4 | groom, adjudicate | 16m | 1.61M | 1.38M | 0.23M | 11k | – |
| DH-247 | 1 | groom | 4m | 0.62M | 0.55M | 0.07M | 4k | – |
| DH-248 | 5 | groom, adjudicate, task | 20m | 2.95M | 2.50M | 0.45M | 26k | – |
| DH-249 | 9 | groom, adjudicate, task | 1h 36m | 4.90M | 4.41M | 0.49M | 34k | – |
| DH-250 | 2 | groom, adjudicate | 4m | 1.26M | 1.11M | 0.16M | 11k | – |
| DH-251 | 5 | groom, adjudicate | 12m | 1.84M | 1.57M | 0.27M | 13k | – |
| DH-252 | 1 | groom | 2m | 0.43M | 0.36M | 0.07M | 3k | – |
| DH-253 | 3 | groom | 7m | 0.77M | 0.65M | 0.12M | 6k | – |
| DH-254 | 3 | groom, adjudicate | 9m | 1.32M | 1.10M | 0.22M | 9k | – |
| DH-255 | 3 | groom, adjudicate | 8m | 2.26M | 1.95M | 0.31M | 14k | – |
| DH-256 | 2 | groom, adjudicate | 4m | 0.83M | 0.70M | 0.13M | 7k | – |
| DH-257 | 1 | groom | 2m | 0.53M | 0.46M | 0.08M | 3k | – |
| DH-258 | 10 | groom, adjudicate | 19m | 5.51M | 4.69M | 0.82M | 32k | – |
| DH-259 | 3 | groom, adjudicate | 6m | 1.27M | 1.04M | 0.22M | 9k | – |
| DH-260 | 14 | groom, adjudicate, task | 1h 11m | 20.84M | 19.52M | 1.33M | 76k | – |
| DH-261 | 1 | groom | 3m | 0.55M | 0.48M | 0.08M | 4k | – |
| DH-262 | 4 | groom, adjudicate | 8m | 2.02M | 1.72M | 0.30M | 13k | – |
| DH-263 | 1 | groom | 2m | 0.52M | 0.46M | 0.06M | 3k | – |
| DH-264 | 2 | groom, adjudicate | 4m | 1.23M | 1.07M | 0.16M | 9k | – |
| DH-265 | 2 | groom, adjudicate | 3m | 1.08M | 0.93M | 0.15M | 8k | – |
| DH-266 | 2 | groom, adjudicate | 3m | 1.05M | 0.90M | 0.15M | 7k | – |
| DH-267 | 2 | groom, adjudicate | 5m | 1.37M | 1.14M | 0.23M | 11k | – |
| DH-268 | 1 | groom | 1m | 0.39M | 0.33M | 0.06M | 3k | – |
| DH-269 | 4 | groom, adjudicate | 9m | 2.07M | 1.72M | 0.34M | 15k | – |
| DH-270 | 2 | groom | 3m | 0.83M | 0.68M | 0.15M | 6k | – |
| DH-271 | 2 | groom, adjudicate | 3m | 0.71M | 0.59M | 0.12M | 5k | – |
| DH-272 | 2 | groom, adjudicate | 3m | 0.90M | 0.72M | 0.18M | 6k | – |
| DH-273 | 4 | groom, adjudicate | 8m | 1.88M | 1.55M | 0.33M | 13k | – |
| DH-274 | 2 | groom, adjudicate | 4m | 0.93M | 0.75M | 0.18M | 6k | – |
| DH-275 | 1 | groom | 2m | 0.42M | 0.36M | 0.06M | 3k | – |
| DH-276 | 2 | groom | 5m | 0.53M | 0.45M | 0.08M | 4k | – |
| DH-277 | 2 | groom | 3m | 0.49M | 0.41M | 0.08M | 3k | – |
| DH-278 | 3 | groom, adjudicate | 5m | 1.02M | 0.87M | 0.15M | 7k | – |
| DH-279 | 2 | groom, adjudicate | 4m | 0.81M | 0.67M | 0.14M | 5k | – |
| DH-280 | 1 | groom | 4m | 0.95M | 0.80M | 0.15M | 7k | – |
| DH-289 | 1 | groom | 3m | 0.92M | 0.83M | 0.09M | 6k | – |
| DH-290 | 4 | groom, adjudicate, task, integrate | 17m | 6.17M | 5.81M | 0.36M | 24k | – |
| DH-294 | 18 | groom, adjudicate, task | 1h 26m | 22.41M | 20.75M | 1.67M | 91k | – |
| DH-295 | 1 | groom | 3m | 0.98M | 0.76M | 0.22M | 7k | – |
| DH-296 | 4 | groom, adjudicate, task, integrate | 22m | 10.61M | 10.17M | 0.44M | 35k | – |
| DH-297 | 20 | groom, adjudicate, task, integrate | 2h 27m | 23.27M | 21.54M | 1.73M | 97k | – |
| DH-298 | 10 | groom, adjudicate, task | 1h 01m | 7.39M | 6.14M | 1.25M | 51k | – |
| DH-299 | 7 | groom, adjudicate, task | 31m | 6.94M | 5.77M | 1.17M | 49k | – |
| DH-301 | 5 | groom, adjudicate, task, integrate | 21m | 7.44M | 6.95M | 0.49M | 32k | – |
| DH-303 | 6 | groom, adjudicate, task | 32m | 10.47M | 9.71M | 0.76M | 38k | – |
| DH-304 | 12 | groom, adjudicate, task, integrate | 1h 36m | 32.09M | 30.66M | 1.43M | 72k | – |
| DH-305 | 6 | groom, adjudicate, task | 21m | 5.31M | 4.70M | 0.62M | 24k | – |
| DH-311 | 6 | groom, adjudicate, task | 28m | 9.77M | 9.20M | 0.57M | 33k | – |
| DH-312 | 6 | groom, adjudicate, task | 33m | 9.98M | 9.27M | 0.71M | 34k | – |
| DH-314 | 11 | groom, adjudicate, task | 1h 29m | 7.16M | 6.19M | 0.97M | 53k | – |
| DH-315 | 4 | groom, adjudicate | 11m | 3.24M | 2.62M | 0.63M | 24k | – |
| DH-316 | 8 | groom, adjudicate, task, integrate | 23m | 2.47M | 2.06M | 0.41M | 15k | – |
| DH-317 | 3 | groom, adjudicate, task | 36m | 10.52M | 9.95M | 0.57M | 26k | – |
| DH-318 | 6 | groom, adjudicate, task, integrate | 1h 01m | 10.98M | 10.36M | 0.62M | 37k | – |
| DH-319 | 5 | groom, adjudicate, task | 1h 02m | 1.89M | 1.56M | 0.33M | 13k | – |
| DH-320 | 3 | groom, adjudicate | 8m | 2.48M | 1.99M | 0.48M | 16k | – |
| DH-321 | 3 | groom, adjudicate | 8m | 2.13M | 1.75M | 0.38M | 13k | – |
| DH-322 | 5 | groom, adjudicate, task | 35m | 2.04M | 1.64M | 0.40M | 16k | – |
| DH-323 | 3 | groom, adjudicate | 10m | 2.34M | 1.93M | 0.41M | 17k | – |
| DH-324 | 3 | groom, adjudicate | 8m | 1.70M | 1.43M | 0.28M | 11k | – |
| DH-325 | 2 | groom, adjudicate | 4m | 1.34M | 1.14M | 0.20M | 7k | – |
| DH-326 | 4 | groom, adjudicate, task | 28m | 10.69M | 10.28M | 0.41M | 29k | – |
| DH-327 | 3 | groom, task, integrate | 16m | 2.69M | 2.41M | 0.28M | 11k | – |
| DH-329 | 4 | groom, adjudicate, task, integrate | 13m | 2.54M | 2.27M | 0.27M | 14k | – |
| DH-330 | 3 | task, integrate | 14m | 3.65M | 3.50M | 0.15M | 12k | – |
| DH-331 | 6 | groom, task, integrate, selftest | 20m | 3.58M | 3.09M | 0.49M | 21k | – |
| DH-334 | 1 | selftest | 2m | – | – | – | – | – |
| DH-340 | 1 | integrate | 0m | – | – | – | – | – |
| DH-341 | 1 | integrate | 0m | – | – | – | – | – |
| DH-342 | 2 | task, integrate | 19m | 6.45M | 6.32M | 0.13M | 15k | – |
| DH-343 | 1 | integrate | 0m | – | – | – | – | – |
| DH-344 | 1 | integrate | 0m | – | – | – | – | – |
| (no task) | 46 | selftest | 1h 59m | – | – | – | – | – |
| **Total** | 1012 | selftest, task, adjudicate, groom, integrate | 99h 58m | 1269.20M | 1161.70M | 107.50M | 5699k | $244.83 |

## Size per task

| Task | Class | Run text | Criteria | Plan steps | Paths | Files | Code | Tests | Docs | Groom rounds | Review rounds | Runs | Time | Non-cached | USD |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| DH-1 | S | 687 | 0 | 0 | 0 | – | – | – | – | 0 | – | – | – | – | – |
| DH-6 | M | 5,438 | 9 | 4 | 2 | 2 | 36 | 111 | 0 | 1 | – | – | – | – | – |
| DH-7 | XL | 18,816 | 19 | 8 | 5 | 16 | 226 | 401 | 370 | 8 | 1 | – | – | – | – |
| DH-8 | L | 17,551 | 11 | 6 | 6 | 22 | 207 | 624 | 60 | 4 | – | – | – | – | – |
| DH-9 | XL | 25,687 | 16 | 8 | 1 | 8 | 0 | 0 | 624 | 8 | – | – | – | – | – |
| DH-14 | L | 16,956 | 15 | 12 | 15 | 17 | 492 | 646 | 35 | 5 | 1 | – | – | – | – |
| DH-19 | L | 16,572 | 9 | 5 | 5 | 5 | 0 | 98 | 30 | 12 | – | – | – | – | – |
| DH-20 | M | 4,617 | 7 | 4 | 8 | 5 | 15 | 107 | 5 | 3 | – | – | – | – | – |
| DH-22 | XL | 13,115 | 11 | 32 | 12 | 14 | 238 | 422 | 50 | 5 | – | – | – | – | – |
| DH-23 | L | 17,164 | 12 | 5 | 9 | 9 | 198 | 332 | 26 | 5 | – | – | – | – | – |
| DH-25 | XL | 18,795 | 12 | 0 | 27 | 27 | 845 | 1,590 | 111 | 14 | 7 | 29 | 3h 44m | 3.00M | – |
| DH-26 | L | 7,168 | 10 | 6 | 10 | 12 | 383 | 349 | 34 | 2 | – | – | – | – | – |
| DH-28 | L | 15,150 | 13 | 16 | 12 | 1 | 0 | 10 | 0 | 10 | 5 | 5 | 51m | 0.43M | $16.47 |
| DH-29 | L | 19,494 | 15 | 9 | 9 | 11 | 267 | 666 | 70 | 3 | 11 | – | – | – | – |
| DH-31 | L | 9,832 | 9 | 8 | 9 | 11 | 132 | 167 | 17 | 2 | 6 | 7 | 1h 09m | 0.76M | $15.94 |
| DH-32 | XL | 21,590 | 15 | 12 | 18 | 19 | 842 | 1,741 | 37 | 2 | 11 | – | – | – | – |
| DH-33 | XL | 21,009 | 11 | 26 | 7 | 7 | 79 | 251 | 21 | 5 | – | – | – | – | – |
| DH-35 | XL | 21,256 | 21 | 6 | 10 | 25 | 145 | 1,062 | 4 | 2 | – | – | – | – | – |
| DH-37 | L | 15,034 | 12 | 14 | 6 | 5 | 71 | 165 | 4 | 2 | – | – | – | – | – |
| DH-39 | L | 19,874 | 15 | 13 | 8 | 8 | 223 | 220 | 40 | 3 | – | – | – | – | – |
| DH-40 | XL | 24,315 | 15 | 15 | 12 | 13 | 282 | 796 | 12 | 2 | – | – | – | – | – |
| DH-41 | XL | 21,438 | 18 | 27 | 11 | 20 | 539 | 1,073 | 236 | 2 | – | – | – | – | – |
| DH-43 | XL | 22,405 | 11 | 7 | 5 | 38 | 922 | 783 | 1,093 | 4 | 3 | – | – | – | – |
| DH-44 | L | 16,862 | 14 | 11 | 10 | 41 | 909 | 1,428 | 268 | 2 | – | – | – | – | – |
| DH-46 | XL | 17,264 | 20 | 8 | 7 | 7 | 16 | 103 | 45 | 2 | – | – | – | – | – |
| DH-47 | L | 18,246 | 10 | 8 | 15 | 15 | 252 | 489 | 16 | 2 | 1 | – | – | – | – |
| DH-51 | L | 16,833 | 15 | 9 | 12 | 15 | 602 | 963 | 16 | 2 | 1 | 37 | 7h 43m | 5.49M | – |
| DH-52 | L | 13,692 | 10 | 8 | 12 | 12 | 43 | 215 | 40 | 2 | 6 | 8 | 1h 03m | 1.14M | – |
| DH-57 | L | 15,110 | 10 | 5 | 4 | 18 | 394 | 0 | 27 | 2 | – | – | – | – | – |
| DH-58 | XL | 23,172 | 10 | 9 | 4 | 4 | 0 | 132 | 531 | 2 | – | – | – | – | – |
| DH-66 | L | 15,330 | 15 | 8 | 12 | 12 | 164 | 299 | 22 | 3 | – | – | – | – | – |
| DH-67 | L | 10,916 | 7 | 6 | 12 | 10 | 24 | 70 | 8 | 1 | 1 | 4 | 37m | 0.81M | – |
| DH-68 | XL | 25,393 | 8 | 7 | 2 | 57 | 786 | 2,517 | 72 | 13 | – | – | – | – | – |
| DH-69 | XL | 22,537 | 11 | 8 | 7 | 7 | 66 | 191 | 23 | 5 | – | – | – | – | – |
| DH-70 | L | 18,886 | 11 | 14 | 13 | 13 | 10 | 45 | 75 | 6 | – | – | – | – | – |
| DH-71 | XL | 18,090 | 13 | 23 | 7 | 7 | 67 | 104 | 7 | 2 | – | – | – | – | – |
| DH-73 | S | 5,026 | 5 | 4 | 1 | 0 | 0 | 0 | 0 | 3 | 1 | 5 | 22m | 0.42M | – |
| DH-77 | XL | 22,492 | 10 | 11 | 7 | 14 | 361 | 326 | 34 | 4 | – | – | – | – | – |
| DH-78 | L | 19,119 | 15 | 9 | 5 | 16 | 254 | 326 | 17 | 4 | – | – | – | – | – |
| DH-79 | XL | 18,856 | 12 | 25 | 4 | 4 | 173 | 257 | 23 | 2 | – | – | – | – | – |
| DH-88 | L | 12,714 | 8 | 7 | 2 | 2 | 0 | 0 | 70 | 1 | – | – | – | – | – |
| DH-89 | M | 10,997 | 7 | 5 | 4 | 4 | 13 | 31 | 6 | 1 | – | – | – | – | – |
| DH-90 | XL | 17,098 | 13 | 24 | 6 | 6 | 56 | 221 | 4 | 2 | – | – | – | – | – |
| DH-91 | L | 19,538 | 12 | 16 | 14 | 14 | 59 | 153 | 28 | 2 | – | – | – | – | – |
| DH-92 | M | 9,520 | 7 | 6 | 6 | 6 | 5 | 75 | 8 | 2 | – | – | – | – | – |
| DH-93 | M | 9,489 | 7 | 6 | 4 | 4 | 0 | 5 | 5 | 2 | – | – | – | – | – |
| DH-94 | XL | 16,685 | 12 | 21 | 14 | 14 | 76 | 175 | 14 | 1 | – | – | – | – | – |
| DH-95 | L | 17,220 | 12 | 9 | 8 | 8 | 30 | 252 | 11 | 7 | – | – | – | – | – |
| DH-96 | L | 14,791 | 11 | 9 | 5 | 6 | 129 | 365 | 4 | 2 | – | – | – | – | – |
| DH-98 | XL | 16,117 | 16 | 12 | 16 | 17 | 371 | 676 | 65 | 4 | – | – | – | – | – |
| DH-99 | M | 5,920 | 7 | 5 | 6 | 11 | 71 | 0 | 4 | 4 | – | – | – | – | – |
| DH-100 | L | 10,087 | 11 | 4 | 6 | 11 | 146 | 455 | 22 | 2 | – | – | – | – | – |
| DH-102 | L | 14,572 | 8 | 9 | 8 | 33 | 303 | 609 | 161 | 2 | – | – | – | – | – |
| DH-103 | L | 14,242 | 12 | 7 | 11 | 11 | 68 | 265 | 32 | 4 | – | – | – | – | – |
| DH-107 | M | 9,830 | 6 | 6 | 1 | 1 | 0 | 43 | 0 | 2 | 1 | – | – | – | – |
| DH-109 | L | 19,695 | 12 | 10 | 7 | 9 | 191 | 334 | 10 | 3 | 1 | 1 | 21m | 0.41M | $13.10 |
| DH-110 | XL | 21,027 | 13 | 7 | 9 | 9 | 359 | 601 | 33 | 3 | 16 | 14 | 2h 41m | 2.16M | $25.08 |
| DH-111 | L | 19,140 | 13 | 9 | 10 | 12 | 220 | 805 | 13 | 3 | 8 | 7 | 1h 57m | 1.52M | $22.78 |
| DH-112 | M | 11,104 | 8 | 5 | 6 | 13 | 258 | 467 | 30 | 2 | – | – | – | – | – |
| DH-121 | XL | 12,787 | 12 | 8 | 16 | 23 | 81 | 709 | 40 | 2 | 3 | – | – | – | – |
| DH-124 | L | 13,965 | 13 | 10 | 2 | 2 | 0 | 63 | 0 | 2 | 2 | – | – | – | – |
| DH-126 | L | 14,575 | 6 | 6 | 5 | 5 | 10 | 75 | 8 | 5 | 1 | – | – | – | – |
| DH-133 | L | 12,746 | 15 | 7 | 12 | 12 | 26 | 214 | 16 | 9 | 2 | – | – | – | – |
| DH-134 | L | 12,708 | 10 | 8 | 9 | 10 | 214 | 409 | 14 | 2 | 2 | – | – | – | – |
| DH-136 | L | 11,523 | 11 | 13 | 7 | 7 | 2 | 32 | 8 | 3 | 3 | – | – | – | – |
| DH-138 | L | 15,016 | 13 | 13 | 14 | 15 | 87 | 345 | 28 | 6 | 3 | – | – | – | – |
| DH-139 | L | 13,076 | 10 | 10 | 7 | 7 | 61 | 176 | 6 | 3 | 3 | – | – | – | – |
| DH-142 | L | 17,909 | 6 | 6 | 13 | 15 | 70 | 354 | 24 | 13 | 1 | 10 | 1h 04m | 0.78M | $20.35 |
| DH-143 | L | 13,654 | 10 | 7 | 13 | 13 | 47 | 245 | 20 | 2 | 1 | – | – | – | – |
| DH-145 | L | 16,400 | 10 | 9 | 10 | 13 | 210 | 384 | 43 | 3 | 2 | – | – | – | – |
| DH-147 | L | 14,793 | 12 | 11 | 12 | 18 | 396 | 570 | 31 | 3 | 8 | – | – | – | – |
| DH-151 | L | 12,378 | 11 | 10 | 9 | 8 | 93 | 357 | 60 | 3 | 3 | – | – | – | – |
| DH-152 | XL | 14,915 | 5 | 15 | 54 | 55 | 55 | 972 | 6 | 6 | 6 | – | – | – | – |
| DH-154 | L | 15,414 | 6 | 10 | 15 | 15 | 370 | 401 | 11 | 6 | 3 | – | – | – | – |
| DH-155 | L | 17,406 | 13 | 10 | 15 | 15 | 56 | 594 | 24 | 3 | 3 | – | – | – | – |
| DH-156 | XL | 18,634 | 23 | 19 | 14 | 17 | 210 | 638 | 286 | 3 | 6 | – | – | – | – |
| DH-158 | L | 12,568 | 12 | 7 | 2 | 2 | 0 | 0 | 152 | 3 | 2 | – | – | – | – |
| DH-159 | XL | 13,016 | 19 | 6 | 6 | 6 | 130 | 400 | 7 | 3 | 2 | – | – | – | – |
| DH-162 | M | 9,637 | 9 | 9 | 6 | 6 | 72 | 471 | 56 | 3 | 22 | 13 | 2h 10m | 1.97M | – |
| DH-163 | L | 11,875 | 10 | 11 | 9 | 9 | 67 | 313 | 8 | 3 | 4 | – | – | – | – |
| DH-166 | L | 13,447 | 11 | 11 | 15 | 13 | 95 | 339 | 18 | 2 | 9 | 1 | 16m | 0.17M | – |
| DH-168 | L | 12,701 | 10 | 10 | 6 | 7 | 178 | 327 | 8 | 3 | 2 | – | – | – | – |
| DH-169 | L | 14,211 | 7 | 10 | 10 | 11 | 0 | 144 | 11 | 3 | 2 | – | – | – | – |
| DH-170 | M | 10,284 | 9 | 7 | 7 | 7 | 19 | 168 | 6 | 3 | 1 | – | – | – | – |
| DH-173 | M | 11,436 | 8 | 8 | 6 | 6 | 0 | 0 | 99 | 8 | 1 | 6 | 24m | 0.62M | – |
| DH-176 | S | 2,607 | 3 | 3 | 1 | 1 | 0 | 0 | 24 | 1 | 1 | 3 | 15m | 0.16M | – |
| DH-178 | M | 7,587 | 6 | 6 | 5 | 9 | 22 | 18 | 16 | 6 | 1 | 3 | 28m | 0.19M | – |
| DH-179 | M | 6,915 | 5 | 4 | 3 | 3 | 4 | 34 | 0 | 2 | 1 | 1 | 6m | 0.10M | – |
| DH-181 | L | 12,030 | 10 | 7 | 8 | 8 | 64 | 132 | 16 | 3 | 1 | 18 | 2h 36m | 2.82M | – |
| DH-190 | S | 3,490 | 4 | 3 | 4 | 4 | 11 | 67 | 10 | 2 | 1 | 4 | 20m | 0.33M | – |
| DH-191 | L | 11,396 | 15 | 6 | 11 | 15 | 86 | 94 | 43 | 3 | 3 | 5 | 36m | 0.59M | $1.63 |
| DH-194 | L | 5,854 | 5 | 3 | 15 | 11 | 131 | 371 | 7 | 3 | 1 | 17 | 2h 47m | 3.03M | – |
| DH-195 | M | 10,000 | 8 | 9 | 7 | 8 | 15 | 52 | 17 | 2 | 1 | 3 | 29m | 0.22M | $17.36 |
| DH-196 | M | 6,136 | 8 | 6 | 3 | 3 | 0 | 74 | 0 | 2 | 1 | 2 | 9m | 0.20M | $4.51 |
| DH-206 | M | 4,241 | 5 | 4 | 8 | 8 | 55 | 96 | 4 | 2 | 6 | 13 | 2h 38m | 1.84M | – |
| DH-207 | S | 4,205 | 5 | 3 | 4 | 5 | 23 | 87 | 4 | 2 | 4 | 7 | 43m | 0.70M | – |
| DH-208 | S | 3,705 | 5 | 3 | 4 | 4 | 3 | 19 | 4 | 2 | 19 | 23 | 2h 34m | 2.97M | – |
| DH-213 | M | 9,091 | 7 | 3 | 2 | 8 | 437 | 230 | 9 | 2 | 9 | 9 | 51m | 1.39M | – |
| DH-214 | M | 7,691 | 6 | 4 | 2 | 0 | 0 | 0 | 0 | 3 | 12 | 24 | 3h 15m | 3.36M | – |
| DH-215 | M | 9,933 | 5 | 4 | 4 | 2 | 11 | 16 | 0 | 3 | 22 | 37 | 4h 19m | 5.78M | – |
| DH-218 | M | 3,375 | 5 | 3 | 5 | 5 | 20 | 64 | 4 | 2 | 5 | 18 | 1h 49m | 1.59M | – |
| DH-223 | M | 3,806 | 4 | 4 | 6 | 4 | 4 | 122 | 0 | 2 | 9 | 9 | 37m | 1.23M | – |
| DH-236 | M | 4,916 | 5 | 4 | 5 | 5 | 8 | 94 | 8 | 4 | 1 | 8 | 1h 03m | 0.93M | – |
| DH-245 | M | 4,682 | 5 | 3 | 7 | 7 | 41 | 92 | 17 | 2 | 2 | 7 | 32m | 0.80M | – |
| DH-260 | L | 5,852 | 7 | 4 | 11 | 0 | 0 | 0 | 0 | 2 | 1 | 14 | 1h 11m | 1.33M | – |
| DH-288 | M | 3,030 | 4 | 4 | 5 | 41 | 372 | 690 | 70 | 0 | – | – | – | – | – |
| DH-289 | M | 2,909 | 4 | 4 | 5 | 41 | 372 | 690 | 70 | 0 | – | 1 | 3m | 0.09M | – |
| DH-290 | L | 4,000 | 6 | 4 | 10 | 9 | 50 | 84 | 6 | 2 | 1 | 4 | 17m | 0.36M | – |
| DH-294 | M | 4,042 | 5 | 4 | 5 | 5 | 53 | 223 | 5 | 3 | 5 | 18 | 1h 26m | 1.67M | – |
| DH-295 | S | 1,738 | 1 | 1 | 0 | – | – | – | – | 2 | – | 1 | 3m | 0.22M | – |
| DH-296 | M | 6,559 | 6 | 5 | 7 | 9 | 130 | 203 | 4 | 2 | 1 | 4 | 22m | 0.44M | – |
| DH-297 | XL | 6,020 | 6 | 5 | 17 | 12 | 176 | 203 | 21 | 2 | 4 | 20 | 2h 27m | 1.73M | – |
| DH-301 | M | 3,733 | 6 | 3 | 7 | 10 | 75 | 113 | 4 | 2 | 1 | 5 | 21m | 0.49M | – |
| DH-303 | L | 4,402 | 5 | 3 | 9 | 183 | 6,575 | 9,973 | 4,142 | 3 | 3 | 6 | 32m | 0.76M | – |
| DH-304 | M | 2,859 | 5 | 4 | 8 | 6 | 73 | 35 | 4 | 2 | 4 | 12 | 1h 36m | 1.43M | – |
| DH-305 | L | 3,013 | 4 | 4 | 9 | 8 | 95 | 69 | 4 | 2 | 3 | 6 | 21m | 0.62M | – |
| DH-311 | M | 3,658 | 5 | 3 | 7 | 5 | 0 | 151 | 4 | 2 | 2 | 6 | 28m | 0.57M | – |
| DH-312 | S | 3,279 | 5 | 3 | 4 | 5 | 30 | 113 | 8 | 2 | 3 | 6 | 33m | 0.71M | – |
| DH-316 | S | 2,534 | 4 | 3 | 4 | 4 | 0 | 5 | 6 | 2 | 1 | 8 | 23m | 0.41M | – |
| DH-318 | M | 4,281 | 5 | 3 | 8 | 8 | 60 | 123 | 6 | 2 | 3 | 6 | 1h 01m | 0.62M | – |
| DH-327 | M | 3,949 | 6 | 4 | 5 | 4 | 6 | 26 | 4 | 1 | 2 | 3 | 16m | 0.28M | – |
| DH-329 | M | 3,608 | 5 | 3 | 7 | 7 | 16 | 66 | 10 | 2 | 1 | 4 | 13m | 0.27M | – |
| DH-330 | L | 4,438 | 4 | 3 | 10 | 9 | 30 | 58 | 4 | 0 | 1 | 3 | 14m | 0.15M | – |
| DH-331 | XL | 4,809 | 5 | 4 | 16 | 14 | 16 | 318 | 14 | 3 | 0 | 6 | 20m | 0.49M | – |
| DH-332 | S | 2,255 | 3 | 3 | 2 | 2 | 10 | 11 | 0 | 0 | – | – | – | – | – |
| DH-333 | L | 3,392 | 4 | 4 | 14 | 41 | 372 | 690 | 70 | 0 | – | – | – | – | – |
| DH-334 | L | 3,828 | 4 | 4 | 15 | 41 | 372 | 690 | 70 | 0 | – | 1 | 2m | – | – |
| DH-336 | XL | 6,574 | 5 | 4 | 28 | 21 | 98 | 270 | 34 | 0 | – | – | – | – | – |
| DH-337 | M | 3,016 | 4 | 3 | 5 | 2 | 0 | 97 | 0 | 0 | – | – | – | – | – |
| DH-340 | M | 4,665 | 3 | 3 | 5 | 6 | 0 | 9 | 92 | 0 | – | 1 | 0m | – | – |
| DH-341 | M | 4,217 | 4 | 3 | 8 | 8 | 0 | 73 | 0 | 0 | – | 1 | 0m | – | – |
| DH-343 | S | 4,264 | 4 | 3 | 4 | 3 | 24 | 56 | 2 | 0 | – | 1 | 0m | – | – |
| DH-344 | S | 5,087 | 4 | 3 | 4 | 5 | 72 | 239 | 2 | 0 | – | 1 | 0m | – | – |

## Size per class

| Class | Tasks | Run text | Files | Lines | Runs | Time | Non-cached | USD |
|---|---|---|---|---|---|---|---|---|
| S | 12 | 3,240 | 3 | 83 | 6 | 31m | 0.74M | – |
| M | 36 | 6,310 | 8 | 214 | 9 | 59m | 1.13M | $10.94 |
| L | 57 | 13,445 | 15 | 866 | 9 | 1h 19m | 1.24M | $15.04 |
| XL | 28 | 17,997 | 17 | 999 | 17 | 2h 18m | 1.84M | $25.08 |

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
| a374a5bb | 2026-11-08 02:06 | harness-task | DH-30 | failed | 13m | 2.29M | 2.14M | 0.15M | 10k | – |
| 34da8c51 | 2026-11-08 02:07 | harness-task | DH-111 | failed | 13m | 2.04M | 1.91M | 0.12M | 7k | – |
| 069a9c76 | 2026-11-08 02:09 | harness-task | DH-51 | completed | 13m | 3.35M | 3.12M | 0.23M | 11k | – |
| 98e4fcd8 | 2026-11-08 02:09 | harness-task | DH-206 | failed | 16m | 5.90M | 5.75M | 0.16M | 14k | – |
| 0caa182f | 2026-11-08 02:09 | harness-task | DH-208 | failed | 13m | 4.02M | 3.74M | 0.28M | 20k | – |
| 6b7085cf | 2026-11-08 02:23 | harness-groom | DH-30 | completed | 5m | 1.46M | 1.20M | 0.26M | 11k | – |
| 1cc04eb9 | 2026-11-08 02:24 | harness-task | DH-110 | completed | 8m | 2.53M | 2.28M | 0.25M | 8k | – |
| 9ca2a41b | 2026-11-08 02:24 | harness-task | DH-162 | completed | 6m | 1.48M | 1.25M | 0.23M | 8k | – |
| bf348b45 | 2026-11-08 02:26 | harness-adjudicate | DH-51 | completed | 1m | 0.13M | 0.11M | 0.02M | 1k | – |
| f1191ed0 | 2026-11-08 02:28 | harness-adjudicate | DH-208 | completed | 1m | 0.17M | 0.13M | 0.04M | 2k | – |
| 33b97f69 | 2026-11-08 02:30 | harness-task | DH-51 | completed | 8m | 2.61M | 2.38M | 0.23M | 9k | – |
| b3e9064c | 2026-11-08 02:31 | harness-task | DH-208 | failed | 11m | 3.11M | 2.80M | 0.31M | 14k | – |
| abdffc0f | 2026-11-08 02:31 | harness-task | DH-206 | failed | 16m | 3.92M | 3.81M | 0.11M | 10k | – |
| 0b46dd98 | 2026-11-08 02:32 | harness-adjudicate | DH-30 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 6966ac89 | 2026-11-08 02:34 | harness-adjudicate | DH-110 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| 88d1b674 | 2026-11-08 02:36 | harness-adjudicate | DH-162 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 91710095 | 2026-11-08 02:38 | harness-task | DH-110 | completed | 12m | 2.89M | 2.64M | 0.25M | 9k | – |
| 58557d65 | 2026-11-08 02:38 | harness-task | DH-162 | completed | 20m | 5.92M | 5.59M | 0.33M | 14k | – |
| cc6fd834 | 2026-11-08 02:40 | harness-adjudicate | DH-55 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| 72f0b068 | 2026-11-08 02:43 | harness-task | DH-55 | failed | 12m | 2.93M | 2.59M | 0.34M | 11k | – |
| bbae8f94 | 2026-11-08 02:49 | harness-adjudicate | DH-51 | completed | 1m | 0.13M | 0.11M | 0.03M | 1k | – |
| 9bcfcb8a | 2026-11-08 02:50 | harness-adjudicate | DH-208 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| 0c7ac001 | 2026-11-08 02:50 | harness-task | DH-206 | failed | 15m | 1.49M | 1.38M | 0.11M | 5k | – |
| d8c4ed90 | 2026-11-08 02:51 | harness-task | DH-51 | failed | 23m | 6.95M | 6.52M | 0.42M | 17k | – |
| 58352f81 | 2026-11-08 02:51 | harness-task | DH-208 | failed | 16m | 3.00M | 2.74M | 0.26M | 11k | – |
| 5ac034ab | 2026-11-08 02:55 | harness-task | DH-194 | completed | 13m | 2.84M | 2.62M | 0.21M | 10k | – |
| 4fa59edd | 2026-11-08 03:01 | harness-adjudicate | DH-110 | completed | 1m | 0.16M | 0.14M | 0.02M | 1k | – |
| 94e7b9cf | 2026-11-08 03:02 | harness-adjudicate | DH-162 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| 67f2fe1c | 2026-11-08 03:03 | harness-task | DH-30 | failed | 33m | 2.40M | 2.28M | 0.12M | 11k | – |
| 4c3a0245 | 2026-11-08 03:04 | harness-task | DH-110 | failed | 4m | 1.41M | 1.30M | 0.11M | 5k | – |
| b2f65fab | 2026-11-08 03:04 | harness-task | DH-162 | completed | 28m | 3.87M | 3.58M | 0.28M | 10k | – |
| c15da46b | 2026-11-08 03:06 | harness-task | DH-206 | failed | 29m | 2.06M | 1.94M | 0.12M | 6k | – |
| 6ef8f30f | 2026-11-08 03:08 | harness-adjudicate | DH-208 | completed | 1m | 0.10M | 0.06M | 0.04M | 1k | – |
| 3d021ea0 | 2026-11-08 03:09 | harness-task | DH-110 | completed | 21m | 3.99M | 3.78M | 0.22M | 12k | – |
| 65491456 | 2026-11-08 03:10 | harness-adjudicate | DH-55 | completed | 2m | 0.24M | 0.22M | 0.02M | 3k | – |
| 92c933f2 | 2026-11-08 03:10 | harness-task | DH-208 | failed | 22m | 2.21M | 1.99M | 0.22M | 10k | – |
| 30e94446 | 2026-11-08 03:10 | harness-adjudicate | DH-194 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| 18b3f12f | 2026-11-08 03:13 | harness-task | DH-194 | completed | 41m | 7.95M | 7.52M | 0.43M | 20k | – |
| 32a90aa0 | 2026-11-08 03:14 | harness-task | DH-55 | failed | 27m | 5.87M | 5.50M | 0.37M | 18k | – |
| 7682b751 | 2026-11-08 03:15 | harness-adjudicate | DH-51 | completed | 1m | 0.10M | 0.08M | 0.03M | 2k | – |
| bc411139 | 2026-11-08 03:18 | harness-task | DH-51 | failed | 23m | 3.52M | 3.32M | 0.20M | 9k | – |
| 07339b94 | 2026-11-08 03:33 | harness-adjudicate | DH-208 | completed | 1m | 0.10M | 0.07M | 0.02M | 1k | – |
| 149910fc | 2026-11-08 03:34 | harness-adjudicate | DH-162 | completed | 1m | 0.10M | 0.07M | 0.02M | 1k | – |
| 90fc3d93 | 2026-11-08 03:34 | harness-task | DH-208 | failed | 7m | 0.82M | 0.75M | 0.07M | 4k | – |
| 9347a0ec | 2026-11-08 03:36 | harness-task | DH-162 | completed | 7m | 1.00M | 0.87M | 0.12M | 5k | – |
| 970c20d8 | 2026-11-08 03:36 | harness-task | DH-206 | failed | 20m | 2.87M | 2.64M | 0.23M | 9k | – |
| 9e4557eb | 2026-11-08 03:37 | harness-task | DH-30 | failed | 22m | 3.19M | 3.07M | 0.12M | 13k | – |
| 8ce4f39b | 2026-11-08 03:41 | harness-adjudicate | DH-55 | completed | 1m | 0.10M | 0.08M | 0.02M | 3k | – |
| 688c1310 | 2026-11-08 03:41 | harness-adjudicate | DH-51 | completed | 1m | 0.10M | 0.07M | 0.02M | 1k | – |
| ed2dadd4 | 2026-11-08 03:42 | harness-task | DH-208 | completed | 15m | 1.83M | 1.60M | 0.23M | 9k | – |
| ed33910c | 2026-11-08 03:43 | harness-task | DH-55 | failed | 22m | 6.29M | 5.86M | 0.43M | 17k | – |
| 18e287e3 | 2026-11-08 03:44 | harness-task | DH-51 | failed | 17m | 3.14M | 2.93M | 0.21M | 9k | – |
| bd059a87 | 2026-11-08 03:55 | harness-adjudicate | DH-194 | completed | 1m | 0.12M | 0.09M | 0.04M | 2k | – |
| a81d316c | 2026-11-08 03:57 | harness-task | DH-206 | failed | 19m | 4.64M | 4.50M | 0.14M | 10k | – |
| 595efac4 | 2026-11-08 03:58 | harness-task | DH-194 | completed | 13m | 2.64M | 2.42M | 0.23M | 11k | – |
| e703731f | 2026-11-08 04:00 | harness-task | DH-30 | failed | 17m | 2.84M | 2.71M | 0.13M | 10k | – |
| 9046ee73 | 2026-11-08 04:02 | harness-adjudicate | DH-51 | completed | 1m | 0.12M | 0.09M | 0.02M | 1k | – |
| 55e1f5c2 | 2026-11-08 04:04 | harness-task | DH-51 | completed | 17m | 5.51M | 5.19M | 0.32M | 14k | – |
| 4d3fdbe9 | 2026-11-08 04:06 | harness-adjudicate | DH-55 | completed | 1m | 0.17M | 0.14M | 0.03M | 3k | – |
| 162663ea | 2026-11-08 04:09 | harness-task | DH-55 | failed | 11m | 2.33M | 1.96M | 0.37M | 10k | – |
| fe7c190d | 2026-11-08 04:11 | harness-adjudicate | DH-194 | completed | 1m | 0.13M | 0.10M | 0.02M | 1k | – |
| 9f42b66f | 2026-11-08 04:13 | harness-task | DH-194 | failed | 12m | 5.13M | 4.61M | 0.52M | 14k | – |
| 0d6ba315 | 2026-11-08 04:20 | harness-task | DH-162 | completed | 10m | 3.15M | 2.97M | 0.18M | 11k | – |
| 8c0ef273 | 2026-11-08 04:20 | harness-adjudicate | DH-55 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| 3f3e7155 | 2026-11-08 04:21 | harness-groom | DH-213 | completed | 4m | 1.08M | 0.88M | 0.20M | 10k | – |
| b9ecd75e | 2026-11-08 04:22 | harness-groom | DH-214 | completed | 5m | 1.85M | 1.62M | 0.23M | 13k | – |
| 0161e153 | 2026-11-08 04:22 | harness-groom | DH-215 | completed | 6m | 1.36M | 1.14M | 0.22M | 14k | – |
| 0686029c | 2026-11-08 04:22 | harness-groom | DH-216 | failed | 6m | 1.32M | 1.11M | 0.21M | 12k | – |
| 42c2aec5 | 2026-11-08 04:23 | harness-task | DH-55 | failed | 7m | 1.77M | 1.38M | 0.39M | 8k | – |
| 3d1d3771 | 2026-11-08 04:26 | harness-adjudicate | DH-194 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| 265730ca | 2026-11-08 04:26 | harness-adjudicate | DH-51 | completed | 1m | 0.10M | 0.08M | 0.03M | 1k | – |
| a7a8e9bf | 2026-11-08 04:27 | harness-adjudicate | DH-208 | completed | 1m | 0.13M | 0.10M | 0.02M | 1k | – |
| 93db709f | 2026-11-08 04:28 | harness-task | DH-206 | completed | 13m | 4.31M | 3.94M | 0.37M | 13k | – |
| 074bde8e | 2026-11-08 04:28 | harness-task | DH-51 | failed | 18m | 4.04M | 3.56M | 0.48M | 11k | – |
| 5fe878a0 | 2026-11-08 04:29 | harness-adjudicate | DH-213 | completed | 1m | 0.18M | 0.16M | 0.02M | 2k | – |
| f35b41c9 | 2026-11-08 04:29 | harness-task | DH-194 | failed | 20m | 3.53M | 3.40M | 0.13M | 12k | – |
| a696a9e0 | 2026-11-08 04:29 | harness-task | DH-208 | failed | 14m | 2.67M | 2.38M | 0.29M | 12k | – |
| 2875e59f | 2026-11-08 04:30 | harness-adjudicate | DH-214 | completed | 1m | 0.18M | 0.15M | 0.03M | 2k | – |
| 291d1fa3 | 2026-11-08 04:33 | harness-adjudicate | DH-215 | completed | 1m | 0.16M | 0.14M | 0.02M | 2k | – |
| b1f861db | 2026-11-08 04:35 | harness-adjudicate | DH-216 | completed | 1m | 0.15M | 0.12M | 0.03M | 2k | – |
| 1f037a6b | 2026-11-08 04:37 | harness-groom | DH-216 | completed | 6m | 1.63M | 1.37M | 0.26M | 15k | – |
| 5586ec9e | 2026-11-08 04:39 | harness-task | DH-213 | completed | 19m | 8.09M | 7.58M | 0.51M | 22k | – |
| e2c21e19 | 2026-11-08 04:40 | harness-task | DH-52 | failed | 19m | 6.48M | 6.19M | 0.30M | 18k | – |
| 38657b5e | 2026-11-08 04:42 | harness-groom | DH-3 | completed | 4m | 1.04M | 0.89M | 0.15M | 7k | – |
| d57bf2bb | 2026-11-08 04:42 | harness-adjudicate | DH-206 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 073f9f0e | 2026-11-08 04:42 | harness-groom | DH-11 | failed | 6m | 1.77M | 1.49M | 0.28M | 15k | – |
| 920f09fc | 2026-11-08 04:43 | harness-groom | DH-30 | completed | 3m | 0.89M | 0.75M | 0.13M | 8k | – |
| 4cb1caca | 2026-11-08 04:44 | harness-adjudicate | DH-208 | completed | 1m | 0.10M | 0.08M | 0.02M | 1k | – |
| dd53a9ed | 2026-11-08 04:44 | harness-adjudicate | DH-216 | completed | 1m | 0.14M | 0.12M | 0.02M | 1k | – |
| e11b4e8f | 2026-11-08 04:45 | harness-task | DH-206 | completed | 19m | 5.61M | 5.36M | 0.25M | 15k | – |
| 723b2a9c | 2026-11-08 04:46 | harness-groom | DH-34 | failed | 3m | 0.90M | 0.78M | 0.12M | 6k | – |
| cf88eba4 | 2026-11-08 04:47 | harness-task | DH-208 | completed | 6m | 0.83M | 0.71M | 0.12M | 4k | – |
| 36f2b4c2 | 2026-11-08 04:47 | harness-groom | DH-42 | failed | 7m | 1.58M | 1.32M | 0.25M | 16k | – |
| cc97128f | 2026-11-08 04:47 | harness-adjudicate | DH-51 | completed | 1m | 0.24M | 0.21M | 0.03M | 2k | – |
| 9da434a8 | 2026-11-08 04:49 | harness-adjudicate | DH-11 | completed | 1m | 0.18M | 0.15M | 0.03M | 2k | – |
| cabb5360 | 2026-11-08 04:50 | harness-task | DH-51 | failed | 2m | 0.85M | 0.75M | 0.10M | 4k | – |
| 36d87876 | 2026-11-08 04:51 | harness-task | DH-181 | completed | 18m | 3.51M | 3.31M | 0.21M | 16k | – |
| 52baf0e8 | 2026-11-08 04:51 | harness-groom | DH-11 | failed | 2m | 0.46M | 0.36M | 0.10M | 4k | – |
| 2f9eb21f | 2026-11-08 04:52 | harness-groom | DH-53 | completed | 5m | 1.99M | 1.70M | 0.29M | 13k | – |
| ab65e31e | 2026-11-08 04:52 | harness-groom | DH-34 | completed | 4m | 1.22M | 1.06M | 0.16M | 10k | – |
| eb634ce8 | 2026-11-08 04:53 | harness-task | DH-51 | failed | 18m | 2.89M | 2.73M | 0.16M | 8k | – |
| 42cad46b | 2026-11-08 04:54 | harness-groom | DH-73 | completed | 3m | 0.94M | 0.81M | 0.13M | 7k | – |
| e2f1ac0d | 2026-11-08 04:54 | harness-task | DH-194 | failed | 16m | 4.17M | 3.99M | 0.18M | 10k | – |
| db2f7e06 | 2026-11-08 04:55 | harness-adjudicate | DH-42 | completed | 2m | 0.12M | 0.10M | 0.02M | 3k | – |
| 14e212bf | 2026-11-08 04:58 | harness-adjudicate | DH-34 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| c4444986 | 2026-11-08 04:58 | harness-groom | DH-42 | failed | 6m | 1.32M | 1.08M | 0.24M | 13k | – |
| f794e095 | 2026-11-08 04:59 | harness-adjudicate | DH-213 | completed | 1m | 0.13M | 0.11M | 0.03M | 2k | – |
| 9ec1df80 | 2026-11-08 05:00 | harness-adjudicate | DH-53 | completed | 2m | 0.14M | 0.11M | 0.02M | 2k | – |
| cd804950 | 2026-11-08 05:01 | harness-adjudicate | DH-52 | completed | 1m | 0.16M | 0.13M | 0.02M | 1k | – |
| 0ed2122c | 2026-11-08 05:02 | harness-task | DH-213 | failed | 12m | 3.28M | 3.03M | 0.25M | 12k | – |
| 11ee3f41 | 2026-11-08 05:03 | harness-adjudicate | DH-73 | completed | 1m | 0.14M | 0.12M | 0.02M | 1k | – |
| 291db454 | 2026-11-08 05:03 | harness-task | DH-52 | failed | 16m | 3.88M | 3.50M | 0.38M | 14k | – |
| 1359b277 | 2026-11-08 05:04 | harness-adjudicate | DH-206 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| b6a360af | 2026-11-08 05:05 | harness-groom | DH-219 | completed | 4m | 1.09M | 0.93M | 0.17M | 9k | – |
| 6b15d856 | 2026-11-08 05:05 | harness-groom | DH-220 | failed | 4m | 1.23M | 1.05M | 0.18M | 9k | – |
| 336de28f | 2026-11-08 05:05 | harness-groom | DH-221 | completed | 4m | 1.13M | 0.98M | 0.16M | 8k | – |
| f52ab07a | 2026-11-08 05:05 | harness-groom | DH-222 | completed | 4m | 1.10M | 0.93M | 0.17M | 9k | – |
| e9c2741e | 2026-11-08 05:05 | harness-groom | DH-171 | completed | 4m | 0.96M | 0.79M | 0.17M | 7k | – |
| 0a9f71fe | 2026-11-08 05:05 | harness-adjudicate | DH-42 | completed | 1m | 0.15M | 0.12M | 0.02M | 2k | – |
| 497e3b51 | 2026-11-08 05:05 | harness-groom | DH-53 | completed | 4m | 1.37M | 1.19M | 0.18M | 9k | – |
| f6e94a4a | 2026-11-08 05:07 | harness-groom | DH-173 | completed | 5m | 1.83M | 1.54M | 0.29M | 11k | – |
| e6c9fa01 | 2026-11-08 05:08 | harness-groom | DH-73 | completed | 2m | 0.35M | 0.28M | 0.07M | 3k | – |
| 7951c43b | 2026-11-08 05:08 | harness-groom | DH-176 | completed | 2m | 0.45M | 0.40M | 0.05M | 4k | – |
| 0ad140f9 | 2026-11-08 05:08 | harness-task | DH-206 | completed | 7m | 1.43M | 1.33M | 0.11M | 7k | – |
| a8f9b75d | 2026-11-08 05:08 | harness-groom | DH-42 | failed | 5m | 1.53M | 1.27M | 0.26M | 13k | – |
| 26ea821c | 2026-11-08 05:09 | harness-adjudicate | DH-219 | completed | 1m | 0.13M | 0.11M | 0.03M | 2k | – |
| 23874151 | 2026-11-08 05:10 | harness-adjudicate | DH-181 | completed | 1m | 0.13M | 0.11M | 0.02M | 1k | – |
| 574d4f32 | 2026-11-08 05:11 | harness-task | DH-194 | completed | 6m | 1.73M | 1.59M | 0.14M | 9k | – |
| d053e5ba | 2026-11-08 05:11 | harness-adjudicate | DH-222 | completed | 1m | 0.17M | 0.14M | 0.03M | 2k | – |
| a32781f4 | 2026-11-08 05:13 | harness-task | DH-51 | failed | 13m | – | – | – | – | – |
| fc5d6d56 | 2026-11-08 05:13 | harness-adjudicate | DH-221 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 15d63e81 | 2026-11-08 05:13 | harness-groom | DH-171 | completed | 3m | 0.85M | 0.73M | 0.12M | 7k | – |
| 9ad285f4 | 2026-11-08 05:13 | harness-task | DH-181 | failed | 11m | 3.63M | 3.34M | 0.29M | 13k | – |
| 43a02bfc | 2026-11-08 05:14 | harness-adjudicate | DH-213 | completed | 1m | 0.10M | 0.07M | 0.02M | 1k | – |
| a6528a14 | 2026-11-08 05:14 | harness-adjudicate | DH-42 | completed | 1m | 0.20M | 0.17M | 0.03M | 3k | – |
| b2663336 | 2026-11-08 05:14 | harness-adjudicate | DH-220 | completed | 1m | 0.11M | 0.09M | 0.02M | 2k | – |
| 146d441a | 2026-11-08 05:16 | harness-adjudicate | DH-53 | completed | 1m | 0.13M | 0.10M | 0.03M | 2k | – |
| be646a24 | 2026-11-08 05:16 | harness-groom | DH-220 | completed | 4m | 0.96M | 0.81M | 0.15M | 7k | – |
| 5e9df047 | 2026-11-08 05:16 | harness-task | DH-213 | completed | 9m | 2.31M | 2.10M | 0.20M | 9k | – |
| 722db838 | 2026-11-08 05:17 | harness-groom | DH-42 | completed | 4m | 1.03M | 0.85M | 0.18M | 10k | – |
| d55f4be0 | 2026-11-08 05:18 | harness-adjudicate | DH-173 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| 6736a7e3 | 2026-11-08 05:20 | harness-adjudicate | DH-52 | completed | 1m | 0.21M | 0.18M | 0.03M | 2k | – |
| 1d56c15d | 2026-11-08 05:21 | harness-adjudicate | DH-220 | completed | 1m | 0.10M | 0.09M | 0.01M | 1k | – |
| ca4dd7ab | 2026-11-08 05:21 | harness-groom | DH-190 | completed | 3m | 0.84M | 0.72M | 0.12M | 7k | – |
| f087c1be | 2026-11-08 05:22 | harness-adjudicate | DH-42 | completed | 1m | 0.16M | 0.13M | 0.02M | 2k | – |
| 739fcc59 | 2026-11-08 05:22 | harness-task | DH-52 | failed | 5m | – | – | – | – | – |
| 6f0b2745 | 2026-11-08 05:22 | harness-groom | DH-192 | completed | 5m | 1.54M | 1.28M | 0.26M | 12k | – |
| e7a681bd | 2026-11-08 05:22 | harness-groom | DH-173 | completed | 3m | 0.92M | 0.76M | 0.16M | 7k | – |
| c7553c90 | 2026-11-08 05:23 | harness-groom | DH-10 | failed | 5m | 1.75M | 1.50M | 0.26M | 13k | – |
| 015ed42c | 2026-11-08 05:23 | harness-groom | DH-221 | completed | 3m | 0.96M | 0.79M | 0.17M | 7k | – |
| 60725b73 | 2026-11-08 05:24 | harness-groom | DH-222 | completed | 3m | 0.83M | 0.67M | 0.16M | 7k | – |
| ee7afb0f | 2026-11-08 05:25 | harness-adjudicate | DH-190 | completed | 1m | 0.20M | 0.17M | 0.03M | 2k | – |
| c51b1ccd | 2026-11-08 05:25 | harness-task | DH-34 | failed | 3m | – | – | – | – | – |
| 92c61e14 | 2026-11-08 05:25 | harness-adjudicate | DH-181 | completed | 1m | 0.13M | 0.11M | 0.02M | 1k | – |
| 168d1bab | 2026-11-08 05:27 | harness-adjudicate | DH-173 | completed | 1m | 0.13M | 0.09M | 0.04M | 2k | – |
| 9c10bd70 | 2026-11-08 05:28 | harness-adjudicate | DH-222 | completed | 1m | 0.18M | 0.16M | 0.02M | 1k | – |
| 91bb1ab2 | 2026-11-08 05:30 | harness-adjudicate | DH-192 | completed | 1m | 0.13M | 0.11M | 0.02M | 2k | – |
| c6690553 | 2026-11-08 05:31 | harness-adjudicate | DH-10 | completed | 1m | 0.16M | 0.13M | 0.02M | 2k | – |
| 9c720cfa | 2026-11-08 05:33 | harness-groom | DH-10 | failed | 4m | 1.52M | 1.27M | 0.25M | 12k | – |
| 3ac08164 | 2026-11-08 05:37 | harness-adjudicate | DH-10 | completed | 1m | 0.10M | 0.08M | 0.02M | 3k | – |
| 162f67ef | 2026-11-08 05:49 | harness-groom | DH-223 | completed | 3m | 1.05M | 0.91M | 0.14M | 7k | – |
| 6dfe238e | 2026-11-08 05:53 | harness-adjudicate | DH-223 | completed | 1m | 0.16M | 0.14M | 0.02M | 2k | – |
| 6cb01a70 | 2026-11-08 05:55 | harness-task | DH-223 | failed | 14m | 7.28M | 6.81M | 0.47M | 21k | – |
| b2af6768 | 2026-11-08 06:10 | harness-adjudicate | DH-223 | completed | 1m | 0.10M | 0.07M | 0.02M | 1k | – |
| 00f96c32 | 2026-11-08 06:11 | harness-task | DH-223 | failed | 7m | 2.34M | 2.06M | 0.28M | 12k | – |
| 2f33ae12 | 2026-11-08 06:19 | harness-adjudicate | DH-223 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| a32e57a6 | 2026-11-08 06:21 | harness-task | DH-223 | failed | 6m | 1.79M | 1.63M | 0.16M | 9k | – |
| de773be5 | 2026-11-08 06:27 | harness-adjudicate | DH-223 | completed | 0m | 0.08M | 0.06M | 0.02M | 1k | – |
| 5c2e464d | 2026-11-08 06:29 | harness-task | DH-223 | completed | 4m | 0.86M | 0.77M | 0.10M | 5k | – |
| 8e853118 | 2026-11-08 06:37 | harness-selftest | (no task) | failed | 1m | – | – | – | – | – |
| 0d902f1d | 2026-11-08 06:39 | harness-selftest | (no task) | failed | 2m | – | – | – | – | – |
| 397b1ff6 | 2026-11-08 06:44 | harness-selftest | (no task) | completed | 1m | – | – | – | – | – |
| 6dfcd442 | 2026-11-08 06:46 | harness-adjudicate | DH-213 | completed | 1m | 0.23M | 0.20M | 0.02M | 2k | – |
| 5ab1e712 | 2026-11-08 06:47 | harness-task | DH-213 | completed | 4m | 0.93M | 0.80M | 0.13M | 4k | – |
| 401ef758 | 2026-11-08 06:48 | harness-task | DH-181 | completed | 11m | 1.62M | 1.39M | 0.23M | 8k | – |
| a16876d4 | 2026-11-08 06:48 | harness-task | DH-52 | completed | 8m | 1.36M | 1.22M | 0.13M | 6k | – |
| 7408238d | 2026-11-08 06:48 | harness-task | DH-34 | failed | 7m | 1.19M | 0.96M | 0.22M | 6k | – |
| 252291de | 2026-11-08 06:49 | harness-task | DH-51 | failed | 19m | 2.72M | 2.58M | 0.14M | 9k | – |
| ba7fefa9 | 2026-11-08 06:50 | harness-task | DH-208 | completed | 7m | 1.26M | 1.10M | 0.16M | 6k | – |
| e8f7a3a9 | 2026-11-08 06:52 | harness-groom | DH-192 | completed | 4m | 1.36M | 1.18M | 0.18M | 9k | – |
| 5c353d43 | 2026-11-08 06:52 | harness-groom | DH-10 | completed | 3m | 1.13M | 0.96M | 0.17M | 8k | – |
| c8cbba73 | 2026-11-08 06:54 | harness-groom | DH-224 | completed | 4m | 1.19M | 1.02M | 0.17M | 8k | – |
| 5ec16187 | 2026-11-08 06:56 | harness-adjudicate | DH-10 | completed | 1m | 0.17M | 0.15M | 0.02M | 1k | – |
| 4373e574 | 2026-11-08 06:57 | harness-task | DH-52 | failed | 2m | 0.92M | 0.79M | 0.13M | 5k | – |
| 8f32910b | 2026-11-08 06:57 | harness-adjudicate | DH-34 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| 5f854a4f | 2026-11-08 06:58 | harness-adjudicate | DH-192 | completed | 1m | 0.13M | 0.11M | 0.02M | 1k | – |
| c8d076fa | 2026-11-08 06:58 | harness-task | DH-208 | completed | 6m | 1.10M | 0.96M | 0.13M | 5k | – |
| 071e8a02 | 2026-11-08 06:59 | harness-task | DH-34 | failed | 5m | 0.77M | 0.64M | 0.13M | 5k | – |
| 6c904550 | 2026-11-08 06:59 | harness-adjudicate | DH-181 | completed | 1m | 0.13M | 0.11M | 0.02M | 1k | – |
| 4820b68b | 2026-11-08 06:59 | harness-adjudicate | DH-224 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 293e59d1 | 2026-11-08 07:00 | harness-task | DH-52 | completed | 10m | 1.56M | 1.41M | 0.15M | 7k | – |
| 221fba1c | 2026-11-08 07:01 | harness-groom | DH-13 | completed | 3m | 0.99M | 0.85M | 0.14M | 6k | – |
| 69f926c5 | 2026-11-08 07:02 | harness-groom | DH-25 | completed | 4m | 1.11M | 0.94M | 0.17M | 9k | – |
| d53301a3 | 2026-11-08 07:02 | harness-groom | DH-192 | completed | 3m | 1.00M | 0.83M | 0.17M | 7k | – |
| d9906221 | 2026-11-08 07:02 | harness-groom | DH-65 | completed | 5m | 1.81M | 1.59M | 0.21M | 11k | – |
| f6635576 | 2026-11-08 07:02 | harness-task | DH-181 | completed | 10m | 2.10M | 1.84M | 0.26M | 8k | – |
| 5798275a | 2026-11-08 07:04 | harness-adjudicate | DH-34 | completed | 1m | 0.13M | 0.10M | 0.02M | 1k | – |
| f663be52 | 2026-11-08 07:05 | harness-adjudicate | DH-13 | completed | 1m | 0.09M | 0.06M | 0.03M | 1k | – |
| 5bd3aacb | 2026-11-08 07:06 | harness-task | DH-208 | completed | 6m | 0.87M | 0.74M | 0.14M | 5k | – |
| cfc339c3 | 2026-11-08 07:06 | harness-task | DH-34 | failed | 2m | 0.73M | 0.65M | 0.08M | 3k | – |
| 1866efd6 | 2026-11-08 07:07 | harness-adjudicate | DH-192 | completed | 1m | 0.19M | 0.17M | 0.02M | 2k | – |
| 7edd98f3 | 2026-11-08 07:09 | harness-adjudicate | DH-25 | completed | 1m | 0.22M | 0.20M | 0.02M | 2k | – |
| bce9e8e3 | 2026-11-08 07:09 | harness-task | DH-51 | failed | 14m | 3.28M | 3.12M | 0.16M | 9k | – |
| bd95df17 | 2026-11-08 07:10 | harness-task | DH-34 | failed | 6m | 0.77M | 0.67M | 0.10M | 5k | – |
| 7e2bc1be | 2026-11-08 07:11 | harness-adjudicate | DH-65 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| 19dfb2b4 | 2026-11-08 07:11 | harness-groom | DH-123 | completed | 5m | 1.84M | 1.57M | 0.27M | 11k | – |
| cae2856e | 2026-11-08 07:13 | harness-groom | DH-125 | completed | 4m | 1.23M | 1.04M | 0.19M | 8k | – |
| ade6659d | 2026-11-08 07:13 | harness-task | DH-208 | completed | 7m | 1.03M | 0.88M | 0.15M | 5k | – |
| 4a8c192d | 2026-11-08 07:13 | harness-groom | DH-127 | completed | 3m | 0.94M | 0.77M | 0.17M | 8k | – |
| 9eae7c24 | 2026-11-08 07:13 | harness-task | DH-181 | completed | 7m | 1.21M | 1.08M | 0.13M | 6k | – |
| bfe550bb | 2026-11-08 07:16 | harness-adjudicate | DH-123 | completed | 1m | 0.15M | 0.13M | 0.02M | 2k | – |
| 8235f9b9 | 2026-11-08 07:18 | harness-adjudicate | DH-125 | completed | 1m | 0.16M | 0.14M | 0.02M | 2k | – |
| bdb6e996 | 2026-11-08 07:20 | harness-adjudicate | DH-127 | completed | 1m | 0.09M | 0.08M | 0.02M | 2k | – |
| eb51850c | 2026-11-08 07:21 | harness-task | DH-181 | completed | 5m | 1.40M | 1.28M | 0.12M | 8k | – |
| 081898c2 | 2026-11-08 07:22 | harness-groom | DH-128 | completed | 3m | 1.10M | 0.94M | 0.16M | 7k | – |
| fb874f00 | 2026-11-08 07:22 | harness-groom | DH-129 | completed | 3m | 0.95M | 0.76M | 0.19M | 6k | – |
| 185084bf | 2026-11-08 07:22 | harness-groom | DH-132 | completed | 4m | 1.57M | 1.25M | 0.32M | 10k | – |
| 61f8981c | 2026-11-08 07:25 | harness-task | DH-51 | failed | 3m | – | – | – | – | – |
| c3141c72 | 2026-11-08 07:25 | harness-adjudicate | DH-128 | completed | 1m | 0.11M | 0.10M | 0.02M | 2k | – |
| 2da26348 | 2026-11-08 07:26 | harness-adjudicate | DH-129 | completed | 1m | 0.11M | 0.09M | 0.01M | 1k | – |
| 6181f86a | 2026-11-08 07:28 | harness-adjudicate | DH-132 | failed | 0m | – | – | – | – | – |
| bf01f394 | 2026-11-08 07:29 | harness-groom | DH-236 | completed | 3m | 0.87M | 0.71M | 0.16M | 7k | – |
| bca6178a | 2026-11-08 07:30 | harness-groom | DH-192 | completed | 3m | 1.12M | 0.95M | 0.17M | 8k | – |
| ca130fb9 | 2026-11-08 07:30 | harness-task | DH-214 | failed | 8m | 1.67M | 1.39M | 0.28M | 9k | – |
| 51d54c2d | 2026-11-08 07:31 | harness-groom | DH-236 | completed | 5m | 1.52M | 1.29M | 0.23M | 10k | – |
| 122f802f | 2026-11-08 07:31 | harness-task | DH-181 | completed | 16m | 4.11M | 3.77M | 0.34M | 13k | – |
| f7db542e | 2026-11-08 07:31 | harness-groom | DH-25 | completed | 4m | 1.20M | 1.00M | 0.20M | 9k | – |
| 8d9a0a73 | 2026-11-08 07:31 | harness-adjudicate | DH-34 | completed | 1m | 0.13M | 0.09M | 0.04M | 1k | – |
| 37f60855 | 2026-11-08 07:32 | harness-task | DH-10 | failed | 14m | 2.08M | 1.81M | 0.27M | 11k | – |
| d02694f4 | 2026-11-08 07:33 | harness-adjudicate | DH-236 | completed | 1m | 0.08M | 0.07M | 0.01M | 1k | – |
| f388328f | 2026-11-08 07:33 | harness-task | DH-51 | failed | 32m | 7.33M | 7.14M | 0.19M | 14k | – |
| aaa59946 | 2026-11-08 07:33 | harness-task | DH-34 | failed | 11m | 0.97M | 0.80M | 0.17M | 6k | – |
| 9a78f82c | 2026-11-08 07:33 | harness-task | DH-208 | completed | 9m | 0.90M | 0.77M | 0.13M | 5k | – |
| 269f632a | 2026-11-08 07:34 | harness-adjudicate | DH-192 | completed | 1m | 0.15M | 0.13M | 0.02M | 2k | – |
| fc8265af | 2026-11-08 07:35 | harness-task | DH-236 | completed | 17m | 4.64M | 4.41M | 0.23M | 13k | – |
| 3fceb9ba | 2026-11-08 07:37 | harness-adjudicate | DH-25 | completed | 1m | 0.14M | 0.12M | 0.02M | 2k | – |
| 3a43ff01 | 2026-11-08 07:39 | harness-adjudicate | DH-214 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| 67cd2ab7 | 2026-11-08 07:39 | harness-groom | DH-132 | completed | 5m | 1.56M | 1.32M | 0.24M | 9k | – |
| b368189d | 2026-11-08 07:39 | harness-groom | DH-236 | completed | 3m | 0.86M | 0.69M | 0.16M | 6k | – |
| 6a6f83af | 2026-11-08 07:40 | harness-groom | DH-135 | completed | 7m | 1.77M | 1.47M | 0.29M | 13k | – |
| f926bc15 | 2026-11-08 07:42 | harness-task | DH-214 | failed | 18m | 2.14M | 1.82M | 0.32M | 11k | – |
| fefe78b3 | 2026-11-08 07:43 | harness-adjudicate | DH-236 | completed | 1m | 0.15M | 0.13M | 0.02M | 2k | – |
| b497be5a | 2026-11-08 07:44 | harness-adjudicate | DH-208 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| 34117625 | 2026-11-08 07:45 | harness-adjudicate | DH-34 | completed | 1m | 0.13M | 0.10M | 0.02M | 1k | – |
| 3e3a8945 | 2026-11-08 07:46 | harness-adjudicate | DH-132 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 50e90856 | 2026-11-08 07:46 | harness-task | DH-208 | completed | 5m | 0.64M | 0.54M | 0.10M | 4k | – |
| 28fd34af | 2026-11-08 07:47 | harness-adjudicate | DH-10 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| d252603b | 2026-11-08 07:47 | harness-task | DH-34 | failed | 2m | 0.59M | 0.52M | 0.07M | 3k | – |
| 46865535 | 2026-11-08 07:48 | harness-adjudicate | DH-181 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| 17e74202 | 2026-11-08 07:48 | harness-adjudicate | DH-135 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| d691840a | 2026-11-08 07:48 | harness-groom | DH-137 | completed | 3m | 0.79M | 0.66M | 0.13M | 6k | – |
| 2eac6490 | 2026-11-08 07:50 | harness-task | DH-10 | failed | 16m | 3.07M | 2.73M | 0.34M | 12k | – |
| f96ef11b | 2026-11-08 07:50 | harness-groom | DH-140 | completed | 4m | 1.09M | 0.88M | 0.21M | 8k | – |
| 1f829d6d | 2026-11-08 07:51 | harness-task | DH-181 | completed | 20m | 2.97M | 2.67M | 0.30M | 11k | – |
| acf49cae | 2026-11-08 07:51 | harness-groom | DH-144 | completed | 2m | 0.52M | 0.45M | 0.07M | 4k | – |
| c172a222 | 2026-11-08 07:51 | harness-task | DH-34 | failed | 12m | 1.02M | 0.80M | 0.23M | 7k | – |
| 83e5fb9a | 2026-11-08 07:52 | harness-adjudicate | DH-137 | completed | 1m | 0.13M | 0.11M | 0.01M | 1k | – |
| 3f6660ee | 2026-11-08 07:54 | harness-groom | DH-146 | completed | 3m | 0.86M | 0.70M | 0.16M | 6k | – |
| 3cafa80b | 2026-11-08 07:55 | harness-task | DH-236 | failed | 26m | – | – | – | – | – |
| bf9ece56 | 2026-11-08 07:55 | harness-groom | DH-148 | completed | 5m | 0.93M | 0.76M | 0.17M | 8k | – |
| 7e4ab9c6 | 2026-11-08 07:55 | harness-adjudicate | DH-140 | completed | 1m | 0.13M | 0.11M | 0.02M | 1k | – |
| d7f22f19 | 2026-11-08 07:58 | harness-groom | DH-150 | completed | 4m | 0.80M | 0.65M | 0.16M | 7k | – |
| 6232aa7b | 2026-11-08 07:58 | harness-adjudicate | DH-146 | completed | 2m | 0.11M | 0.09M | 0.02M | 1k | – |
| 972c1707 | 2026-11-08 08:01 | harness-adjudicate | DH-214 | completed | 1m | 0.09M | 0.07M | 0.03M | 1k | – |
| a71cba80 | 2026-11-08 08:01 | harness-adjudicate | DH-148 | completed | 1m | 0.13M | 0.11M | 0.02M | 3k | – |
| e5bacf42 | 2026-11-08 08:04 | harness-task | DH-214 | failed | 13m | 2.65M | 2.32M | 0.33M | 13k | – |
| 6fcc3ff9 | 2026-11-08 08:04 | harness-adjudicate | DH-150 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| d0253c50 | 2026-11-08 08:04 | harness-adjudicate | DH-34 | completed | 1m | 0.10M | 0.07M | 0.02M | 1k | – |
| f03da46e | 2026-11-08 08:04 | harness-groom | DH-184 | completed | 3m | 0.78M | 0.62M | 0.16M | 7k | – |
| 8e073ac7 | 2026-11-08 08:06 | harness-task | DH-51 | failed | 4m | 1.22M | 1.11M | 0.11M | 5k | – |
| 3f633ea2 | 2026-11-08 08:06 | harness-task | DH-236 | completed | 8m | 1.47M | 1.35M | 0.12M | 6k | – |
| 10ffd343 | 2026-11-08 08:06 | harness-groom | DH-146 | completed | 2m | 0.46M | 0.38M | 0.08M | 4k | – |
| d8cbec62 | 2026-11-08 08:06 | harness-groom | DH-186 | completed | 4m | 0.91M | 0.76M | 0.15M | 7k | – |
| 23caee41 | 2026-11-08 08:06 | harness-task | DH-34 | failed | 9m | 0.99M | 0.79M | 0.20M | 6k | – |
| 9dac3be0 | 2026-11-08 08:06 | harness-groom | DH-188 | completed | 4m | 0.73M | 0.62M | 0.11M | 7k | – |
| a37efa00 | 2026-11-08 08:07 | harness-adjudicate | DH-10 | completed | 1m | 0.15M | 0.12M | 0.03M | 1k | – |
| d57c16be | 2026-11-08 08:08 | harness-adjudicate | DH-184 | completed | 2m | 0.20M | 0.18M | 0.02M | 2k | – |
| b6cbc244 | 2026-11-08 08:09 | harness-task | DH-10 | cancelled | 11m | – | – | – | – | – |
| ecb62a1d | 2026-11-08 08:11 | harness-adjudicate | DH-186 | completed | 1m | 0.20M | 0.17M | 0.03M | 1k | – |
| e51271b8 | 2026-11-08 08:11 | harness-task | DH-51 | failed | 9m | – | – | – | – | – |
| 2d0d977c | 2026-11-08 08:11 | harness-adjudicate | DH-181 | completed | 1m | 0.16M | 0.14M | 0.02M | 1k | – |
| 830759a1 | 2026-11-08 08:13 | harness-adjudicate | DH-188 | completed | 1m | 0.16M | 0.14M | 0.02M | 1k | – |
| 7cefa467 | 2026-11-08 08:15 | harness-groom | DH-189 | completed | 3m | 0.90M | 0.77M | 0.13M | 8k | – |
| 2776665a | 2026-11-08 08:15 | harness-groom | DH-193 | completed | 2m | 0.53M | 0.47M | 0.07M | 4k | – |
| b671d180 | 2026-11-08 08:15 | harness-task | DH-181 | failed | 5m | – | – | – | – | – |
| f26c8462 | 2026-11-08 08:15 | harness-groom | DH-198 | completed | 2m | 0.45M | 0.39M | 0.06M | 4k | – |
| 0505fb45 | 2026-11-08 08:17 | harness-adjudicate | DH-214 | completed | 1m | 0.08M | 0.06M | 0.02M | 1k | – |
| 0d804de4 | 2026-11-08 08:18 | harness-groom | DH-199 | failed | 2m | – | – | – | – | – |
| 36adf73e | 2026-11-08 08:19 | harness-groom | DH-200 | failed | 1m | – | – | – | – | – |
| 62aafb70 | 2026-11-08 08:19 | harness-adjudicate | DH-189 | completed | 1m | 0.16M | 0.14M | 0.02M | 2k | – |
| fb9e8ba9 | 2026-11-08 08:19 | harness-task | DH-214 | failed | 1m | – | – | – | – | – |
| c844fc32 | 2026-11-08 08:21 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| ae716750 | 2026-11-08 08:22 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| ab17303a | 2026-11-08 08:22 | harness-selftest | (no task) | cancelled | 25m | – | – | – | – | – |
| 28a906d9 | 2026-11-08 08:23 | harness-selftest | (no task) | completed | 1m | – | – | – | – | – |
| e4434200 | 2026-11-08 08:25 | harness-task | DH-10 | failed | 5m | 1.45M | 1.27M | 0.18M | 8k | – |
| 42c93e8f | 2026-11-08 08:25 | harness-adjudicate | DH-34 | completed | 1m | 0.10M | 0.08M | 0.02M | 1k | – |
| 34fccee7 | 2026-11-08 08:26 | harness-task | DH-51 | failed | 28m | 3.74M | 3.58M | 0.16M | 9k | – |
| 7f3d80e3 | 2026-11-08 08:27 | harness-task | DH-34 | failed | 6m | 0.76M | 0.62M | 0.15M | 4k | – |
| 93a78777 | 2026-11-08 08:27 | harness-task | DH-214 | failed | 13m | 2.01M | 1.75M | 0.26M | 12k | – |
| a0939d65 | 2026-11-08 08:29 | harness-task | DH-181 | completed | 31m | 5.23M | 4.83M | 0.40M | 14k | – |
| 8012cf61 | 2026-11-08 08:30 | harness-task | DH-153 | failed | 29m | 2.08M | 1.94M | 0.14M | 8k | – |
| 3fde9843 | 2026-11-08 08:30 | harness-groom | DH-189 | completed | 4m | 1.10M | 0.94M | 0.16M | 6k | – |
| ae243c62 | 2026-11-08 08:30 | harness-groom | DH-199 | completed | 3m | 0.49M | 0.43M | 0.06M | 4k | – |
| 881b04dc | 2026-11-08 08:31 | harness-groom | DH-200 | completed | 3m | 0.50M | 0.43M | 0.07M | 4k | – |
| 5c263caa | 2026-11-08 08:33 | harness-task | DH-10 | failed | 9m | 0.91M | 0.79M | 0.11M | 7k | – |
| fea64bb6 | 2026-11-08 08:34 | harness-adjudicate | DH-34 | completed | 1m | 0.13M | 0.10M | 0.02M | 1k | – |
| 166438b3 | 2026-11-08 08:35 | harness-groom | DH-202 | completed | 4m | 0.98M | 0.83M | 0.15M | 7k | – |
| 68b86711 | 2026-11-08 08:35 | harness-adjudicate | DH-189 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 60dbe83c | 2026-11-08 08:37 | harness-task | DH-34 | failed | 3m | 0.73M | 0.65M | 0.08M | 3k | – |
| a19ab530 | 2026-11-08 08:38 | harness-groom | DH-203 | completed | 2m | 0.60M | 0.53M | 0.07M | 4k | – |
| d18a8a0f | 2026-11-08 08:38 | harness-groom | DH-204 | failed | 2m | 0.53M | 0.44M | 0.09M | 4k | – |
| 5cc619ef | 2026-11-08 08:40 | harness-adjudicate | DH-202 | completed | 1m | 0.13M | 0.11M | 0.02M | 1k | – |
| 92b9a4c6 | 2026-11-08 08:41 | harness-task | DH-214 | failed | 9m | 1.16M | 1.00M | 0.16M | 7k | – |
| f75ddba9 | 2026-11-08 08:42 | harness-groom | DH-204 | completed | 5m | 1.22M | 1.07M | 0.14M | 9k | – |
| aabc95fa | 2026-11-08 08:43 | harness-groom | DH-209 | completed | 3m | 0.49M | 0.40M | 0.09M | 4k | – |
| 93c556ec | 2026-11-08 08:43 | harness-groom | DH-34 | completed | 3m | 1.10M | 0.96M | 0.14M | 7k | – |
| a0fcff0b | 2026-11-08 08:44 | harness-groom | DH-210 | completed | 2m | 0.41M | 0.36M | 0.05M | 4k | – |
| 51b5e5f9 | 2026-11-08 08:44 | harness-groom | DH-218 | completed | 3m | 0.88M | 0.73M | 0.14M | 6k | – |
| f18a6c8b | 2026-11-08 08:44 | harness-task | DH-224 | failed | 11m | – | – | – | – | – |
| 2b523b6d | 2026-11-08 08:46 | harness-task | DH-25 | failed | 24m | 6.55M | 6.36M | 0.19M | 19k | – |
| d5d6131e | 2026-11-08 08:47 | harness-groom | DH-211 | completed | 4m | 1.18M | 1.02M | 0.16M | 8k | – |
| 99ede37d | 2026-11-08 08:47 | harness-adjudicate | DH-34 | completed | 1m | 0.17M | 0.16M | 0.02M | 1k | – |
| b3fbb3f9 | 2026-11-08 08:48 | harness-adjudicate | DH-218 | completed | 1m | 0.12M | 0.11M | 0.01M | 1k | – |
| 7450f58f | 2026-11-08 08:48 | harness-groom | DH-212 | completed | 2m | 0.46M | 0.41M | 0.06M | 4k | – |
| 1db39372 | 2026-11-08 08:50 | harness-groom | DH-10 | failed | 6m | 1.65M | 1.45M | 0.19M | 12k | – |
| 41d74144 | 2026-11-08 08:51 | harness-adjudicate | DH-204 | completed | 1m | 0.19M | 0.17M | 0.02M | 2k | – |
| 4463f8d5 | 2026-11-08 08:53 | harness-task | DH-214 | failed | 10m | 1.43M | 1.25M | 0.18M | 7k | – |
| 314c8afd | 2026-11-08 08:54 | harness-task | DH-218 | cancelled | 1m | – | – | – | – | – |
| f97ae2e8 | 2026-11-08 08:54 | harness-adjudicate | DH-211 | completed | 2m | 0.11M | 0.10M | 0.02M | 1k | – |
| b7b5d4db | 2026-11-08 08:58 | harness-adjudicate | DH-10 | completed | 1m | 0.12M | 0.09M | 0.03M | 2k | – |
| ce69b228 | 2026-11-08 09:00 | harness-groom | DH-217 | completed | 3m | 0.86M | 0.70M | 0.16M | 5k | – |
| d48821ca | 2026-11-08 09:00 | harness-groom | DH-225 | completed | 2m | 0.50M | 0.42M | 0.08M | 4k | – |
| 8f9d84f4 | 2026-11-08 09:01 | harness-groom | DH-226 | completed | 3m | 1.09M | 0.94M | 0.15M | 8k | – |
| 0c84ee12 | 2026-11-08 09:04 | harness-adjudicate | DH-217 | completed | 1m | 0.10M | 0.08M | 0.02M | 1k | – |
| a3f775b5 | 2026-11-08 09:04 | harness-groom | DH-227 | completed | 2m | 0.82M | 0.69M | 0.13M | 5k | – |
| 85101f04 | 2026-11-08 09:05 | harness-adjudicate | DH-226 | completed | 1m | 0.11M | 0.08M | 0.03M | 1k | – |
| 7fbb8a33 | 2026-11-08 09:07 | harness-adjudicate | DH-227 | completed | 1m | 0.08M | 0.07M | 0.01M | 1k | – |
| d1cc0e9f | 2026-11-08 09:07 | harness-groom | DH-228 | completed | 3m | 0.55M | 0.47M | 0.08M | 5k | – |
| d9a86831 | 2026-11-08 09:10 | harness-groom | DH-229 | completed | 3m | 1.37M | 1.14M | 0.22M | 9k | – |
| 73a63591 | 2026-11-08 09:10 | harness-groom | DH-230 | completed | 3m | 1.01M | 0.85M | 0.16M | 8k | – |
| 70cfabdc | 2026-11-08 09:11 | harness-groom | DH-231 | completed | 2m | 0.88M | 0.72M | 0.16M | 7k | – |
| 488d1e38 | 2026-11-08 09:11 | harness-groom | DH-228 | completed | 3m | 0.91M | 0.77M | 0.14M | 7k | – |
| 2dd0639a | 2026-11-08 09:12 | harness-groom | DH-248 | completed | 4m | 1.06M | 0.89M | 0.17M | 10k | – |
| 5d873e51 | 2026-11-08 09:14 | harness-adjudicate | DH-229 | completed | 1m | 0.14M | 0.12M | 0.02M | 1k | – |
| a8e9eed3 | 2026-11-08 09:15 | harness-adjudicate | DH-230 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 2a6eb410 | 2026-11-08 09:15 | harness-groom | DH-231 | completed | 2m | 0.77M | 0.63M | 0.14M | 6k | – |
| 3044a1c8 | 2026-11-08 09:17 | harness-groom | DH-249 | completed | 4m | 1.37M | 1.16M | 0.21M | 13k | – |
| 8637e440 | 2026-11-08 09:17 | harness-groom | DH-232 | completed | 3m | 1.04M | 0.89M | 0.15M | 7k | – |
| 7059305d | 2026-11-08 09:17 | harness-groom | DH-250 | completed | 3m | 1.15M | 1.01M | 0.14M | 9k | – |
| c30c6650 | 2026-11-08 09:17 | harness-groom | DH-228 | completed | 3m | 1.00M | 0.84M | 0.16M | 7k | – |
| ab8aa208 | 2026-11-08 09:17 | harness-adjudicate | DH-248 | completed | 1m | 0.22M | 0.20M | 0.02M | 3k | – |
| 0a6c6c03 | 2026-11-08 09:20 | harness-groom | DH-233 | completed | 4m | 1.59M | 1.34M | 0.25M | 10k | – |
| 8cc918c2 | 2026-11-08 09:20 | harness-adjudicate | DH-231 | completed | 1m | 0.11M | 0.09M | 0.01M | 1k | – |
| 30fce2fc | 2026-11-08 09:21 | harness-adjudicate | DH-232 | completed | 1m | 0.11M | 0.09M | 0.01M | 1k | – |
| a79db585 | 2026-11-08 09:23 | harness-adjudicate | DH-228 | completed | 1m | 0.14M | 0.12M | 0.02M | 1k | – |
| 5d76e848 | 2026-11-08 09:24 | harness-adjudicate | DH-250 | completed | 1m | 0.11M | 0.09M | 0.02M | 2k | – |
| 04d081d8 | 2026-11-08 09:26 | harness-adjudicate | DH-249 | completed | 1m | 0.16M | 0.14M | 0.02M | 3k | – |
| 7025febd | 2026-11-08 09:26 | harness-groom | DH-234 | completed | 3m | 1.34M | 1.11M | 0.23M | 10k | – |
| a6eab8ab | 2026-11-08 09:28 | harness-groom | DH-245 | completed | 2m | 0.93M | 0.78M | 0.15M | 6k | – |
| 397ee538 | 2026-11-08 09:29 | harness-adjudicate | DH-233 | completed | 1m | 0.12M | 0.09M | 0.03M | 2k | – |
| 582508ff | 2026-11-08 09:29 | harness-groom | DH-235 | completed | 2m | 0.70M | 0.62M | 0.08M | 6k | – |
| ccf5193b | 2026-11-08 09:30 | harness-groom | DH-228 | completed | 2m | 0.95M | 0.80M | 0.15M | 5k | – |
| bc9b4832 | 2026-11-08 09:30 | harness-adjudicate | DH-234 | completed | 1m | 0.14M | 0.13M | 0.02M | 2k | – |
| 386d813b | 2026-11-08 09:32 | harness-groom | DH-237 | completed | 3m | 1.06M | 0.90M | 0.16M | 7k | – |
| a30316d3 | 2026-11-08 09:32 | harness-adjudicate | DH-245 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 02e35943 | 2026-11-08 09:34 | harness-groom | DH-238 | completed | 3m | 1.01M | 0.88M | 0.13M | 8k | – |
| 4f00ec6f | 2026-11-08 09:34 | harness-adjudicate | DH-228 | completed | 1m | 0.08M | 0.07M | 0.02M | 1k | – |
| 1fcabc0a | 2026-11-08 09:34 | harness-task | DH-245 | failed | 13m | 4.23M | 4.08M | 0.15M | 12k | – |
| 27833a75 | 2026-11-08 09:35 | harness-groom | DH-4 | completed | 3m | 0.94M | 0.80M | 0.14M | 9k | – |
| 0736f74c | 2026-11-08 09:36 | harness-adjudicate | DH-237 | completed | 1m | 0.14M | 0.12M | 0.02M | 1k | – |
| 57bcaeac | 2026-11-08 09:38 | harness-adjudicate | DH-238 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| 17b19297 | 2026-11-08 09:40 | harness-adjudicate | DH-4 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| cfa9cca2 | 2026-11-08 09:40 | harness-groom | DH-5 | completed | 3m | 1.09M | 0.90M | 0.19M | 7k | – |
| a42aaf95 | 2026-11-08 09:42 | harness-groom | DH-12 | completed | 4m | 0.66M | 0.58M | 0.08M | 4k | – |
| 3f19bf5b | 2026-11-08 09:42 | harness-groom | DH-15 | completed | 5m | 1.05M | 0.90M | 0.15M | 9k | – |
| 0ca093cb | 2026-11-08 09:43 | harness-groom | DH-4 | completed | 6m | 1.67M | 1.36M | 0.31M | 11k | – |
| 5a2f4609 | 2026-11-08 09:45 | harness-adjudicate | DH-5 | completed | 2m | 0.13M | 0.11M | 0.03M | 2k | – |
| 25ff053d | 2026-11-08 09:48 | harness-adjudicate | DH-15 | completed | 2m | 0.09M | 0.08M | 0.02M | 2k | – |
| af5b4ba3 | 2026-11-08 09:51 | harness-groom | DH-36 | completed | 3m | 1.14M | 0.93M | 0.20M | 8k | – |
| 13c46bc4 | 2026-11-08 09:51 | harness-adjudicate | DH-4 | completed | 1m | 0.20M | 0.17M | 0.03M | 2k | – |
| c92ccacd | 2026-11-08 09:51 | harness-groom | DH-38 | completed | 5m | 1.21M | 0.98M | 0.23M | 10k | – |
| 93f6b5e4 | 2026-11-08 09:52 | harness-task | DH-245 | failed | 7m | 2.26M | 1.97M | 0.29M | 9k | – |
| 3f7fa119 | 2026-11-08 09:53 | harness-groom | DH-48 | failed | 6m | 1.49M | 1.25M | 0.24M | 13k | – |
| 8f694748 | 2026-11-08 09:53 | harness-groom | DH-15 | completed | 3m | 0.91M | 0.75M | 0.15M | 6k | – |
| a451f871 | 2026-11-08 09:55 | harness-adjudicate | DH-36 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| 9d674adc | 2026-11-08 09:58 | harness-adjudicate | DH-38 | completed | 1m | 0.10M | 0.08M | 0.02M | 1k | – |
| 02d15d7e | 2026-11-08 09:59 | harness-adjudicate | DH-15 | completed | 1m | 0.11M | 0.08M | 0.02M | 1k | – |
| 7f572029 | 2026-11-08 09:59 | harness-adjudicate | DH-245 | completed | 1m | 0.12M | 0.09M | 0.02M | 1k | – |
| 82c216c3 | 2026-11-08 10:01 | harness-adjudicate | DH-48 | completed | 1m | 0.20M | 0.17M | 0.03M | 2k | – |
| ad379f12 | 2026-11-08 10:01 | harness-groom | DH-49 | failed | 6m | 1.56M | 1.28M | 0.28M | 13k | – |
| 2d0b9489 | 2026-11-08 10:01 | harness-task | DH-245 | failed | 6m | 1.68M | 1.50M | 0.18M | 7k | – |
| 47d7eb10 | 2026-11-08 10:03 | harness-groom | DH-54 | completed | 5m | 1.56M | 1.31M | 0.25M | 11k | – |
| 63239e73 | 2026-11-08 10:03 | harness-groom | DH-48 | completed | 5m | 1.52M | 1.27M | 0.26M | 12k | – |
| 53a58db2 | 2026-11-08 10:07 | harness-adjudicate | DH-49 | completed | 1m | 0.18M | 0.16M | 0.02M | 2k | – |
| aec00c24 | 2026-11-08 10:08 | harness-task | DH-245 | failed | 2m | – | – | – | – | – |
| 45ee22b6 | 2026-11-08 10:09 | harness-adjudicate | DH-54 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| f27b1e48 | 2026-11-08 10:09 | harness-groom | DH-49 | completed | 5m | 1.51M | 1.21M | 0.30M | 13k | – |
| fbdf4e5f | 2026-11-08 10:11 | harness-adjudicate | DH-48 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 5eb106fc | 2026-11-08 10:12 | harness-groom | DH-60 | completed | 5m | 1.76M | 1.47M | 0.29M | 12k | – |
| 5be864b7 | 2026-11-08 10:12 | harness-groom | DH-61 | completed | 4m | 1.52M | 1.24M | 0.28M | 11k | – |
| 6ba22b80 | 2026-11-08 10:14 | harness-adjudicate | DH-49 | completed | 2m | 0.12M | 0.11M | 0.02M | 2k | – |
| 1188fdce | 2026-11-08 10:17 | harness-groom | DH-63 | failed | 1m | – | – | – | – | – |
| 45592a9e | 2026-11-08 10:18 | harness-adjudicate | DH-60 | failed | 0m | – | – | – | – | – |
| 7086f25c | 2026-11-08 10:22 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| ec610f2d | 2026-11-08 10:25 | harness-task | DH-25 | failed | 13m | 6.34M | 6.15M | 0.19M | 21k | – |
| 80007c9e | 2026-11-08 10:25 | harness-task | DH-51 | failed | 15m | 7.04M | 6.90M | 0.14M | 12k | – |
| 2a420ac4 | 2026-11-08 10:26 | harness-task | DH-153 | failed | 5m | 1.50M | 1.39M | 0.12M | 6k | – |
| ad1e2b85 | 2026-11-08 10:26 | harness-task | DH-214 | failed | 8m | 2.22M | 2.11M | 0.11M | 12k | – |
| beb99219 | 2026-11-08 10:27 | harness-task | DH-218 | completed | 13m | 1.84M | 1.63M | 0.21M | 8k | – |
| 0a9d6a07 | 2026-11-08 10:28 | harness-task | DH-224 | failed | 11m | 4.09M | 3.94M | 0.15M | 12k | – |
| d6901ac0 | 2026-11-08 10:29 | harness-groom | DH-258 | completed | 3m | 0.82M | 0.69M | 0.13M | 6k | – |
| cfc8c631 | 2026-11-08 10:29 | harness-groom | DH-10 | completed | 4m | 0.86M | 0.73M | 0.13M | 6k | – |
| bdc7ef5c | 2026-11-08 10:31 | harness-groom | DH-211 | completed | 4m | 0.86M | 0.70M | 0.16M | 5k | – |
| 1ce98cc8 | 2026-11-08 10:32 | harness-task | DH-153 | failed | 2m | – | – | – | – | – |
| ed7157f0 | 2026-11-08 10:33 | harness-adjudicate | DH-258 | completed | 1m | 0.14M | 0.12M | 0.02M | 1k | – |
| 72a0ee27 | 2026-11-08 10:35 | harness-adjudicate | DH-10 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| c72d0ccc | 2026-11-08 10:35 | harness-task | DH-42 | failed | 7m | 2.10M | 1.94M | 0.16M | 10k | – |
| 5e516327 | 2026-11-08 10:37 | harness-task | DH-214 | failed | 9m | 3.48M | 3.36M | 0.13M | 11k | – |
| 8aa5c9ce | 2026-11-08 10:37 | harness-adjudicate | DH-211 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| fe7a16ed | 2026-11-08 10:40 | harness-groom | DH-212 | completed | 1m | 0.44M | 0.36M | 0.07M | 3k | – |
| c8293e21 | 2026-11-08 10:40 | harness-task | DH-25 | failed | 8m | 2.55M | 2.42M | 0.14M | 8k | – |
| 2ab87c99 | 2026-11-08 10:40 | harness-task | DH-224 | failed | 9m | 2.88M | 2.76M | 0.12M | 8k | – |
| fd698a83 | 2026-11-08 10:40 | harness-groom | DH-239 | completed | 4m | 0.72M | 0.61M | 0.10M | 7k | – |
| 30956333 | 2026-11-08 10:41 | harness-groom | DH-240 | completed | 3m | 0.83M | 0.67M | 0.15M | 7k | – |
| ea3c1fb3 | 2026-11-08 10:41 | harness-adjudicate | DH-218 | completed | 1m | 0.13M | 0.10M | 0.02M | 1k | – |
| 433d0195 | 2026-11-08 10:42 | harness-task | DH-51 | failed | 27m | 8.05M | 7.57M | 0.48M | 18k | – |
| fcc53bb1 | 2026-11-08 10:43 | harness-groom | DH-241 | completed | 3m | 0.73M | 0.59M | 0.14M | 5k | – |
| 2d092802 | 2026-11-08 10:45 | harness-task | DH-42 | failed | 8m | 1.60M | 1.48M | 0.12M | 7k | – |
| 83d7b6a0 | 2026-11-08 10:45 | harness-task | DH-218 | completed | 7m | 0.81M | 0.69M | 0.11M | 4k | – |
| e5ddc352 | 2026-11-08 10:45 | harness-adjudicate | DH-240 | completed | 1m | 0.16M | 0.13M | 0.02M | 2k | – |
| 197b386c | 2026-11-08 10:49 | harness-adjudicate | DH-239 | completed | 1m | 0.16M | 0.14M | 0.02M | 2k | – |
| 85b024ca | 2026-11-08 10:49 | harness-task | DH-214 | failed | 7m | 3.17M | 3.06M | 0.11M | 11k | – |
| fc1d1cb3 | 2026-11-08 10:52 | harness-adjudicate | DH-241 | completed | 1m | 0.14M | 0.13M | 0.02M | 1k | – |
| 352250fe | 2026-11-08 10:52 | harness-task | DH-224 | failed | 9m | 2.06M | 1.92M | 0.14M | 8k | – |
| ee15ef8e | 2026-11-08 10:54 | harness-task | DH-218 | completed | 13m | 3.19M | 3.02M | 0.17M | 10k | – |
| 0d4ea9ed | 2026-11-08 10:54 | harness-task | DH-249 | failed | 11m | 2.13M | 2.02M | 0.11M | 10k | – |
| 40ebcdf3 | 2026-11-08 10:55 | harness-task | DH-42 | failed | 2m | – | – | – | – | – |
| 97d0ef83 | 2026-11-08 10:56 | harness-groom | DH-242 | completed | 4m | 0.99M | 0.83M | 0.16M | 7k | – |
| e5ea4359 | 2026-11-08 10:56 | harness-groom | DH-243 | completed | 2m | 0.50M | 0.42M | 0.08M | 4k | – |
| a23e1706 | 2026-11-08 10:56 | harness-groom | DH-244 | completed | 2m | 0.46M | 0.38M | 0.07M | 3k | – |
| 638727dc | 2026-11-08 10:58 | harness-task | DH-214 | failed | 14m | 3.55M | 3.40M | 0.15M | 12k | – |
| 1d4eda91 | 2026-11-08 10:58 | harness-adjudicate | DH-25 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| b69c06f3 | 2026-11-08 10:59 | harness-task | DH-34 | failed | 11m | 1.07M | 1.00M | 0.07M | 6k | – |
| 5b48d43d | 2026-11-08 11:00 | harness-groom | DH-246 | completed | 2m | 0.60M | 0.54M | 0.06M | 4k | – |
| d0d0997a | 2026-11-08 11:01 | harness-adjudicate | DH-242 | completed | 1m | 0.11M | 0.09M | 0.02M | 2k | – |
| ff878fcf | 2026-11-08 11:01 | harness-groom | DH-247 | completed | 4m | 0.62M | 0.55M | 0.07M | 4k | – |
| 20be7739 | 2026-11-08 11:03 | harness-task | DH-25 | cancelled | 13m | – | – | – | – | – |
| 236bc61b | 2026-11-08 11:04 | harness-task | DH-42 | failed | 10m | 1.22M | 1.12M | 0.10M | 6k | – |
| 94f21c33 | 2026-11-08 11:08 | harness-groom | DH-251 | completed | 5m | 0.85M | 0.74M | 0.12M | 7k | – |
| 9e7927cf | 2026-11-08 11:09 | harness-groom | DH-252 | completed | 2m | 0.43M | 0.36M | 0.07M | 3k | – |
| 8ebb6746 | 2026-11-08 11:10 | harness-task | DH-249 | cancelled | 6m | – | – | – | – | – |
| dc8c77da | 2026-11-08 11:10 | harness-task | DH-218 | cancelled | 6m | – | – | – | – | – |
| c198a98d | 2026-11-08 11:10 | harness-groom | DH-253 | completed | 2m | 0.38M | 0.33M | 0.06M | 3k | – |
| 7a2a6140 | 2026-11-08 11:11 | harness-task | DH-51 | cancelled | 5m | – | – | – | – | – |
| 205b371c | 2026-11-08 11:12 | harness-adjudicate | DH-224 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 4a3b0450 | 2026-11-08 11:13 | harness-task | DH-34 | failed | 3m | – | – | – | – | – |
| a4698ce9 | 2026-11-08 11:13 | harness-groom | DH-254 | cancelled | 3m | – | – | – | – | – |
| 2a5ce2da | 2026-11-08 11:14 | harness-groom | DH-253 | cancelled | 2m | – | – | – | – | – |
| 1e840bdd | 2026-11-08 11:15 | harness-adjudicate | DH-251 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 806792ed | 2026-11-08 11:19 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| 9713a47d | 2026-11-08 11:23 | harness-task | DH-25 | cancelled | 20m | – | – | – | – | – |
| 6142ea41 | 2026-11-08 11:25 | harness-task | DH-51 | completed | 14m | 4.74M | 4.56M | 0.19M | 10k | – |
| aefb44af | 2026-11-08 11:26 | harness-task | DH-214 | failed | 15m | 9.10M | 8.94M | 0.17M | 22k | – |
| e1027f68 | 2026-11-08 11:27 | harness-task | DH-224 | failed | 12m | 5.79M | 5.63M | 0.17M | 11k | – |
| 7d88d232 | 2026-11-08 11:28 | harness-task | DH-249 | cancelled | 15m | – | – | – | – | – |
| 37843e8f | 2026-11-08 11:29 | harness-task | DH-218 | completed | 7m | 1.23M | 1.13M | 0.10M | 5k | – |
| 0f8867c2 | 2026-11-08 11:29 | harness-groom | DH-258 | completed | 2m | 0.50M | 0.42M | 0.08M | 3k | – |
| 7460c2da | 2026-11-08 11:30 | harness-groom | DH-260 | completed | 4m | 0.91M | 0.78M | 0.13M | 7k | – |
| de699167 | 2026-11-08 11:30 | harness-groom | DH-10 | completed | 3m | 0.81M | 0.68M | 0.14M | 5k | – |
| 9ed98710 | 2026-11-08 11:34 | harness-adjudicate | DH-260 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| dfe68b5b | 2026-11-08 11:37 | harness-adjudicate | DH-10 | completed | 1m | 0.15M | 0.13M | 0.02M | 1k | – |
| 66ea42a6 | 2026-11-08 11:37 | harness-task | DH-218 | cancelled | 6m | – | – | – | – | – |
| b739d7a7 | 2026-11-08 11:40 | harness-groom | DH-246 | cancelled | 10m | – | – | – | – | – |
| 1f238ebd | 2026-11-08 11:40 | harness-groom | DH-241 | cancelled | 3m | – | – | – | – | – |
| f49695f0 | 2026-11-08 11:41 | harness-groom | DH-251 | cancelled | 3m | – | – | – | – | – |
| 489fbd50 | 2026-11-08 11:41 | harness-task | DH-51 | cancelled | 2m | – | – | – | – | – |
| 41e1dba3 | 2026-11-08 11:42 | harness-task | DH-224 | cancelled | 1m | – | – | – | – | – |
| 605bebde | 2026-11-08 11:44 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| 3101ede1 | 2026-11-08 11:47 | harness-task | DH-25 | cancelled | 30m | – | – | – | – | – |
| 8179215b | 2026-11-08 11:48 | harness-task | DH-51 | failed | 5m | 2.28M | 2.13M | 0.15M | 7k | – |
| 2128e562 | 2026-11-08 11:48 | harness-task | DH-214 | failed | 27m | 11.51M | 11.23M | 0.27M | 24k | – |
| 2890b796 | 2026-11-08 11:49 | harness-task | DH-218 | completed | 4m | 1.13M | 0.99M | 0.14M | 5k | – |
| 5864c31c | 2026-11-08 11:50 | harness-task | DH-224 | failed | 8m | 3.88M | 3.73M | 0.16M | 12k | – |
| dcb2e056 | 2026-11-08 11:50 | harness-task | DH-249 | cancelled | 27m | – | – | – | – | – |
| 2084cbe9 | 2026-11-08 11:51 | harness-groom | DH-258 | completed | 4m | 1.50M | 1.29M | 0.21M | 8k | – |
| f80cbc8a | 2026-11-08 11:52 | harness-groom | DH-10 | completed | 3m | 1.01M | 0.85M | 0.15M | 6k | – |
| 1efa6693 | 2026-11-08 11:53 | harness-groom | DH-241 | completed | 1m | 0.39M | 0.34M | 0.06M | 2k | – |
| aa79fbe7 | 2026-11-08 11:54 | harness-task | DH-51 | cancelled | 3m | – | – | – | – | – |
| b3db753a | 2026-11-08 11:54 | harness-task | DH-218 | failed | 3m | – | – | – | – | – |
| c1838f05 | 2026-11-08 11:56 | harness-adjudicate | DH-258 | completed | 1m | 0.15M | 0.13M | 0.02M | 1k | – |
| f11b2919 | 2026-11-08 11:56 | harness-groom | DH-246 | completed | 3m | 0.84M | 0.70M | 0.14M | 5k | – |
| 85177eec | 2026-11-08 11:58 | harness-adjudicate | DH-10 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| f94c46fa | 2026-11-08 11:59 | harness-task | DH-224 | failed | 10m | 4.44M | 4.27M | 0.17M | 9k | – |
| 661c215e | 2026-11-08 12:00 | harness-groom | DH-251 | completed | 2m | 0.80M | 0.68M | 0.13M | 5k | – |
| 39a5efb1 | 2026-11-08 12:01 | harness-adjudicate | DH-246 | completed | 1m | 0.17M | 0.15M | 0.02M | 1k | – |
| 826e1f54 | 2026-11-08 12:01 | harness-task | DH-51 | completed | 12m | 2.11M | 1.95M | 0.15M | 6k | – |
| 4fd4c51f | 2026-11-08 12:03 | harness-groom | DH-253 | completed | 3m | 0.39M | 0.32M | 0.07M | 3k | – |
| 9ecdbe59 | 2026-11-08 12:03 | harness-groom | DH-254 | completed | 5m | 1.21M | 1.01M | 0.20M | 8k | – |
| b8c9ad85 | 2026-11-08 12:04 | harness-adjudicate | DH-251 | completed | 1m | 0.07M | 0.06M | 0.01M | 0k | – |
| 17dd07a7 | 2026-11-08 12:09 | harness-groom | DH-255 | completed | 5m | 1.35M | 1.20M | 0.14M | 7k | – |
| 517b454d | 2026-11-08 12:09 | harness-groom | DH-256 | completed | 3m | 0.73M | 0.61M | 0.12M | 6k | – |
| 4eab2db5 | 2026-11-08 12:10 | harness-adjudicate | DH-254 | completed | 1m | 0.11M | 0.09M | 0.02M | 2k | – |
| a5b29478 | 2026-11-08 12:11 | harness-task | DH-224 | cancelled | 6m | – | – | – | – | – |
| bb6b665f | 2026-11-08 12:14 | harness-adjudicate | DH-256 | completed | 1m | 0.10M | 0.09M | 0.01M | 1k | – |
| 197e6bef | 2026-11-08 12:19 | harness-selftest | (no task) | failed | 2m | – | – | – | – | – |
| f846d49e | 2026-11-08 12:22 | harness-selftest | (no task) | cancelled | 0m | – | – | – | – | – |
| 5005f1fd | 2026-11-08 12:26 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| c1161c15 | 2026-11-08 12:29 | harness-task | DH-25 | failed | 3m | 1.14M | 1.01M | 0.13M | 5k | – |
| 57de7271 | 2026-11-08 12:30 | harness-task | DH-214 | completed | 8m | 2.18M | 1.96M | 0.22M | 7k | – |
| 4af9db94 | 2026-11-08 12:30 | harness-task | DH-218 | completed | 6m | 1.00M | 0.91M | 0.09M | 5k | – |
| c54048fa | 2026-11-08 12:31 | harness-task | DH-224 | failed | 3m | 0.89M | 0.79M | 0.10M | 4k | – |
| 6fb86c49 | 2026-11-08 12:32 | harness-task | DH-249 | failed | 15m | – | – | – | – | – |
| f989075f | 2026-11-08 12:34 | harness-groom | DH-258 | completed | 2m | 0.86M | 0.74M | 0.13M | 5k | – |
| e1d6c556 | 2026-11-08 12:34 | harness-groom | DH-10 | completed | 2m | 0.89M | 0.75M | 0.15M | 5k | – |
| 73a7bf69 | 2026-11-08 12:34 | harness-task | DH-181 | failed | 3m | 1.64M | 1.52M | 0.12M | 6k | – |
| caf23e59 | 2026-11-08 12:36 | harness-groom | DH-255 | completed | 2m | 0.80M | 0.65M | 0.15M | 5k | – |
| 7fcd3054 | 2026-11-08 12:36 | harness-task | DH-25 | failed | 3m | 1.17M | 1.01M | 0.15M | 5k | – |
| 52fa74b2 | 2026-11-08 12:38 | harness-adjudicate | DH-224 | completed | 1m | 0.09M | 0.04M | 0.05M | 1k | – |
| 82ab57db | 2026-11-08 12:38 | harness-adjudicate | DH-258 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 7fbe6aff | 2026-11-08 12:38 | harness-task | DH-176 | failed | 9m | – | – | – | – | – |
| 1466d937 | 2026-11-08 12:39 | harness-adjudicate | DH-214 | completed | 1m | 0.10M | 0.07M | 0.03M | 1k | – |
| 2a139d8b | 2026-11-08 12:40 | harness-adjudicate | DH-10 | completed | 1m | 0.16M | 0.13M | 0.03M | 2k | – |
| 1e93d6b4 | 2026-11-08 12:40 | harness-task | DH-224 | failed | 3m | 1.03M | 0.92M | 0.11M | 5k | – |
| 61fca66d | 2026-11-08 12:42 | harness-adjudicate | DH-255 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 16c9a9c6 | 2026-11-08 12:43 | harness-task | DH-190 | failed | 4m | – | – | – | – | – |
| f4471792 | 2026-11-08 12:43 | harness-adjudicate | DH-25 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| 391e3e9d | 2026-11-08 12:45 | harness-groom | DH-257 | completed | 2m | 0.53M | 0.46M | 0.08M | 3k | – |
| 718abdde | 2026-11-08 12:46 | harness-groom | DH-259 | completed | 3m | 0.74M | 0.61M | 0.14M | 6k | – |
| c672c6c3 | 2026-11-08 12:46 | harness-groom | DH-261 | completed | 3m | 0.55M | 0.48M | 0.08M | 4k | – |
| 44cfe775 | 2026-11-08 12:49 | harness-groom | DH-262 | completed | 4m | 0.78M | 0.65M | 0.13M | 6k | – |
| fefc37b4 | 2026-11-08 12:50 | harness-adjudicate | DH-259 | completed | 1m | 0.14M | 0.12M | 0.02M | 2k | – |
| cd7fc46c | 2026-11-08 12:53 | harness-groom | DH-263 | completed | 2m | 0.52M | 0.46M | 0.06M | 3k | – |
| cda9db46 | 2026-11-08 12:53 | harness-groom | DH-264 | completed | 3m | 1.12M | 0.97M | 0.14M | 8k | – |
| 0d14c5c0 | 2026-11-08 12:53 | harness-adjudicate | DH-262 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| bdebf6cf | 2026-11-08 12:56 | harness-groom | DH-265 | completed | 3m | 0.98M | 0.86M | 0.12M | 7k | – |
| 176429a0 | 2026-11-08 12:56 | harness-groom | DH-266 | completed | 3m | 0.97M | 0.86M | 0.11M | 6k | – |
| 0ea361cc | 2026-11-08 12:57 | harness-adjudicate | DH-264 | completed | 1m | 0.11M | 0.10M | 0.02M | 1k | – |
| ab664b3b | 2026-11-08 12:59 | harness-adjudicate | DH-265 | completed | 1m | 0.10M | 0.07M | 0.03M | 1k | – |
| d8ccc6f3 | 2026-11-08 13:01 | harness-adjudicate | DH-266 | completed | 1m | 0.09M | 0.05M | 0.04M | 1k | – |
| cc98bd29 | 2026-11-08 13:01 | harness-groom | DH-267 | completed | 4m | 1.25M | 1.04M | 0.21M | 10k | – |
| f8bf21ec | 2026-11-08 13:02 | harness-groom | DH-268 | completed | 1m | 0.39M | 0.33M | 0.06M | 3k | – |
| ccf003d3 | 2026-11-08 13:03 | harness-groom | DH-269 | completed | 5m | 0.95M | 0.82M | 0.13M | 7k | – |
| cf32ae13 | 2026-11-08 13:09 | harness-groom | DH-270 | completed | 2m | 0.43M | 0.36M | 0.07M | 3k | – |
| 7e4e538e | 2026-11-08 13:09 | harness-adjudicate | DH-267 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| 9167ad63 | 2026-11-08 13:12 | harness-adjudicate | DH-269 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| a4bf1d10 | 2026-11-08 13:15 | harness-selftest | (no task) | completed | 1m | – | – | – | – | – |
| 3cbd129a | 2026-11-08 13:19 | harness-task | DH-176 | completed | 4m | 0.73M | 0.63M | 0.11M | 4k | – |
| 2893e57b | 2026-11-08 13:19 | harness-task | DH-190 | completed | 11m | 3.18M | 3.00M | 0.18M | 9k | – |
| 6ba8ca58 | 2026-11-08 13:19 | harness-adjudicate | DH-214 | completed | 1m | 0.21M | 0.18M | 0.03M | 1k | – |
| 7e6f2ae2 | 2026-11-08 13:21 | harness-task | DH-249 | failed | 4m | 0.48M | 0.40M | 0.08M | 3k | – |
| a5760195 | 2026-11-08 13:21 | harness-task | DH-25 | failed | 12m | 4.36M | 4.21M | 0.16M | 10k | – |
| 9247ef49 | 2026-11-08 13:21 | harness-task | DH-218 | completed | 15m | 1.69M | 1.52M | 0.18M | 6k | – |
| 208534e6 | 2026-11-08 13:22 | harness-task | DH-214 | completed | 13m | 2.85M | 2.75M | 0.10M | 8k | – |
| 078786c3 | 2026-11-08 13:23 | harness-groom | DH-258 | completed | 3m | 0.91M | 0.78M | 0.13M | 5k | – |
| fdcf0ec5 | 2026-11-08 13:23 | harness-groom | DH-10 | completed | 4m | 0.91M | 0.77M | 0.15M | 8k | – |
| cf6931c1 | 2026-11-08 13:25 | harness-groom | DH-259 | completed | 2m | 0.39M | 0.31M | 0.07M | 2k | – |
| f118fcd8 | 2026-11-08 13:27 | harness-adjudicate | DH-258 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| c7eec9ec | 2026-11-08 13:29 | harness-task | DH-207 | completed | 19m | 3.44M | 3.23M | 0.21M | 11k | – |
| f3db61fb | 2026-11-08 13:29 | harness-adjudicate | DH-10 | completed | 1m | 0.16M | 0.14M | 0.03M | 2k | – |
| cf9292e6 | 2026-11-08 13:30 | harness-task | DH-249 | failed | 12m | 0.76M | 0.70M | 0.07M | 5k | – |
| e4550535 | 2026-11-08 13:32 | harness-groom | DH-262 | completed | 2m | 0.55M | 0.47M | 0.08M | 3k | – |
| 4ccce438 | 2026-11-08 13:33 | harness-groom | DH-269 | completed | 3m | 0.89M | 0.72M | 0.17M | 4k | – |
| fc249730 | 2026-11-08 13:33 | harness-groom | DH-270 | completed | 2m | 0.41M | 0.33M | 0.08M | 3k | – |
| 7384618c | 2026-11-08 13:36 | harness-groom | DH-271 | completed | 2m | 0.64M | 0.53M | 0.10M | 4k | – |
| cc42b30a | 2026-11-08 13:37 | harness-groom | DH-272 | completed | 3m | 0.82M | 0.66M | 0.16M | 5k | – |
| 23480829 | 2026-11-08 13:37 | harness-adjudicate | DH-269 | completed | 1m | 0.11M | 0.10M | 0.02M | 1k | – |
| 4f2ac822 | 2026-11-08 13:37 | harness-task | DH-214 | failed | 7m | 0.61M | 0.55M | 0.06M | 3k | – |
| 9179794f | 2026-11-08 13:40 | harness-adjudicate | DH-271 | completed | 1m | 0.07M | 0.06M | 0.01M | 1k | – |
| 65be46ac | 2026-11-08 13:40 | harness-task | DH-181 | failed | 6m | 1.48M | 1.32M | 0.16M | 5k | – |
| 061fc455 | 2026-11-08 13:43 | harness-groom | DH-273 | completed | 3m | 0.82M | 0.68M | 0.14M | 6k | – |
| e617e547 | 2026-11-08 13:43 | harness-adjudicate | DH-272 | completed | 1m | 0.08M | 0.07M | 0.01M | 1k | – |
| e84d6860 | 2026-11-08 13:45 | harness-groom | DH-274 | completed | 3m | 0.85M | 0.69M | 0.16M | 5k | – |
| 531650dd | 2026-11-08 13:46 | harness-task | DH-214 | completed | 4m | 0.97M | 0.84M | 0.13M | 4k | – |
| e85e54fa | 2026-11-08 13:46 | harness-groom | DH-275 | completed | 2m | 0.42M | 0.36M | 0.06M | 3k | – |
| 78148a02 | 2026-11-08 13:47 | harness-adjudicate | DH-273 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 17821b11 | 2026-11-08 13:49 | harness-task | DH-25 | failed | 5m | – | – | – | – | – |
| 27e31375 | 2026-11-08 13:49 | harness-adjudicate | DH-274 | completed | 1m | 0.08M | 0.07M | 0.01M | 1k | – |
| f3068e3e | 2026-11-08 13:50 | harness-adjudicate | DH-207 | completed | 1m | 0.15M | 0.12M | 0.02M | 1k | – |
| c9581dde | 2026-11-08 13:52 | harness-groom | DH-276 | failed | 2m | – | – | – | – | – |
| 049bf7a4 | 2026-11-08 13:52 | harness-groom | DH-277 | failed | 2m | – | – | – | – | – |
| 6e403177 | 2026-11-08 13:53 | harness-task | DH-207 | failed | 1m | – | – | – | – | – |
| 4b0f0bf8 | 2026-11-08 13:53 | harness-groom | DH-278 | failed | 1m | – | – | – | – | – |
| 6c932bf0 | 2026-11-08 13:53 | harness-task | DH-73 | failed | 1m | – | – | – | – | – |
| 5b94ac8f | 2026-11-08 13:56 | harness-selftest | (no task) | failed | 3m | – | – | – | – | – |
| 64af094d | 2026-11-08 13:59 | harness-selftest | (no task) | completed | 3m | – | – | – | – | – |
| 0361ff4a | 2026-11-08 14:03 | harness-task | DH-25 | failed | 9m | 1.58M | 1.49M | 0.10M | 5k | – |
| d4b0476f | 2026-11-08 14:04 | harness-task | DH-73 | completed | 16m | 7.23M | 7.03M | 0.20M | 28k | – |
| b5162401 | 2026-11-08 14:04 | harness-task | DH-207 | completed | 11m | 1.67M | 1.54M | 0.13M | 6k | – |
| a66183bb | 2026-11-08 14:05 | harness-task | DH-218 | completed | 5m | 0.95M | 0.85M | 0.10M | 4k | – |
| 06d4a594 | 2026-11-08 14:06 | harness-task | DH-181 | completed | 9m | 0.93M | 0.79M | 0.14M | 4k | – |
| 9a49eeed | 2026-11-08 14:07 | harness-groom | DH-258 | completed | 2m | 0.41M | 0.33M | 0.08M | 2k | – |
| e7642f06 | 2026-11-08 14:09 | harness-groom | DH-262 | completed | 2m | 0.57M | 0.50M | 0.07M | 3k | – |
| b023fdfa | 2026-11-08 14:09 | harness-groom | DH-273 | completed | 3m | 0.82M | 0.67M | 0.16M | 4k | – |
| 558ce8cf | 2026-11-08 14:11 | harness-groom | DH-276 | completed | 3m | 0.53M | 0.45M | 0.08M | 4k | – |
| 855b74f6 | 2026-11-08 14:12 | harness-groom | DH-277 | completed | 2m | 0.49M | 0.41M | 0.08M | 3k | – |
| a48754a5 | 2026-11-08 14:14 | harness-adjudicate | DH-273 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 158cb698 | 2026-11-08 14:16 | harness-task | DH-25 | failed | 8m | 0.47M | 0.39M | 0.09M | 4k | – |
| 45402b8e | 2026-11-08 14:17 | harness-groom | DH-278 | completed | 3m | 0.91M | 0.78M | 0.13M | 6k | – |
| 7f8bd5e1 | 2026-11-08 14:18 | harness-groom | DH-279 | completed | 3m | 0.73M | 0.61M | 0.12M | 5k | – |
| 299a1e13 | 2026-11-08 14:18 | harness-groom | DH-280 | completed | 4m | 0.95M | 0.80M | 0.15M | 7k | – |
| 949110b2 | 2026-11-08 14:19 | harness-task | DH-179 | completed | 6m | 0.75M | 0.64M | 0.10M | 4k | – |
| 94dbc9a1 | 2026-11-08 14:22 | harness-adjudicate | DH-278 | completed | 1m | 0.11M | 0.09M | 0.02M | 1k | – |
| 6d8d57d6 | 2026-11-08 14:23 | harness-task | DH-215 | failed | 4m | – | – | – | – | – |
| 8eded884 | 2026-11-08 14:23 | harness-task | DH-207 | completed | 5m | 1.01M | 0.86M | 0.15M | 4k | – |
| 39f382af | 2026-11-08 14:25 | harness-adjudicate | DH-279 | completed | 1m | 0.08M | 0.06M | 0.03M | 1k | – |
| 95add8c2 | 2026-11-08 14:35 | harness-selftest | (no task) | completed | 1m | – | – | – | – | – |
| 169d141a | 2026-11-08 14:39 | harness-task | DH-25 | failed | 8m | – | – | – | – | – |
| fd4ac201 | 2026-11-08 14:39 | harness-task | DH-215 | failed | 4m | 0.61M | 0.52M | 0.09M | 4k | – |
| 900e5489 | 2026-11-08 14:49 | harness-selftest | (no task) | completed | 1m | – | – | – | – | – |
| bb08e214 | 2026-11-08 14:52 | harness-task | DH-215 | failed | 3m | 0.49M | 0.43M | 0.07M | 4k | – |
| 2161789d | 2026-11-08 14:52 | harness-task | DH-25 | completed | 12m | 3.72M | 3.43M | 0.30M | 11k | – |
| 4699a5b6 | 2026-11-08 14:57 | harness-task | DH-215 | failed | 5m | 0.59M | 0.51M | 0.08M | 5k | – |
| 4483e7f5 | 2026-11-08 15:05 | harness-task | DH-215 | failed | 11m | 3.34M | 3.22M | 0.13M | 21k | – |
| 9756db12 | 2026-11-08 15:06 | harness-adjudicate | DH-25 | completed | 1m | 0.10M | 0.07M | 0.03M | 1k | – |
| ec25f0c5 | 2026-11-08 15:08 | harness-task | DH-25 | completed | 5m | 1.23M | 1.08M | 0.15M | 5k | – |
| 90c2697e | 2026-11-08 15:17 | harness-task | DH-25 | failed | 9m | 3.12M | 2.84M | 0.29M | 9k | – |
| 967ef880 | 2026-11-08 15:17 | harness-task | DH-215 | failed | 7m | 2.98M | 2.84M | 0.14M | 14k | – |
| 6b557825 | 2026-11-08 15:26 | harness-task | DH-215 | failed | 7m | 2.56M | 2.42M | 0.14M | 15k | – |
| e660a908 | 2026-11-08 15:28 | harness-task | DH-25 | failed | 2m | – | – | – | – | – |
| 86c966a4 | 2026-11-08 15:32 | harness-task | DH-25 | failed | 10m | 3.24M | 2.97M | 0.27M | 9k | – |
| dbafc817 | 2026-11-08 15:34 | harness-task | DH-215 | failed | 47m | 42.69M | 41.91M | 0.78M | 87k | – |
| 566c79b9 | 2026-11-08 15:43 | harness-adjudicate | DH-25 | completed | 1m | 0.10M | 0.08M | 0.02M | 2k | – |
| 9faa97e1 | 2026-11-08 15:50 | harness-task | DH-25 | completed | 9m | 2.54M | 2.32M | 0.21M | 9k | – |
| c0610feb | 2026-11-08 16:00 | harness-adjudicate | DH-25 | completed | 1m | 0.10M | 0.08M | 0.02M | 1k | – |
| 019d3405 | 2026-11-08 16:02 | harness-task | DH-25 | completed | 6m | 1.10M | 0.97M | 0.13M | 5k | – |
| 0aab470a | 2026-11-08 16:23 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| a6d979bb | 2026-11-08 16:26 | harness-adjudicate | DH-215 | completed | 1m | 0.09M | 0.06M | 0.03M | 1k | – |
| c2df1a23 | 2026-11-08 16:29 | harness-task | DH-215 | failed | 7m | 1.29M | 1.06M | 0.23M | 8k | – |
| 923d234e | 2026-11-08 16:37 | harness-task | DH-215 | failed | 10m | 2.73M | 2.38M | 0.34M | 13k | – |
| e1964932 | 2026-11-08 16:44 | harness-task | DH-218 | completed | 10m | 1.30M | 1.12M | 0.18M | 5k | – |
| 1752a546 | 2026-11-08 16:49 | harness-task | DH-215 | completed | 8m | 1.42M | 1.23M | 0.20M | 6k | – |
| 6b5981b2 | 2026-11-08 16:56 | harness-adjudicate | DH-218 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| b9fd96cb | 2026-11-08 16:58 | harness-task | DH-215 | completed | 10m | 1.37M | 1.18M | 0.19M | 7k | – |
| 067ba42d | 2026-11-08 16:59 | harness-task | DH-218 | completed | 7m | 0.83M | 0.73M | 0.11M | 4k | – |
| 85bd1ef0 | 2026-11-08 17:12 | harness-task | DH-215 | failed | 11m | 4.00M | 3.75M | 0.25M | 15k | – |
| 866cf3af | 2026-11-08 17:13 | harness-task | DH-195 | completed | 10m | 2.00M | 1.80M | 0.20M | 8k | – |
| 588fb382 | 2026-11-08 17:25 | harness-task | DH-215 | completed | 8m | 1.62M | 1.45M | 0.18M | 7k | – |
| 32862065 | 2026-11-08 17:34 | harness-task | DH-260 | failed | 4m | 0.43M | 0.37M | 0.06M | 4k | – |
| ddfed170 | 2026-11-08 17:34 | harness-adjudicate | DH-215 | completed | 1m | 0.10M | 0.06M | 0.04M | 1k | – |
| 1f3efb09 | 2026-11-08 17:36 | harness-task | DH-215 | failed | 8m | 2.47M | 2.29M | 0.18M | 10k | – |
| e059053b | 2026-11-08 17:39 | harness-task | DH-260 | failed | 6m | 0.77M | 0.67M | 0.10M | 4k | – |
| 28e8b69e | 2026-11-08 17:45 | harness-task | DH-215 | completed | 12m | 4.77M | 4.42M | 0.35M | 20k | – |
| fa8bea83 | 2026-11-08 17:46 | harness-task | DH-260 | failed | 4m | 0.84M | 0.74M | 0.10M | 6k | – |
| 06fb464e | 2026-11-08 17:52 | harness-task | DH-260 | failed | 14m | 10.75M | 10.55M | 0.19M | 25k | – |
| 3aff6e36 | 2026-11-08 17:58 | harness-adjudicate | DH-215 | completed | 1m | 0.14M | 0.11M | 0.03M | 1k | – |
| 01efc1c6 | 2026-11-08 18:01 | harness-task | DH-215 | failed | 7m | 1.41M | 1.20M | 0.21M | 6k | – |
| 5a513025 | 2026-11-08 18:09 | harness-adjudicate | DH-215 | completed | 1m | 0.13M | 0.09M | 0.04M | 1k | – |
| cd20df6d | 2026-11-08 18:10 | harness-adjudicate | DH-260 | completed | 1m | 0.14M | 0.13M | 0.02M | 1k | – |
| 36dfa49e | 2026-11-08 18:11 | harness-task | DH-215 | completed | 15m | 2.35M | 2.10M | 0.24M | 7k | – |
| e5f65f56 | 2026-11-08 18:12 | harness-task | DH-260 | completed | 13m | 2.74M | 2.55M | 0.19M | 9k | – |
| c805275b | 2026-11-08 18:27 | harness-adjudicate | DH-260 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| b855b5e5 | 2026-11-08 18:28 | harness-adjudicate | DH-215 | completed | 1m | 0.13M | 0.11M | 0.02M | 1k | – |
| a0ccba15 | 2026-11-08 18:29 | harness-task | DH-260 | completed | 5m | 0.82M | 0.72M | 0.11M | 4k | – |
| 47f8bf9b | 2026-11-08 18:30 | harness-task | DH-215 | completed | 9m | 1.77M | 1.57M | 0.20M | 8k | – |
| 954a71b8 | 2026-11-08 18:40 | harness-adjudicate | DH-215 | completed | 1m | 0.16M | 0.13M | 0.04M | 1k | – |
| 7df3bfa0 | 2026-11-08 18:41 | harness-adjudicate | DH-260 | completed | 0m | 0.08M | 0.07M | 0.01M | 1k | – |
| 00c6e661 | 2026-11-08 18:43 | harness-task | DH-260 | completed | 7m | 1.11M | 1.00M | 0.11M | 4k | – |
| aeaafcb9 | 2026-11-08 18:43 | harness-task | DH-215 | failed | 14m | 2.80M | 2.48M | 0.32M | 11k | – |
| 68eeed00 | 2026-11-08 18:51 | harness-task | DH-260 | completed | 7m | 1.10M | 0.98M | 0.12M | 4k | – |
| e2f9369f | 2026-11-08 18:58 | harness-adjudicate | DH-215 | completed | 1m | 0.14M | 0.11M | 0.02M | 2k | – |
| 68179a41 | 2026-11-08 19:01 | harness-task | DH-215 | completed | 9m | 2.00M | 1.78M | 0.22M | 10k | – |
| 08b6f03b | 2026-11-08 19:12 | harness-selftest | (no task) | failed | 1m | – | – | – | – | – |
| 06c1c95e | 2026-11-08 19:21 | harness-selftest | (no task) | completed | 3m | – | – | – | – | – |
| bd681641 | 2026-11-08 19:25 | harness-adjudicate | DH-215 | completed | 1m | 0.10M | 0.08M | 0.03M | 1k | – |
| 679f501d | 2026-11-08 19:26 | harness-task | DH-260 | completed | 6m | 0.95M | 0.80M | 0.15M | 4k | – |
| bd8661f5 | 2026-11-08 19:27 | harness-task | DH-215 | failed | 14m | 3.41M | 3.02M | 0.39M | 12k | – |
| 8d21b9a6 | 2026-11-08 19:42 | harness-adjudicate | DH-215 | completed | 1m | 0.15M | 0.13M | 0.02M | 2k | – |
| 5c772135 | 2026-11-08 19:45 | harness-groom | DH-295 | completed | 3m | 0.98M | 0.76M | 0.22M | 7k | – |
| 513a1b95 | 2026-11-08 19:45 | harness-adjudicate | DH-215 | completed | 1m | 0.14M | 0.11M | 0.03M | 1k | – |
| 6c8ea49a | 2026-11-08 19:48 | harness-task | DH-215 | completed | 9m | 4.63M | 4.45M | 0.18M | 17k | – |
| 94a8fddc | 2026-11-08 19:52 | harness-groom | DH-303 | completed | 4m | 1.52M | 1.24M | 0.28M | 9k | – |
| 08b857de | 2026-11-08 19:57 | harness-adjudicate | DH-303 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| a8d6d9da | 2026-11-08 20:00 | harness-task | DH-303 | failed | 14m | 5.78M | 5.64M | 0.14M | 16k | – |
| 13ac3bc6 | 2026-11-08 20:03 | harness-adjudicate | DH-215 | completed | 1m | 0.10M | 0.08M | 0.03M | 1k | – |
| 0a0bb79d | 2026-11-08 20:05 | harness-task | DH-215 | completed | 6m | 1.20M | 1.09M | 0.11M | 5k | – |
| c3c91ed6 | 2026-11-08 20:15 | harness-task | DH-303 | completed | 6m | 1.64M | 1.45M | 0.19M | 6k | – |
| 84c160d0 | 2026-11-08 20:16 | harness-groom | DH-305 | completed | 3m | 1.05M | 0.89M | 0.16M | 6k | – |
| b6b86ac9 | 2026-11-08 20:20 | harness-adjudicate | DH-305 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| 6ebfcde0 | 2026-11-08 20:23 | harness-task | DH-305 | completed | 11m | 3.01M | 2.72M | 0.29M | 11k | – |
| f8965341 | 2026-11-08 20:23 | harness-adjudicate | DH-303 | completed | 1m | 0.09M | 0.06M | 0.03M | 1k | – |
| 1899a461 | 2026-11-08 20:24 | harness-task | DH-303 | completed | 7m | 1.35M | 1.25M | 0.10M | 5k | – |
| 46e40086 | 2026-11-08 20:35 | harness-adjudicate | DH-305 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| 974ceb24 | 2026-11-08 20:37 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| feb41be9 | 2026-11-08 20:40 | harness-adjudicate | DH-305 | completed | 1m | 0.11M | 0.10M | 0.02M | 1k | – |
| f2bec0cb | 2026-11-08 20:44 | harness-task | DH-305 | completed | 5m | 0.93M | 0.83M | 0.11M | 4k | – |
| 1fe9d63d | 2026-11-08 20:48 | harness-groom | DH-304 | completed | 3m | 1.02M | 0.87M | 0.15M | 6k | – |
| dab2910a | 2026-11-08 20:52 | harness-adjudicate | DH-304 | completed | 1m | 0.13M | 0.12M | 0.02M | 1k | – |
| 0e6bfa21 | 2026-11-08 20:54 | harness-groom | DH-294 | failed | 2m | 0.47M | 0.37M | 0.11M | 4k | – |
| a7facd55 | 2026-11-08 20:55 | harness-task | DH-304 | failed | 29m | 1.70M | 1.57M | 0.14M | 6k | – |
| 6ef9e4bc | 2026-11-08 20:58 | harness-groom | DH-294 | completed | 4m | 1.40M | 1.20M | 0.20M | 10k | – |
| e0def22e | 2026-11-08 21:03 | harness-adjudicate | DH-294 | completed | 1m | 0.16M | 0.14M | 0.02M | 2k | – |
| a32ce71a | 2026-11-08 21:06 | harness-task | DH-294 | failed | 5m | 1.01M | 0.91M | 0.10M | 5k | – |
| 11b8acee | 2026-11-08 21:12 | harness-task | DH-294 | failed | 11m | 5.87M | 5.70M | 0.16M | 18k | – |
| 9877603a | 2026-11-08 21:27 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| b7e3dcff | 2026-11-08 21:31 | harness-selftest | (no task) | completed | 4m | – | – | – | – | – |
| 2b064e05 | 2026-11-08 21:36 | harness-task | DH-304 | failed | 29m | 21.11M | 20.62M | 0.49M | 29k | – |
| 78c23ac4 | 2026-11-08 21:36 | harness-task | DH-294 | failed | 5m | 0.55M | 0.47M | 0.08M | 4k | – |
| 901a6c5c | 2026-11-08 21:43 | harness-task | DH-294 | failed | 7m | 1.14M | 1.04M | 0.10M | 6k | – |
| 93493af2 | 2026-11-08 21:53 | harness-adjudicate | DH-294 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 0d438dd8 | 2026-11-08 21:56 | harness-task | DH-294 | cancelled | 4m | – | – | – | – | – |
| 2f38a852 | 2026-11-08 22:02 | harness-task | DH-294 | failed | 9m | 3.57M | 3.43M | 0.14M | 12k | – |
| c6c99c13 | 2026-11-08 22:06 | harness-adjudicate | DH-304 | completed | 1m | 0.13M | 0.11M | 0.02M | 1k | – |
| 93e1dcd1 | 2026-11-08 22:08 | harness-task | DH-304 | completed | 6m | 1.51M | 1.38M | 0.13M | 6k | – |
| e2e3d71a | 2026-11-08 22:14 | harness-adjudicate | DH-294 | completed | 0m | 0.08M | 0.07M | 0.01M | 1k | – |
| 0252c006 | 2026-11-08 22:16 | harness-integrate | DH-304 | failed | 0m | – | – | – | – | – |
| cd813879 | 2026-11-08 22:17 | harness-task | DH-294 | completed | 15m | 3.55M | 3.31M | 0.24M | 10k | – |
| 97b0b5a0 | 2026-11-08 22:33 | harness-adjudicate | DH-294 | completed | 1m | 0.10M | 0.08M | 0.02M | 1k | – |
| 326eb743 | 2026-11-08 22:36 | harness-task | DH-294 | completed | 10m | 1.82M | 1.64M | 0.17M | 7k | – |
| 249def23 | 2026-11-08 22:39 | harness-adjudicate | DH-304 | completed | 2m | 0.13M | 0.10M | 0.04M | 1k | – |
| 5a043650 | 2026-11-08 22:43 | harness-task | DH-304 | cancelled | 4m | – | – | – | – | – |
| 8f0f920f | 2026-11-08 22:44 | harness-task | DH-304 | cancelled | 3m | – | – | – | – | – |
| 0af2e3fa | 2026-11-08 22:45 | harness-task | DH-304 | completed | 13m | 5.00M | 4.69M | 0.31M | 17k | – |
| 6150201b | 2026-11-08 22:47 | harness-adjudicate | DH-294 | completed | 1m | 0.13M | 0.11M | 0.02M | 1k | – |
| f70fb7a9 | 2026-11-08 22:48 | harness-task | DH-294 | completed | 7m | 1.08M | 0.94M | 0.14M | 5k | – |
| 9536552d | 2026-11-08 22:49 | harness-adjudicate | DH-294 | completed | 1m | 0.10M | 0.08M | 0.02M | 1k | – |
| f23c1ee8 | 2026-11-08 22:52 | harness-task | DH-294 | completed | 6m | 1.26M | 1.17M | 0.10M | 5k | – |
| 4d8f1a0d | 2026-11-08 22:59 | harness-task | DH-304 | completed | 7m | 1.35M | 1.20M | 0.15M | 5k | – |
| a7c3f213 | 2026-11-08 23:10 | harness-selftest | (no task) | completed | 3m | – | – | – | – | – |
| 8ed7d005 | 2026-11-08 23:13 | harness-selftest | (no task) | completed | 3m | – | – | – | – | – |
| 110f21a0 | 2026-11-08 23:23 | harness-groom | DH-311 | completed | 3m | 0.92M | 0.76M | 0.16M | 6k | – |
| 4c60128e | 2026-11-08 23:24 | harness-groom | DH-312 | completed | 3m | 0.93M | 0.80M | 0.12M | 6k | – |
| 24e2dccd | 2026-11-08 23:28 | harness-adjudicate | DH-311 | completed | 1m | 0.06M | 0.05M | 0.01M | 1k | – |
| 63c4a262 | 2026-11-08 23:29 | harness-adjudicate | DH-312 | completed | 1m | 0.11M | 0.10M | 0.02M | 1k | – |
| 2b816ed8 | 2026-11-08 23:32 | harness-task | DH-311 | failed | 6m | 1.06M | 0.96M | 0.10M | 5k | – |
| 051c52e4 | 2026-11-08 23:33 | harness-task | DH-312 | failed | 16m | 5.75M | 5.48M | 0.27M | 14k | – |
| 9adb559c | 2026-11-08 23:40 | harness-task | DH-311 | completed | 13m | 6.54M | 6.37M | 0.17M | 16k | – |
| 5c35aadc | 2026-11-08 23:49 | harness-adjudicate | DH-312 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 0d7c1285 | 2026-11-08 23:52 | harness-task | DH-312 | failed | 5m | 1.04M | 0.93M | 0.11M | 5k | – |
| c9b7f4bb | 2026-11-08 23:53 | harness-adjudicate | DH-311 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| cdf10def | 2026-11-08 23:55 | harness-task | DH-311 | completed | 6m | 1.10M | 0.99M | 0.11M | 5k | – |
| 8603da12 | 2026-11-08 23:59 | harness-task | DH-312 | completed | 8m | 2.03M | 1.86M | 0.17M | 6k | – |
| 057be4c6 | 2026-11-09 00:06 | harness-groom | DH-142 | completed | 3m | 1.05M | 0.84M | 0.21M | 7k | – |
| ed92c304 | 2026-11-09 00:10 | harness-adjudicate | DH-142 | completed | 1m | 0.10M | 0.08M | 0.02M | 1k | – |
| d88f2797 | 2026-11-09 00:11 | harness-groom | DH-301 | completed | 2m | 0.85M | 0.68M | 0.17M | 6k | – |
| ba5d4035 | 2026-11-09 00:12 | harness-task | DH-142 | failed | 6m | 2.13M | 2.01M | 0.12M | 8k | – |
| 99625e39 | 2026-11-09 00:14 | harness-adjudicate | DH-301 | completed | 1m | 0.17M | 0.15M | 0.02M | 1k | – |
| e7e8b9d4 | 2026-11-09 00:19 | harness-task | DH-301 | failed | 7m | 1.78M | 1.66M | 0.11M | 9k | – |
| 740ddf6c | 2026-11-09 00:21 | harness-task | DH-142 | failed | 9m | 3.07M | 2.93M | 0.14M | 10k | – |
| 5ebf2395 | 2026-11-09 00:28 | harness-task | DH-301 | completed | 11m | 4.65M | 4.45M | 0.20M | 16k | – |
| 930bb971 | 2026-11-09 00:31 | harness-task | DH-142 | completed | 19m | 21.03M | 20.76M | 0.26M | 30k | – |
| 7a5c31c3 | 2026-11-09 00:52 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| 3a896515 | 2026-11-09 00:55 | harness-integrate | DH-301 | completed | 0m | – | – | – | – | – |
| 4a502b89 | 2026-11-09 00:55 | harness-integrate | DH-142 | completed | 0m | – | – | – | – | – |
| 41979ef3 | 2026-11-09 00:56 | harness-groom | DH-296 | completed | 4m | 1.04M | 0.86M | 0.18M | 8k | – |
| 893eec41 | 2026-11-09 00:59 | harness-groom | DH-297 | completed | 3m | 0.78M | 0.67M | 0.11M | 7k | – |
| 91c3a6b0 | 2026-11-09 01:01 | harness-adjudicate | DH-296 | completed | 1m | 0.17M | 0.14M | 0.03M | 2k | – |
| 170515da | 2026-11-09 01:02 | harness-integrate | DH-142 | failed | 0m | – | – | – | – | – |
| c5107ffb | 2026-11-09 01:04 | harness-adjudicate | DH-297 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 772387b3 | 2026-11-09 01:04 | harness-task | DH-296 | completed | 17m | 9.41M | 9.17M | 0.23M | 25k | – |
| ef66cc18 | 2026-11-09 01:05 | harness-integrate | DH-142 | completed | 0m | – | – | – | – | – |
| 5f12ad1a | 2026-11-09 01:09 | harness-task | DH-297 | completed | 17m | 8.31M | 8.00M | 0.30M | 27k | – |
| 2fb459ec | 2026-11-09 01:13 | harness-groom | DH-298 | completed | 5m | 1.40M | 1.17M | 0.23M | 11k | – |
| 70a77151 | 2026-11-09 01:14 | harness-groom | DH-290 | completed | 3m | 1.13M | 0.95M | 0.18M | 7k | – |
| cec5d6a6 | 2026-11-09 01:18 | harness-adjudicate | DH-290 | completed | 1m | 0.18M | 0.16M | 0.02M | 1k | – |
| 49b2badd | 2026-11-09 01:19 | harness-adjudicate | DH-298 | completed | 1m | 0.16M | 0.12M | 0.04M | 2k | – |
| 4a2eb636 | 2026-11-09 01:22 | harness-integrate | DH-296 | completed | 0m | – | – | – | – | – |
| cf7e857b | 2026-11-09 01:23 | harness-task | DH-290 | completed | 12m | 4.86M | 4.70M | 0.16M | 16k | – |
| af7bc7dc | 2026-11-09 01:38 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| 37335715 | 2026-11-09 01:41 | harness-adjudicate | DH-297 | completed | 1m | 0.18M | 0.16M | 0.02M | 1k | – |
| 2b05fc1b | 2026-11-09 01:42 | harness-integrate | DH-290 | completed | 0m | – | – | – | – | – |
| a105f2a6 | 2026-11-09 01:45 | harness-groom | DH-299 | failed | 5m | 1.30M | 1.07M | 0.23M | 10k | – |
| ca0dd88e | 2026-11-09 01:45 | harness-task | DH-298 | failed | 12m | 0.85M | 0.75M | 0.10M | 5k | – |
| c305c941 | 2026-11-09 01:46 | harness-groom | DH-248 | completed | 4m | 1.11M | 0.97M | 0.14M | 8k | – |
| 42bbddae | 2026-11-09 01:47 | harness-task | DH-297 | completed | 24m | 2.90M | 2.69M | 0.21M | 9k | – |
| b9364e17 | 2026-11-09 01:53 | harness-groom | DH-299 | completed | 5m | 1.46M | 1.24M | 0.22M | 11k | – |
| 8bf523db | 2026-11-09 01:54 | harness-adjudicate | DH-248 | completed | 1m | 0.16M | 0.12M | 0.03M | 2k | – |
| 66ce8b47 | 2026-11-09 01:55 | harness-groom | DH-289 | failed | 3m | 0.92M | 0.83M | 0.09M | 6k | – |
| 9085ad4b | 2026-11-09 01:58 | harness-task | DH-298 | failed | 14m | 0.78M | 0.67M | 0.11M | 5k | – |
| 63d4234d | 2026-11-09 01:59 | harness-groom | DH-298 | completed | 3m | 0.83M | 0.64M | 0.19M | 5k | – |
| 8bf84658 | 2026-11-09 01:59 | harness-groom | DH-299 | completed | 3m | 0.87M | 0.69M | 0.19M | 6k | – |
| ebfb4e30 | 2026-11-09 01:59 | harness-task | DH-248 | failed | 10m | 0.41M | 0.33M | 0.08M | 4k | – |
| c4ea815b | 2026-11-09 02:15 | harness-selftest | (no task) | completed | 4m | – | – | – | – | – |
| 44631836 | 2026-11-09 02:15 | harness-groom | DH-314 | failed | 4m | 1.36M | 1.15M | 0.22M | 9k | – |
| c418dd66 | 2026-11-09 02:16 | harness-groom | DH-315 | failed | 4m | 1.47M | 1.19M | 0.28M | 10k | – |
| 1f395bff | 2026-11-09 02:20 | harness-adjudicate | DH-297 | completed | 1m | 0.10M | 0.07M | 0.02M | 1k | – |
| 926df681 | 2026-11-09 02:20 | harness-groom | DH-298 | completed | 2m | 0.89M | 0.73M | 0.16M | 6k | – |
| 7b6d5a05 | 2026-11-09 02:20 | harness-groom | DH-299 | completed | 4m | 1.40M | 1.15M | 0.25M | 8k | – |
| 9b00d841 | 2026-11-09 02:23 | harness-task | DH-297 | completed | 27m | 3.72M | 3.49M | 0.23M | 13k | – |
| 06e59eb1 | 2026-11-09 02:25 | harness-adjudicate | DH-314 | completed | 1m | 0.16M | 0.13M | 0.02M | 2k | – |
| ddf0e72d | 2026-11-09 02:26 | harness-adjudicate | DH-315 | completed | 1m | 0.22M | 0.18M | 0.04M | 2k | – |
| c3a9bc14 | 2026-11-09 02:28 | harness-adjudicate | DH-298 | completed | 2m | 0.15M | 0.13M | 0.02M | 2k | – |
| 1cef2d81 | 2026-11-09 02:29 | harness-groom | DH-314 | completed | 3m | 0.91M | 0.77M | 0.14M | 7k | – |
| 9ae95ad6 | 2026-11-09 02:30 | harness-groom | DH-315 | completed | 4m | 1.38M | 1.08M | 0.29M | 10k | – |
| 1daf7468 | 2026-11-09 02:32 | harness-adjudicate | DH-299 | completed | 1m | 0.16M | 0.13M | 0.03M | 2k | – |
| ac1274f4 | 2026-11-09 02:33 | harness-groom | DH-317 | completed | 3m | 1.15M | 0.96M | 0.19M | 7k | – |
| 7b608574 | 2026-11-09 02:34 | harness-task | DH-298 | failed | 13m | 0.84M | 0.72M | 0.11M | 5k | – |
| bafb989b | 2026-11-09 02:36 | harness-adjudicate | DH-314 | completed | 1m | 0.19M | 0.17M | 0.02M | 2k | – |
| a1cb2d62 | 2026-11-09 02:40 | harness-adjudicate | DH-317 | completed | 1m | 0.16M | 0.14M | 0.02M | 2k | – |
| a12a15ad | 2026-11-09 02:42 | harness-groom | DH-316 | completed | 3m | 0.79M | 0.66M | 0.13M | 5k | – |
| 1ec22e83 | 2026-11-09 02:44 | harness-adjudicate | DH-315 | completed | 1m | 0.18M | 0.16M | 0.02M | 2k | – |
| 0afba444 | 2026-11-09 02:48 | harness-adjudicate | DH-316 | completed | 1m | 0.11M | 0.09M | 0.01M | 1k | – |
| 9426cf00 | 2026-11-09 02:49 | harness-task | DH-298 | failed | 4m | – | – | – | – | – |
| 7a315ca9 | 2026-11-09 02:51 | harness-adjudicate | DH-297 | completed | 1m | 0.18M | 0.15M | 0.03M | 2k | – |
| 126f7e74 | 2026-11-09 02:52 | harness-task | DH-299 | failed | 11m | 0.92M | 0.81M | 0.12M | 5k | – |
| 9eea6535 | 2026-11-09 02:54 | harness-groom | DH-298 | completed | 5m | 1.49M | 1.20M | 0.29M | 11k | – |
| c2babf8d | 2026-11-09 02:55 | harness-task | DH-297 | completed | 10m | 1.41M | 1.26M | 0.15M | 6k | – |
| bb1080fb | 2026-11-09 03:04 | harness-task | DH-316 | completed | 9m | 0.89M | 0.73M | 0.17M | 6k | – |
| d6df80c7 | 2026-11-09 03:05 | harness-groom | DH-318 | completed | 4m | 0.94M | 0.76M | 0.18M | 7k | – |
| 378b7d14 | 2026-11-09 03:05 | harness-groom | DH-299 | completed | 3m | 0.82M | 0.68M | 0.14M | 7k | – |
| 1025fe76 | 2026-11-09 03:07 | harness-integrate | DH-297 | completed | 0m | – | – | – | – | – |
| 53ca9745 | 2026-11-09 03:11 | harness-adjudicate | DH-318 | completed | 1m | 0.13M | 0.11M | 0.02M | 2k | – |
| b882f114 | 2026-11-09 03:13 | harness-groom | DH-319 | completed | 3m | 0.85M | 0.68M | 0.18M | 6k | – |
| 956d4cea | 2026-11-09 03:13 | harness-groom | DH-320 | completed | 3m | 0.94M | 0.74M | 0.19M | 6k | – |
| b03d09ba | 2026-11-09 03:14 | harness-groom | DH-321 | completed | 2m | 0.58M | 0.48M | 0.10M | 4k | – |
| 747de756 | 2026-11-09 03:16 | harness-groom | DH-322 | completed | 4m | 0.68M | 0.56M | 0.11M | 5k | – |
| 78d1f4d9 | 2026-11-09 03:16 | harness-groom | DH-323 | completed | 4m | 0.99M | 0.81M | 0.18M | 6k | – |
| 7232d424 | 2026-11-09 03:17 | harness-groom | DH-324 | completed | 3m | 0.58M | 0.50M | 0.08M | 4k | – |
| e0536336 | 2026-11-09 03:21 | harness-integrate | DH-316 | failed | 0m | – | – | – | – | – |
| 366613ca | 2026-11-09 03:22 | harness-groom | DH-319 | completed | 3m | 0.92M | 0.78M | 0.14M | 6k | – |
| 906ca12e | 2026-11-09 03:23 | harness-task | DH-314 | failed | 8m | 0.51M | 0.43M | 0.08M | 4k | – |
| 508d6e40 | 2026-11-09 03:23 | harness-groom | DH-322 | completed | 4m | 1.26M | 1.01M | 0.25M | 9k | – |
| 0d77c980 | 2026-11-09 03:23 | harness-groom | DH-320 | completed | 4m | 1.31M | 1.05M | 0.26M | 8k | – |
| 814e4ed6 | 2026-11-09 03:24 | harness-task | DH-318 | completed | 39m | 8.23M | 7.92M | 0.31M | 21k | – |
| 9aee67cb | 2026-11-09 03:28 | harness-adjudicate | DH-319 | completed | 1m | 0.12M | 0.10M | 0.02M | 2k | – |
| a606cbe8 | 2026-11-09 03:30 | harness-task | DH-316 | completed | 10m | 0.67M | 0.57M | 0.10M | 4k | – |
| a4e7b2ff | 2026-11-09 03:32 | harness-adjudicate | DH-322 | completed | 1m | 0.10M | 0.06M | 0.04M | 2k | – |
| 469f45e8 | 2026-11-09 03:37 | harness-adjudicate | DH-320 | completed | 1m | 0.24M | 0.20M | 0.04M | 2k | – |
| 0197b16d | 2026-11-09 03:41 | harness-groom | DH-323 | completed | 6m | 1.21M | 1.00M | 0.21M | 9k | – |
| 4bbdc8a5 | 2026-11-09 03:42 | harness-groom | DH-321 | completed | 5m | 1.44M | 1.18M | 0.26M | 9k | – |
| 74ffdadd | 2026-11-09 03:42 | harness-adjudicate | DH-314 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| 76e16503 | 2026-11-09 03:42 | harness-groom | DH-324 | completed | 5m | 1.00M | 0.83M | 0.17M | 6k | – |
| eb5459a0 | 2026-11-09 03:43 | harness-integrate | DH-316 | completed | 0m | – | – | – | – | – |
| 3b6eb8d9 | 2026-11-09 03:50 | harness-adjudicate | DH-323 | completed | 1m | 0.14M | 0.12M | 0.02M | 2k | – |
| ce51bf74 | 2026-11-09 03:52 | harness-integrate | DH-316 | completed | 0m | – | – | – | – | – |
| 735851cb | 2026-11-09 03:54 | harness-adjudicate | DH-324 | completed | 1m | 0.12M | 0.10M | 0.02M | 1k | – |
| 08ac12ce | 2026-11-09 03:59 | harness-adjudicate | DH-321 | completed | 1m | 0.11M | 0.10M | 0.02M | 1k | – |
| b07d1f86 | 2026-11-09 04:03 | harness-groom | DH-325 | completed | 3m | 1.19M | 1.02M | 0.17M | 6k | – |
| f4199cba | 2026-11-09 04:08 | harness-adjudicate | DH-325 | completed | 1m | 0.15M | 0.13M | 0.03M | 1k | – |
| 0e7baa56 | 2026-11-09 04:13 | harness-selftest | (no task) | completed | 4m | – | – | – | – | – |
| 4a99c24e | 2026-11-09 04:19 | harness-adjudicate | DH-297 | completed | 1m | 0.14M | 0.11M | 0.03M | 2k | – |
| cb2043fd | 2026-11-09 04:19 | harness-adjudicate | DH-318 | completed | 1m | 0.11M | 0.10M | 0.02M | 1k | – |
| 801e556a | 2026-11-09 04:19 | harness-task | DH-314 | failed | 19m | 0.99M | 0.89M | 0.10M | 6k | – |
| 2e72d164 | 2026-11-09 04:19 | harness-groom | DH-326 | completed | 4m | 1.22M | 1.09M | 0.13M | 8k | – |
| b60ad524 | 2026-11-09 04:20 | harness-groom | DH-327 | completed | 2m | 0.45M | 0.36M | 0.09M | 3k | – |
| ae358251 | 2026-11-09 04:23 | harness-integrate | DH-316 | completed | 0m | – | – | – | – | – |
| d4893097 | 2026-11-09 04:23 | harness-task | DH-297 | failed | 14m | 0.41M | 0.32M | 0.08M | 4k | – |
| 33bdc1d1 | 2026-11-09 04:24 | harness-task | DH-318 | completed | 17m | 1.57M | 1.48M | 0.09M | 6k | – |
| ec3cb4de | 2026-11-09 04:26 | harness-adjudicate | DH-326 | completed | 2m | 0.17M | 0.12M | 0.05M | 2k | – |
| ed5f15b2 | 2026-11-09 04:28 | harness-adjudicate | DH-326 | completed | 1m | 0.15M | 0.12M | 0.03M | 2k | – |
| e6de1e31 | 2026-11-09 04:42 | harness-task | DH-297 | completed | 22m | 2.13M | 1.93M | 0.20M | 8k | – |
| b1b68e7d | 2026-11-09 04:44 | harness-integrate | DH-318 | completed | 0m | – | – | – | – | – |
| 151105a0 | 2026-11-09 04:48 | harness-groom | DH-329 | completed | 3m | 0.83M | 0.69M | 0.14M | 5k | – |
| 21e2315b | 2026-11-09 04:53 | harness-adjudicate | DH-329 | completed | 1m | 0.11M | 0.10M | 0.02M | 1k | – |
| cd611a40 | 2026-11-09 05:01 | harness-task | DH-329 | completed | 9m | 1.59M | 1.48M | 0.11M | 8k | – |
| 371f7e71 | 2026-11-09 05:05 | harness-adjudicate | DH-297 | completed | 4m | 0.15M | 0.13M | 0.02M | 1k | – |
| 619f74fd | 2026-11-09 05:12 | harness-integrate | DH-329 | completed | 0m | – | – | – | – | – |
| 78caac2b | 2026-11-09 05:16 | harness-task | DH-297 | completed | 8m | 1.42M | 1.29M | 0.13M | 6k | – |
| c88b69fb | 2026-11-09 05:26 | harness-integrate | DH-297 | completed | 0m | – | – | – | – | – |
| d2b07c28 | 2026-11-09 05:41 | harness-adjudicate | DH-297 | completed | 1m | 0.09M | 0.07M | 0.02M | 1k | – |
| c4db1dcf | 2026-11-09 05:54 | harness-selftest | (no task) | completed | 4m | – | – | – | – | – |
| e4bdad4f | 2026-11-09 05:59 | harness-task | DH-314 | failed | 2m | 0.32M | 0.27M | 0.06M | 3k | – |
| b2a2afd0 | 2026-11-09 05:59 | harness-task | DH-297 | failed | 1m | 0.27M | 0.21M | 0.06M | 3k | – |
| a7ae110a | 2026-11-09 06:12 | harness-selftest | (no task) | completed | 5m | – | – | – | – | – |
| b3aa717d | 2026-11-09 06:50 | harness-task | DH-297 | completed | 11m | 0.98M | 0.88M | 0.10M | 5k | – |
| 0e7edf01 | 2026-11-09 06:50 | harness-task | DH-314 | failed | 8m | 0.81M | 0.72M | 0.09M | 6k | – |
| 5beaaa3a | 2026-11-09 07:02 | harness-task | DH-319 | failed | 49m | – | – | – | – | – |
| b4152fd0 | 2026-11-09 07:03 | harness-task | DH-314 | failed | 25m | 1.22M | 1.10M | 0.12M | 8k | – |
| c0d23837 | 2026-11-09 07:03 | harness-integrate | DH-297 | completed | 0m | – | – | – | – | – |
| d6f109c7 | 2026-11-09 07:31 | harness-task | DH-322 | failed | 20m | – | – | – | – | – |
| a35ddbcf | 2026-11-09 07:33 | harness-task | DH-314 | failed | 16m | 0.60M | 0.50M | 0.10M | 5k | – |
| 2f61fde4 | 2026-11-09 07:46 | harness-task | DH-322 | failed | 6m | – | – | – | – | – |
| 902d316a | 2026-11-09 07:46 | harness-task | DH-319 | cancelled | 5m | – | – | – | – | – |
| 15ca7736 | 2026-11-09 08:05 | harness-groom | DH-331 | failed | 4m | 1.20M | 0.91M | 0.29M | 8k | – |
| d56dd7fe | 2026-11-09 08:23 | harness-task | DH-331 | failed | 5m | 0.75M | 0.66M | 0.09M | 5k | – |
| 6d7fbcaf | 2026-11-09 08:38 | harness-task | DH-331 | failed | 6m | 1.62M | 1.52M | 0.11M | 7k | – |
| f7b85dff | 2026-11-09 08:46 | harness-integrate | DH-331 | completed | 0m | – | – | – | – | – |
| 228d01ce | 2026-11-09 08:56 | harness-selftest | DH-331 | failed | 3m | – | – | – | – | – |
| 84436c21 | 2026-11-09 09:40 | harness-selftest | DH-331 | completed | 3m | – | – | – | – | – |
| 60bf6710 | 2026-11-09 10:25 | harness-selftest | DH-334 | completed | 2m | – | – | – | – | – |
| 1d793a09 | 2026-11-09 10:36 | harness-task | DH-330 | failed | 4m | 0.26M | 0.22M | 0.03M | 1k | – |
| ff11fe1c | 2026-11-09 12:01 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| 50524bf7 | 2026-11-09 12:03 | harness-selftest | (no task) | failed | 3m | – | – | – | – | – |
| c98fad50 | 2026-11-09 12:31 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| bf8cd572 | 2026-11-09 12:39 | harness-task | DH-330 | completed | 10m | 3.40M | 3.28M | 0.12M | 11k | – |
| f294e4eb | 2026-11-09 12:50 | harness-integrate | DH-330 | completed | 0m | – | – | – | – | – |
| 71c65eca | 2026-11-09 13:06 | harness-selftest | (no task) | failed | 2m | – | – | – | – | – |
| a20eefbe | 2026-11-09 13:51 | harness-integrate | DH-341 | completed | 0m | – | – | – | – | – |
| d99ef761 | 2026-11-09 14:03 | harness-integrate | DH-340 | completed | 0m | – | – | – | – | – |
| 67cbac88 | 2026-11-09 14:10 | harness-selftest | (no task) | completed | 3m | – | – | – | – | – |
| fdf5afdc | 2026-11-09 14:27 | harness-task | DH-173 | completed | 14m | 3.05M | 2.94M | 0.11M | 13k | – |
| d09fd7da | 2026-11-09 14:27 | harness-task | DH-327 | completed | 14m | 2.24M | 2.05M | 0.19M | 7k | – |
| bc6588b6 | 2026-11-09 14:51 | harness-integrate | DH-173 | completed | 0m | – | – | – | – | – |
| 981b26e3 | 2026-11-09 15:01 | harness-selftest | (no task) | failed | 2m | – | – | – | – | – |
| 07ccdcf0 | 2026-11-09 15:12 | harness-integrate | DH-327 | completed | 0m | – | – | – | – | – |
| fea2e02a | 2026-11-09 15:56 | harness-integrate | DH-343 | completed | 0m | – | – | – | – | – |
| a97b0a31 | 2026-11-09 16:01 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| c353ad74 | 2026-11-09 16:12 | harness-task | DH-342 | completed | 19m | 6.45M | 6.32M | 0.13M | 15k | – |
| 7310f055 | 2026-11-09 16:12 | harness-task | DH-317 | completed | 32m | 9.21M | 8.85M | 0.36M | 17k | – |
| 5bb4bb9b | 2026-11-09 16:16 | harness-task | DH-178 | failed | 11m | 1.96M | 1.88M | 0.08M | 5k | – |
| f12114c9 | 2026-11-09 16:33 | harness-task | DH-178 | completed | 17m | 3.41M | 3.30M | 0.11M | 7k | – |
| cf96215f | 2026-11-09 16:42 | harness-task | DH-62 | failed | 24m | 4.39M | 4.30M | 0.10M | 11k | – |
| a9986c26 | 2026-11-09 16:46 | harness-task | DH-53 | failed | 22m | 3.23M | 3.12M | 0.10M | 7k | – |
| d35b9756 | 2026-11-09 16:49 | harness-task | DH-326 | completed | 21m | 9.16M | 8.95M | 0.20M | 18k | – |
| 4d026afe | 2026-11-09 17:35 | harness-integrate | DH-344 | completed | 0m | – | – | – | – | – |
| c4f899d0 | 2026-11-09 17:56 | harness-selftest | (no task) | completed | 2m | – | – | – | – | – |
| b7beccbd | 2026-11-09 18:14 | harness-integrate | DH-178 | completed | 0m | – | – | – | – | – |
| 0b8d265a | 2026-11-09 18:26 | harness-selftest | (no task) | completed | 4m | – | – | – | – | – |
| e7b1505c | 2026-11-09 18:27 | harness-selftest | (no task) | failed | 0m | – | – | – | – | – |
| a5706d36 | 2026-11-09 18:28 | harness-selftest | (no task) | failed | 4m | – | – | – | – | – |
| 4b1aa2c7 | 2026-11-09 18:41 | harness-task | DH-62 | failed | 32m | 7.08M | 6.91M | 0.17M | 16k | – |
| 66ebb50a | 2026-11-09 18:46 | harness-task | DH-161 | completed | 22m | 3.54M | 3.22M | 0.32M | 13k | – |
| 32bc9821 | 2026-11-09 18:55 | harness-integrate | DH-342 | completed | 0m | – | – | – | – | – |
| 1fe319aa | 2026-11-09 19:17 | harness-selftest | (no task) | completed | 3m | – | – | – | – | – |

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

## DH-178 isolated runtime qualification, 2026-11-09

This explicit operator canary used a separate Archon home and is outside the generated totals above. Raw evidence is retained in the DH-178 qualification packet; it is not a harness-task build.

| Run | Wall time | Input, all | Cached | Non-cached | Output | USD |
|---|---|---|---|---|---|---|
| 28666f7c-6065-4706-ab84-79fabc8b2fd6 | 12.016 s | 13,245 | 0 | 13,245 | 16 | unknown |

The actual Codex execution records requested model `gpt-6.1-terra`, effort `high` and structured result `approve`; the provider does not report the resolved model or USD. The preceding operator registration and PATH refusals are retained separately and are not successful model calls. Offline fake-CLI loop/preflight checks and model-free safe-directory runs are separate evidence. Release validation also exercised the previously authorized Claude plugin/session load; that path supplies no measured model usage.
