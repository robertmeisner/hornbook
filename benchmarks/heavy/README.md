# Heavy benchmark local trial

Run a seeded SWE-bench Verified sample with plain Claude Code and with Hornbook on the same credential-free local model. The score card records whether Harbor resolved each instance. A local trial is always inconclusive as evidence of a gain. The [offline planner](plan.mjs) can preview selection and the supplied resource settings. See [the short benchmark command](../../docs/guide/benchmark.md) and [externally judged projects](../../docs/guide/checks.md) for the regular Hornbook options.

## Prepare trusted inputs

Use Linux, Node 22+, Git, tar, and a local Docker Engine that supports the isolated IPv4 gateway mode for internal bridges. The runner uses the local Unix Docker socket and refuses an unverifiable bridge. Prepare these inputs before starting, in a trusted environment with no solver running.

1. For the one-pair proof, use `astropy__astropy-12907` from [SWE-bench Verified revision `78f471b`](https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified/tree/78f471bf655a3137b2e8a75af1501690ec009ec3). Generate a Harbor export with [the v0.27.0 SWE-bench adapter](https://github.com/harbor-framework/harbor/tree/v0.27.0/adapters/swebench). Supply the pinned `test` split to the adapter's loader. Its default `load_dataset` call follows a moving dataset name, so simply pinning the adapter is insufficient. Keep the repository for this instance locally available with base `d16bfe05a744909de4b27f5875fe0d4ed41ce607`; the runner stages a depth-one copy by exact commit. The pinned dataset tree ships no separate license file. The Harbor overview labels the benchmark and dataset Apache 2.0, and the SWE-bench tooling repository carries MIT. Astropy's source at this instance's base carries BSD-3-Clause terms. Keep rows, source, reference solutions and patches within the private trial, with upstream notices intact. [Dataset tree](https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified/tree/78f471bf655a3137b2e8a75af1501690ec009ec3) · [Harbor overview](https://github.com/harbor-framework/harbor/blob/v0.27.0/adapters/swebench/README.md) · [SWE-bench license](https://github.com/SWE-bench/SWE-bench/blob/main/LICENSE) · [Astropy base license](https://github.com/astropy/astropy/blob/d16bfe05a744909de4b27f5875fe0d4ed41ce607/LICENSE.rst)
2. Record the exact export during trusted setup as a separate JSON snapshot. It has `dataset` set to `swe-bench/swe-bench-verified`, `adapter` set to `harbor-swebench-v0.27.0`, the full `revision`, and an `instances` object keyed by the exported IDs. Each entry maps `instruction.md`, `task.toml`, `environment/Dockerfile`, `tests/test.sh`, `tests/config.json` and `solution/solve.sh` to the lowercase SHA-256 of their bytes. Record the snapshot file's SHA-256 in the config during setup. A one-directory export gives one pair, and a larger staged export uses SHA-256 rank of the seed and ID. The runner matches the staged IDs, verifies every instance directory and file against the snapshot, then checks the selected instruction and instance data before creating any container.
3. Prepare an installed Hornbook release in the supplied project with every rendered AI node bound to `claude` and the exact local model, including groom and build. Admission checks prompt, command, and single-agent loop nodes and refuses composed workflows, including `loop_group`. Declare `checks: none` for the externally judged project and pre-stage the release using the ordinary build and install commands. The solver image needs Node, Git, tar, a compatible `hb`, Claude Code, and installed release tool directories under `/opt/benchmark/tools` as produced by `hb tools`. Include any local developer tooling the benchmark repository needs. Use the same solver image for both arms, with no credential or evaluation files. The runner copies the selected release into the harness arm, installs it there, stages the tools in the solver’s executable disposable home, and registers Claude in a fresh `ARCHON_HOME`.
4. Prepare a local gateway image with a local model, Node 22+, and an Anthropic-compatible server that can listen on the internal network. Its command must serve the specified model from local weights, respond to credential-free `/v1/messages` with the exact model and token usage, and support Claude Code's streaming and tool protocol. Stage any runtime, weights and configuration into the image during trusted setup. Run the image as UID/GID 1000 with a read-only root. The runner allows only this image and one solver on the internal bridge. Docker DNS resolves the gateway alias and receives an unreachable upstream address. Claude Code gets a literal placeholder for its key variable, which the gateway treats as a noncredential. Use the same gateway and model for both arms.
5. Starting from the adapter's `environment/Dockerfile` and a pinned digest of its SWE-bench instance image, stage a verifier image per task. Keep `/testbed` clean and detached at the instance base with its Conda `testbed` environment. Copy the exact `tests/test.sh` and `tests/config.json` into root-owned, nonwritable `/tests` and omit the solution directory. Give UID/GID 1000 write access to `/testbed`, the Conda `testbed` environment, `/logs/verifier`, a precreated `/parser.py`, and `/opt/benchmark/uv-cache`. Stage the project wheels and the parser cache as described below. [Adapter inputs and templates](https://github.com/harbor-framework/harbor/tree/v0.27.0/adapters/swebench/src/swebench_adapter/task-template)

### Stage the offline verifier

The Astropy image for Linux AMD64 is `swebench/sweb.eval.x86_64.astropy_1776_astropy-12907@sha256:7485c1e3c8861efd0c6a4a78b952857592e541031039000d25e9481f045dc4a3`. Its checkout starts at a SWE-bench preparation commit. Detach at `d16bfe05a744909de4b27f5875fe0d4ed41ce607` before staging. In the connected image build, use the image's Conda Python and compiler to populate a wheelhouse with the editable install's build requirements and the project's runtime and test dependencies:

```sh
cd /testbed
python=/opt/miniconda3/envs/testbed/bin/python
mkdir -p /opt/benchmark/wheels
"$python" -m pip wheel --wheel-dir /opt/benchmark/wheels \
  'setuptools==68.0.0' 'setuptools_scm>=6.2,<8' wheel \
  'cython==0.29.22' oldest-supported-numpy extension-helpers
"$python" -m pip wheel --wheel-dir /opt/benchmark/wheels \
  numpy==1.25.2 pyerfa==2.0.0.3 PyYAML==6.0.1 packaging==23.1 pytest==7.4.0 \
  pytest-astropy==0.10.0 pytest-astropy-header==0.2.2 pytest-xdist==3.3.1
```

The runner sets `PIP_NO_INDEX=1` and `PIP_FIND_LINKS=/opt/benchmark/wheels` for the adapter’s test section, including its isolated `pip install -e '.[test]'` build. The build uses disposable scratch under `/logs/verifier` so Python can load extensions while Docker’s `/tmp` stays `noexec`. For other instances, stage all dependencies required by that instance’s install command and build metadata. [Astropy build requirements](https://github.com/astropy/astropy/blob/d16bfe05a744909de4b27f5875fe0d4ed41ce607/pyproject.toml)

Install `uv` 0.9.30 and Python 3.11.14 on PATH outside root’s home. For the Linux AMD64 sample, use `uv python install 3.11.14 --install-dir /opt/benchmark/python`, then link `/usr/local/bin/python3.11` to `/opt/benchmark/python/cpython-3.11.14-linux-x86_64-gnu/bin/python3.11`. Seed `UV_CACHE_DIR=/opt/benchmark/uv-cache` for the parser and observation check using the adapter’s inline metadata, which includes `swebench==4.0.3`, `datasets==2.16.1` and `fastcore<1.11`.

```sh
export UV_CACHE_DIR=/opt/benchmark/uv-cache
sed -n '/^cat > parser.py <<EOF$/,+4p' /tests/test.sh | tail -4 >/tmp/parser-seed.py
cp /tmp/parser-seed.py /tmp/observed-seed.py
printf '%s\n' 'from swebench.harness.grading import get_logs_eval' >>/tmp/parser-seed.py
uv run /tmp/parser-seed.py
uv run /tmp/observed-seed.py
```

Run `uv run /tmp/parser-seed.py` again with Docker network mode `none`, UID/GID 1000, the same cache, and `UV_OFFLINE=1` to check the imports. Leave `/testbed` clean at the base with an empty `/logs/verifier` before pinning the final image.

The runner uses Docker network mode `none` and `UV_OFFLINE=1`. Before it launches either arm, the pristine base must produce a valid unresolved report. For each candidate it captures the adapter’s test output and checks the exit status before Harbor’s wrapper discards it. A separate fresh scoring container receives the captured stream and runs the adapter’s scoring section. It requires the parser to observe every expected test and the report to account for each one. An interruption or incomplete report excludes the pair as an infrastructure failure. Harbor grades what the test process prints, so use this trial with ordinary benchmark patches.

For the sample export, the following runs with the adapter's dependencies, including `swebench==4.1.0`, in the trusted setup environment and `PYTHONPATH` pointing to `adapters/swebench/src` in the v0.27.0 checkout.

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

For each pair, the runner creates the fresh project, bare local origin and disposable ledger, then prints an exact `docker exec` command for a second terminal. Run that command to enter `/work/project` as the solver user with `HOME=/home/bench`. Releases that use Claude workflow plugins, including the default read guard, need workspace trust in this fresh home before groom preflight can see the plugins.

In that container shell, substitute the `gateway` and `model` from the benchmark config for the sample values below. Start Claude Code interactively, review and accept the workspace trust dialog for `/work/project`, then exit the session without submitting a prompt. Use the disposable home and the literal local placeholder shown here. If Claude Code requires a real credential or the expected plugin remains missing, disabled or in error, record a blocked proof.

```sh
export ANTHROPIC_BASE_URL='http://benchmark-gateway:8000'
export ANTHROPIC_MODEL='local-model'
export ANTHROPIC_API_KEY='benchmark-placeholder'
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
claude --model "$ANTHROPIC_MODEL"
claude plugin list --json
```

For the default read guard, confirm that `hb-read-guard@skills-dir` is enabled without errors. The runner stages the release's plugin files on the disposable origin. From the same shell, act as the named human role holder and use your own explanations for the two delegation channels.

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

Score cards are written to `<scorecards>/<release-id>/<release-content>/heavy-<run-id>.json`. They include inputs, settings, gate and delegation references, report hashes, wall time, known token totals, and zero model charge. The runner passes each candidate patch to the offline verifier as the original Git diff bytes. A verifier outcome requires a report for the selected instance with consistent reward, exit status, and test results. Agent, gate and time failures count as unsuccessful. Missing arms and infrastructure failures, including Docker refusing to start the solver, exclude the pair with a reason and a possible bias flag.

If authorization ends, the batch is interrupted, or cleanup fails, the command exits with an error and prints the partial score-card path when the write succeeds. The card keeps completed results and the known wall time, tokens and zero charge from a solver whose container removal failed. A teardown error also reports any authorization stop. The mean harness-minus-plain binary difference uses a seeded 95% interval from 10,000 resampled pairs when two or more complete pairs exist. An excluded pair or an interval that includes zero also makes the result inconclusive.

Give the coordinator the commands, config and release identities, score card, ledger and gate references from the card, and cleanup evidence. Use `docker ps -a --filter name=hb-heavy-` and `docker network ls --filter name=hb-heavy-` before and after the successful pair and after a refused run, for example with a deliberately mismatched model or by closing the authorization prompt before authorizing. A verifier timeout triggers forced removal. If Docker cannot confirm cleanup, the error identifies the exact resource names to check. Record a blocked proof when any prerequisite is missing.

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
