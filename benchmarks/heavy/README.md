# Heavy benchmark local trial

Run a seeded SWE-bench Verified sample with plain Claude Code and with Hornbook on the same credential-free local model. The score card records whether Harbor resolved each instance. A local trial is always inconclusive as evidence of a gain. The [offline planner](plan.mjs) can preview selection and the supplied resource settings. See [the short benchmark command](../../docs/guide/benchmark.md) and [externally judged projects](../../docs/guide/checks.md) for the regular Hornbook options.

## Prepare trusted inputs

Use Linux, Node 22+, Git, tar, and a local Docker Engine that supports the isolated IPv4 gateway mode for internal bridges. The runner uses the local Unix Docker socket and refuses an unverifiable bridge. Prepare these inputs before starting, in a trusted environment with no solver running.

1. For the one-pair proof, use `astropy__astropy-12907` from [SWE-bench Verified revision `78f471b`](https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified/tree/78f471bf655a3137b2e8a75af1501690ec009ec3). Generate a Harbor export with [the v0.27.0 SWE-bench adapter](https://github.com/harbor-framework/harbor/tree/v0.27.0/adapters/swebench). Supply the pinned `test` split to the adapter's loader. Its default `load_dataset` call follows a moving dataset name, so simply pinning the adapter is insufficient. Keep the repository for this instance locally available with base `d16bfe05a744909de4b27f5875fe0d4ed41ce607`; the runner stages a depth-one copy by exact commit. The pinned dataset tree ships no separate license file. The Harbor overview labels the benchmark and dataset Apache 2.0, and the SWE-bench tooling repository carries MIT. Astropy's source at this instance's base carries BSD-3-Clause terms. Keep rows, source, reference solutions and patches within the private trial, with upstream notices intact. [Dataset tree](https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified/tree/78f471bf655a3137b2e8a75af1501690ec009ec3) · [Harbor overview](https://github.com/harbor-framework/harbor/blob/v0.27.0/adapters/swebench/README.md) · [SWE-bench license](https://github.com/SWE-bench/SWE-bench/blob/main/LICENSE) · [Astropy base license](https://github.com/astropy/astropy/blob/d16bfe05a744909de4b27f5875fe0d4ed41ce607/LICENSE.rst)
2. Record the exact export during trusted setup as a separate JSON snapshot. It has `dataset` set to `swe-bench/swe-bench-verified`, `adapter` set to `harbor-swebench-v0.27.0`, the full `revision`, and an `instances` object keyed by the exported IDs. Each entry maps `instruction.md`, `task.toml`, `environment/Dockerfile`, `tests/test.sh` `tests/config.json` and `solution/solve.sh` to the lowercase SHA-256 of their bytes. Record the snapshot file's SHA-256 in the config during setup. A one-directory export gives one pair, and a larger staged export uses SHA-256 rank of the seed and ID. The runner matches the staged IDs, verifies every instance directory and file against the snapshot, then checks the selected instruction and instance data before creating any container.
3. Prepare an installed Hornbook release in the supplied project with every rendered AI node bound to `claude` and the exact local model, including groom and build. Declare `checks: none` for the externally judged project and pre-stage the release using the ordinary build and install commands. The solver image needs Node, Git, tar, a compatible `hb`, Claude Code, and installed release tool directories under `/opt/benchmark/tools` as produced by `hb tools`. Include any local developer tooling the benchmark repository needs. Use the same solver image for both arms, with no credential or evaluation files. The runner copies the selected release into the harness arm, installs it there, stages the tools, and registers Claude in a fresh `ARCHON_HOME`.
4. Prepare a local gateway image with a local model, Node 22+, and an Anthropic-compatible server that can listen on the internal network. Its command must serve the specified model from local weights, respond to credential-free `/v1/messages` with the exact model and token usage, and support Claude Code's streaming and tool protocol. Stage any runtime, weights and configuration into the image during trusted setup. Run the image as UID/GID 1000 with a read-only root. The runner allows only this image and one solver on the internal bridge. Docker DNS resolves the gateway alias and receives an unreachable upstream address. Claude Code gets a literal placeholder for its key variable, which the gateway treats as a noncredential. Use the same gateway and model for both arms.
5. Starting from the adapter's `environment/Dockerfile` and a pinned digest of its SWE-bench instance image, stage a verifier image per task. Keep `/testbed` clean and detached at the instance base with its Conda `testbed` environment. Copy the exact `tests/test.sh` and `tests/config.json` into root-owned, nonwritable `/tests`; keep the solution directory out. Give UID/GID 1000 write access to `/testbed`, `/logs/verifier`, a precreated `/parser.py`, and `/opt/benchmark/uv-cache`. Ensure `uv` is on PATH outside root's home and a compatible Python 3.11+ interpreter is present. Populate that cache by running the original test script on the base image with `UV_CACHE_DIR=/opt/benchmark/uv-cache`, including the inline parser dependencies `swebench==4.0.3`, `datasets==2.16.1` and `fastcore<1.11`. Then return `/testbed` to the clean base and remove the generated reward and report before pinning the final image. Run it with `UV_OFFLINE=1` at evaluation time. The runner overrides the adapter's public network mode with Docker `none`, proves the pristine base yields a valid failed report, and runs the adapter’s unchanged test and scoring sections in separate fresh offline containers for each patch. The patched checkout runs only the test section. The runner captures the test stream as it is emitted and checks the test command’s exit status before Harbor’s shell can discard it. The clean scoring container receives that captured stream and owns the parser, cache and report. It requires the pinned parser to observe every expected test and the report to account for each one. An interruption or incomplete report excludes the pair as an infrastructure failure. Harbor’s grading still depends on what the test process prints, so use this trial with ordinary benchmark patches. Seed the parser cache for both the original script and a second script with the same inline dependency metadata, so the observation check also runs offline. [Adapter inputs and templates](https://github.com/harbor-framework/harbor/tree/v0.27.0/adapters/swebench/src/swebench_adapter/task-template)

For the sample export, the following runs with the adapter's dependencies in the trusted setup environment and `PYTHONPATH` pointing to `adapters/swebench/src` in the v0.27.0 checkout.

```python
from datasets import load_dataset
from pathlib import Path
from swebench_adapter import adapter

snapshot = load_dataset("SWE-bench/SWE-bench_Verified", revision="78f471bf655a3137b2e8a75af1501690ec009ec3")
adapter.load_dataset = lambda _: snapshot
adapter.SWEBenchAdapter(
    Path("/staging/verified"), instance_id="astropy__astropy-12907"
).run()
```

Use local image IDs from `docker image inspect --format '{{.Id}}' IMAGE` in the config. Each placeholder digest below stands for the exact value recorded during trusted setup.

```json
{
  "dataset": {
    "path": "/staging/verified",
    "revision": "78f471bf655a3137b2e8a75af1501690ec009ec3",
    "snapshot": "/staging/snapshot.json",
    "snapshotSha256": "<64 hex digits>"
  },
  "sources": {
    "astropy__astropy-12907": {
      "path": "/staging/astropy",
      "verifierImage": "sha256:<verifier image ID>",
      "verifierSeconds": 900
    }
  },
  "releaseId": "benchmark-0.1.0",
  "provider": "claude",
  "model": "local-model",
  "gateway": "http://benchmark-gateway:8000",
  "gatewayService": {
    "image": "sha256:<gateway image ID>",
    "argv": ["/opt/benchmark/serve"],
    "cpus": 4,
    "memoryMb": 8192
  },
  "solverImage": "sha256:<solver image ID>",
  "authorizationSeconds": 900,
  "count": 1,
  "seed": "pilot-1",
  "mode": "local",
  "perArm": { "nanoUsd": 0, "tokens": 2000000, "seconds": 3600, "cpus": 2, "memoryMb": 4096 }
}
```

The per-arm time, CPU and memory settings are enforced. Token settings from the planner are for planning and reporting; the staged Hornbook release can also carry its own normal run limits. The runner records reported token totals when available.

## Run the probe and one public pair

The operator runs these commands outside workflow nodes. Run the actual-route probe first. It checks the bridge and container metadata, tests for a host canary and forbidden files and environment, attempts direct TCP to an off-bridge TEST-NET address from both containers, and requires a credential-free message from the selected model. The public run repeats the checks with its own fresh resources.

```sh
node benchmarks/heavy/run.mjs /path/to/project /path/to/config.json --probe
node benchmarks/heavy/run.mjs /path/to/project /path/to/config.json /path/to/scorecards
```

For each pair, the runner creates the fresh project, bare local origin and disposable ledger, then prints an exact `docker exec` command for a second terminal. In that terminal, the operator acts as the named human role holder. Use your own explanations for the two delegation channels.

```sh
hb task new "Implement the selected benchmark issue" \
  --owner human:benchmark-operator --po human:benchmark-operator \
  --coordinator human:benchmark-operator --implementer claude:benchmark-implementer \
  --as human:benchmark-operator
hb task delegate BENCH-1 --role po --delegate claude:benchmark-po \
  --channel "I authorize the PO for this disposable benchmark task" --as human:benchmark-operator
hb task delegate BENCH-1 --role coordinator --delegate claude:benchmark-coordinator \
  --channel "I authorize the coordinator for this disposable benchmark task" --as human:benchmark-operator
```

Press Enter in the runner after both delegations report effective. The runner reads the ledger before continuing the same attempt. The waiting period is outside both arm timers. It saves the task card with the identical issue and runs groom, READY, claim and build through Hornbook. It grades the claim-to-head patch only when the counted build receipt and the fetched delivered head agree. The plain arm plans and implements in one Claude Code session.

Score cards are written to `<scorecards>/<release-id>/<release-content>/heavy-<run-id>.json`. They include inputs, settings, gate and delegation references, report hashes, wall time, known token totals, and zero model charge. A verifier outcome requires a report for the selected instance with consistent reward, exit status, and test results. Agent, gate and time failures count as unsuccessful. Missing arms and infrastructure failures exclude the pair with a reason and a possible bias flag. The mean harness-minus-plain binary difference uses a seeded 95% interval from 10,000 resampled pairs when two or more complete pairs exist. An excluded pair or an interval that includes zero also makes the result inconclusive.

Give the coordinator the commands, config and release identities, score card, ledger and gate references from the card, and cleanup evidence. Use `docker ps -a --filter name=hb-heavy-` and `docker network ls --filter name=hb-heavy-` before and after the successful pair and after a refused run, for example with a deliberately mismatched model or by closing the authorization prompt before authorizing. Record a blocked proof when any prerequisite is missing.

## Dataset assessment

Cost figures are planning scenarios for **one pair**, excluding local compute, storage and image transfers. With Claude Haiku 4.5 at $1 per million uncached input tokens and $5 per million output tokens, a pair consuming 2 million input plus 50,000 output tokens across both arms would cost about **$2.25**. A larger pair consuming 6 million input and 150,000 output tokens would cost about **$6.75**. These token assumptions are illustrative, and historical SWE-bench Lite comparisons on this project averaged roughly $14 per pair with a different model and harness release. Quote the actual selected provider, cache rates and token limits before a paid run. [Anthropic API pricing](https://claude.com/pricing)

| Dataset | Size and terms | Harbor support and selection | Budget scenario |
| --- | --- | --- | --- |
| SWE-bench Verified | 500 tasks. MIT for the SWE-bench project. Upstream repositories retain their own licenses and the dataset card does not state a separate grant. Use the public benchmark distribution for evaluation and keep the source, task data and patches local. [Dataset](https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified) · [SWE-bench license](https://github.com/SWE-bench/SWE-bench/blob/main/LICENSE) | Selected. The maintained adapter produces per-task images and a binary test-based verifier. Its parity notes identify known outliers. [Harbor adapter](https://github.com/harbor-framework/harbor/blob/v0.27.0/adapters/swebench/README.md) | $2.25 starting scenario |
| SWE-bench Live | 1,319 tasks at initial release, with later updates. Dataset card lists MIT. [Dataset](https://huggingface.co/datasets/SWE-bench-Live/SWE-bench-Live) | Supplies per-instance environments and its own evaluator. A compatible, pinned Harbor adapter for this exact variant was unverified. Excluded to keep the first evaluator bounded to one dataset. | $2.25 starting scenario |
| SWE-bench Pro public | 731 V1 tasks or 642 V2 tasks. MIT tooling and project-specific terms for the task material, including copyleft repositories. [Dataset](https://huggingface.co/datasets/ScaleAI/SWE-bench_Pro) | Harbor adapter and native V2 task directories. Longer tasks and a separate verifier increase setup and model costs. [V2 release](https://github.com/scaleapi/SWE-bench_Pro-os/tree/main/v2) | $6.75 longer-task scenario |
| FeatureBench | 200 full-set tasks. MIT evaluator code and separately governed dataset materials. [Evaluator](https://github.com/EnvCommons/FeatureBench) · [Dataset](https://huggingface.co/datasets/LiberCoders/FeatureBench) | Harbor adapter available. Excluded pending review of task-data terms and to keep the initial comparison on issue resolution. [Harbor adapter](https://github.com/harbor-framework/harbor/blob/v0.27.0/adapters/featurebench/README.md) | $6.75 longer-task scenario |
| RoadmapBench | 115 multi-target tasks. Dataset card lists MIT. [Dataset](https://huggingface.co/datasets/UnipatAI/RoadmapBench) | Native Harbor format. Excluded because the evaluation spans version upgrades and needs a multi-target workflow. | $6.75 longer-task scenario |
| Terminal-Bench 2.0 | 89 tasks under Apache-2.0. [Dataset and license](https://github.com/harbor-framework/terminal-bench-2) | Native Harbor format. Many tasks are terminal operations without a project patch deliverable. | $2.25 starting scenario with high task variability |
| WorkBuddy-Bench Code | 80 Python repository tasks. Custom Tencent terms contain a territorial limitation. [Benchmark](https://github.com/Tencent/workbuddy-bench) · [License](https://github.com/Tencent/workbuddy-bench/blob/main/LICENSE) | Excluded. The published Harness² integration uses a patched Harbor runtime. Its sandbox and credential setup is unsuitable here. [Integration](https://github.com/google-research/harness2/blob/main/docs/BENCHMARKS.md) | $6.75 longer-task scenario, excluding verifier cost |

Harness² Table 1 reports Gemini 3.5 Flash Code baseline scores of 73.4 with OpenCode and 74.0 with Codex, with standard deviations of 3.6 and 1.7 respectively. It used 40 held-out Code tasks and benchmark-specific scores. The dataset, metric, runtime and evaluation protocol differ from the proposed SWE-bench binary comparison. [Harness² evaluation and dataset split](https://arxiv.org/html/2610.14224v1#S3)
