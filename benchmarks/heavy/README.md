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

The runner uses Docker network mode `none` and `UV_OFFLINE=1`. Before it launches either arm, the pristine base must produce a valid unresolved report. For each candidate it captures the adapter’s test output and checks the exit status before Harbor’s wrapper discards it. A separate fresh scoring container receives the captured stream and runs the adapter’s scoring section. It requires the parser to observe every expected test and the report to account for each one. An interruption or incomplete report excludes the pair as an infrastructure failure. Harbor grades what the test process prints, so use this trial with ordinary benchmark patches. For grading that ignores printed results, see [Grading methods](#grading-methods).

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

## Grading methods

The runner grades with the Harbor verifier above unless the config sets `"grading": "oracle"`. It refuses any other value. Harbor grading is the compatibility path for every staged instance, but it trusts the output of the test process, so a patch that prints a passing test log can forge a pass.

The [oracle](oracle.mjs) grades only `astropy__astropy-12907` from revision `78f471bf655a3137b2e8a75af1501690ec009ec3` at base `d16bfe05a744909de4b27f5875fe0d4ed41ce607`. Admission refuses an oracle request for any other selection, revision or base before either arm starts. It reuses the staged snapshot, source and verifier image from the setup above and needs no other inputs. The verifier image must provide `/opt/miniconda3/envs/testbed/bin/python` with Astropy importable from `/testbed`.

For each probe the trusted runner starts a fresh verifier container with network mode `none`. On standard input it sends only the probe request, which holds the case name, a fresh attempt ID and the model to build, followed by the candidate diff. Inside, a fixed probe harness checks that `/testbed` is a clean detached checkout at the pinned base, applies the diff, builds the model from `astropy.modeling.models`, calls `separability_matrix` and writes one JSON reply to the container's original standard output. Before it applies the diff it sends all later standard output, its own and the candidate's, to standard error. Standard error carries diagnostics only and is discarded. The runner accepts one reply of at most 4 KiB with exactly `case`, `attempt` and either a boolean `matrix` or `raised: true`, bound to its outstanding case and attempt. It compares the matrix with its own expected matrix and computes the verdict and report. Candidate output, test logs and files written by the candidate are never evidence.

The case set has two probes from the [public issue](https://github.com/astropy/astropy/issues/12906): the flat control `Pix2Sky_TAN() & Linear1D(10) & Linear1D(5)` and the right-nested probe `Pix2Sky_TAN() & (Linear1D(10) & Linear1D(5))`. Both expect the same block-diagonal 4×4 matrix. Before either arm starts, the pristine base must pass the flat control and fail the right-nested probe, or the pair is excluded. An arm passes when both probes match. A complete reply with wrong values, or a reply that the API raised, scores as unsuccessful. A missing reply (`oracle-reply-missing`), an invalid reply or one with wrong dimensions (`oracle-reply-invalid`), and a reply bound to another case or attempt (`oracle-reply-binding`) exclude the pair as an infrastructure failure.

The score card records `plan.grading` with `method`, `oracle` and `caseSetSha256`; Harbor cards record `method: "harbor"`. Each scored attempt records its `reportSha256`. With the oracle, `plan.evidence.<instance>.reports.<arm>` and `plan.evidence.<instance>.baselineReport` hold each trusted report with its `reportSha256`, the SHA-256 of the report's JSON text. A report names the method, oracle, case-set digest, instance, arm (`base`, `harness` or `plain`) and `patchSha256` of the graded diff bytes, then each case's attempt ID, observed matrix and result, and overall success. Both arms and the base use the same oracle and case set.

Limits: the oracle checks one public API on one instance with two probes. A pass covers that probed behavior, not the issue's full test set or the general correctness of the patch, and it is not equivalent to official SWE-bench grading. The candidate's code runs in the probe process and supplies the values the oracle compares, so a patch can still special-case these probes; the oracle attributes each reply to its probe and keeps the expected values and the verdict out of the candidate's reach. The harness imports the patched checkout without rebuilding compiled extensions, which suits this instance's pure-Python fix. A compromise of the Docker host or runtime is outside its scope.

### Offline oracle proof

Run this proof once with the staged config before relying on oracle grades. The operator runs it outside workflow nodes with the local Docker Engine. It uses no solver, model or network.

1. In trusted staging, check `solution/solve.sh` against its snapshot entry, then write the bytes its quoted heredoc produces to a reference file kept outside any sandbox. Record that file's SHA-256 as part of trusted preparation.

   ```sh
   node --input-type=module -e "
     import { readFileSync, writeFileSync } from 'node:fs';
     import { embeddedPatch } from './benchmarks/heavy/oracle.mjs';
     writeFileSync(process.argv[2], embeddedPatch(readFileSync(process.argv[1])));
   " "$export/astropy__astropy-12907/solution/solve.sh" "$stage/reference.diff"
   sha256sum "$stage/reference.diff"
   ```

2. Run the production grader directly on the pinned clean verifier image with the empty and reference diffs:

   ```sh
   node benchmarks/heavy/oracle.mjs /path/to/config.json "$stage/reference.diff" <recorded reference SHA-256>
   ```

   The command validates the snapshot and every staged file, checks the staged `solution/solve.sh` against the snapshot, and requires the reference file to match both the recorded digest and the solution's heredoc bytes. It then grades the empty diff as arm `base` and the reference diff as arm `reference`, each probe in a fresh offline sandbox. It prints a JSON proof and exits 0 only for a green result.

The proof has `passed`, `grading`, `instance`, `revision`, `base`, `verifierImage`, `snapshotSha256`, `referenceSha256` and `runs.base` and `runs.reference`, each with `success`, `reportSha256`, `report` and `trace`. Each trace entry has `sandbox.received`, which is the request (`case`, `attempt`, `model`) and the `diffSha256` the sandbox received, and `trusted`, which holds the case, the expected matrix, the observed matrix and the verdict. A green proof shows the flat control passing on both runs, and the right-nested probe failing on `base` and passing on `reference`, with the expected matrices only on the trusted side. Record the command, the image and snapshot identities, the reference digest and the proof JSON in the task. If a staging prerequisite is missing, record a blocked proof that names it.

To grade a pair with the oracle, add `"grading": "oracle"` to the run config above.

## Offline Claude subscription qualification

DH-1080 qualifies the launch configuration for one future pair on the pinned `astropy__astropy-12907` input above. Use Claude Code with `claude-haiku-5-5` at `medium` effort in both arms. The preview inspects local files, Git refs and the registered-project environment without starting either arm. The credential-free witness is an operator procedure outside workflow nodes. Local runner admission continues to require the local gateway. Account access, inference and subscription usage require separate execution authority.

### Stage and reproduce the release

Record the reference pin during trusted staging, before the two independent rebuilds. Use the clean Hornbook 0.12.241 builder at `16ca58f3bbb303560cd912701c5a661caad3fcee`, which contains DH-38 at `7a48d28b8200`. Invoke that checkout's `bin/hb.mjs` using staged Node. Record its full builder identity, the manifest and model mapping bytes, the input and resolved lock digests, and the release tuple `{id, content, lockFingerprint, builder}` from the reference build. Keep the pin outside both proof projects.

Use this exact `hornbook.json` and `workflow-models.yaml`. The inherited local components come from the pinned builder tree. The read-guard component and its workflow plugin loading are disabled, so its `bulk-reader` agent cannot resolve the `haiku` alias from this profile.

```json
{
  "extends": "hb:default",
  "name": "astropy-subscription",
  "version": "0.1.0",
  "agents": ["claude"],
  "archon": {
    "provider": "claude",
    "model": "claude-haiku-5-5",
    "effort": "medium",
    "workflowPlugins": []
  },
  "checks": "none",
  "components": { "read-guard": { "enabled": false } }
}
```

```yaml
default: claude/claude-haiku-5-5 medium
```

Seed each build with `hornbook.lock.json` from the pinned builder checkout. Its external sources are Archon 0.14.0 at `8def159a6b2c23e832a5283b4131cfffd9af9344`, RTK 1.2.0 at `e288a18c04452fd26192f59132e5324a8bb6924d`, Ponytail 5.3.3 at `7801d061243d7b753bad0e0b3c057cd250b11755` and EGM 0.1.1 at `dea7761de06ce5b51c177ebb9bba0469f24af5a4`. Use the lock's asset and tree digests. Stage the complete pinned Git snapshot caches, installed tool assets, the actual Claude Code executable and a Claude boundary recorder. Record their versions and hashes, including the registered Archon Claude provider receipt and payload. Stage registration in a trusted credential-free Archon home template with an empty `config.yaml` containing `{}`. Copy the template into a fresh `ARCHON_HOME` per proof project. Use fresh tools, Git and Claude homes. Run the rebuilds and witness with external networking disabled. Registration and downloading belong to trusted staging.

In each of two distinct roots, create a fresh checkout with the same basename and the exact staged Astropy base. Give each its own bare local origin with a `main` branch. Use the same inputs and commands independently in each root. The variables below name the staged builder, staged local Astropy repository, fresh bare origin and trusted input directory.

```sh
base=d16bfe05a744909de4b27f5875fe0d4ed41ce607
git init --initial-branch=main --template=
git config --local user.name 'Hornbook benchmark'
git config --local user.email 'benchmark@example.invalid'
git fetch --no-tags "$astropy" "$base"
git switch -c main FETCH_HEAD
test "$(git rev-parse HEAD)" = "$base"
git init --bare --initial-branch=main --template= "$local_origin"
git remote add origin "$local_origin"
git push -u origin main
cp "$stage/hornbook.json" "$stage/workflow-models.yaml" .
cp "$builder/hornbook.lock.json" .
hb() { node "$builder/bin/hb.mjs" "$@"; }
hb build --json
hb install .hornbook/build/astropy-subscription-0.1.0 --json
sha256sum hornbook.lock.json
node -e '
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const read = path => JSON.parse(fs.readFileSync(path));
  const { release: id, content, lockFingerprint, builder } = read(".hornbook/active.json");
  assert.deepEqual({ id, content, lockFingerprint, builder }, read(process.argv[1]));
' "$stage/subscription-release.json"
```

Compare the resolved lock digest to the staging record and confirm that both preview runs accept the active release pin. Use `hb install` with staged registration. `hb apply` and `hb tools` can invoke provider registration. If any required cache, tool, fixture or comparison is unavailable, record a blocked proof with the failed prerequisite. [Pinned Archon provider installer](https://github.com/coleam00/Archon/blob/v0.14.0/packages/cli/src/commands/plugin-install.ts)

### Preview and capture the launch

In the offline enclosure, stage a clean plain checkout at the same Astropy base, separate from the activated harness checkout. Use a fresh system home with no managed Claude settings, keyring, account files, host mounts, ambient config or external access. In each dedicated Claude config directory, start with just this `settings.json`. It limits Claude's selectable models and disables Agent delegation in both arms. The preview checks for unexpected workspace Claude resources, settings, Archon route configuration and launch environment. Keep the staged provider registration read-only and keep the enclosure offline throughout.

```json
{"availableModels":["claude-haiku-5-5"],"permissions":{"deny":["Agent"]}}
```

Run the preview and witness from the same clean environment. Start with `env -i`, then set `HOME`, `PATH` with only staged executables and system tools, an absolute `HB_HOME` for the staged tool store, `ARCHON_HOME`, `DO_NOT_TRACK=1`, `DISABLE_AUTOUPDATER=1`, `CLAUDE_CONFIG_DIR` for plain Claude Code, and `HB_CLAUDE_CONFIG_DIR` for Hornbook. Hornbook sets `DISABLE_AUTOUPDATER=1` on its launch. Leave `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and `CLAUDE_CODE_EFFORT_LEVEL` unset. Archon 0.14.0 strips both at startup. Network isolation comes from the offline enclosure. Set `CLAUDE_BIN_PATH` to the same staged boundary recorder executable used for the plain invocation. Make it available as `claude` on the staged PATH for preflight. The pinned Archon Claude provider uses `CLAUDE_BIN_PATH` to select the executable. Keep the normal settings sources, including the main checkout's local settings when using a linked worktree. The preview refuses workspace settings outside the verified profile and symlinks in the installed workflow pack. Compare the config path and settings hash at the Claude boundary in each capture. [Archon 0.14.0 startup environment](https://github.com/coleam00/Archon/blob/v0.14.0/packages/paths/src/strip-cwd-env.ts) · [Archon 0.14.0 configuration](https://raw.githubusercontent.com/coleam00/Archon/v0.14.0/packages/docs-web/src/content/docs/reference/configuration.md) · [Claude Code model and effort precedence](https://code.claude.com/docs/en/model-config) · [Claude Code settings](https://code.claude.com/docs/en/settings) · [Claude Code auto-updates](https://code.claude.com/docs/en/setup#disable-auto-updates)

1. Commit the activated harness files and input manifest and mapping on the disposable `main`, including the generated files named by `.hornbook/ledger.json` even if ignored. Push this activation to the bare local origin and run `hb host import --path "$builder" --json` from the activated checkout. Initialize the disposable ledger with `hb task init --prefix BENCH --as "$coordinator"`. Create the benchmark card with the exact staged issue and planned paths using `benchmarkCard` in [task.mjs](task.mjs), put its result in the task's local backlog checkout and save it with `hb task save BENCH-1 --as "$coordinator"`. Use the normal actor and delegation sequence above. Set the card's `effort: medium` for the witness to exercise the launch's task-specific workflow source.
2. Run `hb task show BENCH-1 --json > "$task_card"` just before previewing. Keep the snapshot private. Start with the staged-input config above, remove the local gateway, gateway service, solver image and authorization delay fields, and use `releaseId: "astropy-subscription-0.1.0"`, `mode: "subscription-preview"`, `model: "claude-haiku-5-5"`, `count: 1` and `perArm.nanoUsd: 0`. Set `subscription.release` to the independent reference tuple, `subscription.taskCard` to the exported card path, and `subscription.plainProject` to the absolute plain checkout path. Use `subscription.clientSha256` for the independently staged recorder executable's SHA-256, `subscription.archonSha256` for the Archon executable digest from the pinned lock for this platform, and `subscription.providerReceiptSha256` for the staged Claude provider receipt's SHA-256. The preview checks the executable in the tool store against the release's Archon asset pin and checks the dedicated Archon home's registration and provider executable against the staged receipt. Keep the digest-pinned export and verifier settings for grading. From the qualification code, run `node benchmarks/heavy/plan.mjs "$harness_project" "$config" > "$preview"`.
3. Capture the plain invocation from the plain checkout using the exact preview arguments and the staged issue on standard input. The recorder can forward the offline `--version` probe to the staged Claude Code executable. Use only fixture responses for the remaining launches.

   ```sh
   "$CLAUDE_BIN_PATH" --print --output-format stream-json --verbose \
     --model claude-haiku-5-5 --effort medium < "$instruction"
   ```

4. In the harness checkout, run the ordinary groom and record its check result. Use a credential-free fixture that speaks the pinned Claude CLI streaming protocol at the selected executable. The native account preflight opens an SDK stream without a model argument or user prompt. For its `initialize` control request, echo the request ID in a successful response. Use this synthetic account payload with no credential source, then close on EOF or cancellation. Keep this exchange in the recorder inside the offline enclosure and label it as preflight in the witness record. [Pinned Claude account probe](https://github.com/coleam00/Archon/blob/v0.14.0/packages/providers/src/claude/native-auth.ts#L93-L147)

   ```json
   {"type":"control_response","response":{"subtype":"success","request_id":"<initialize request ID>","response":{"commands":[],"agents":[],"models":[],"account":{"apiProvider":"firstParty","subscriptionType":"pro"}}}}
   ```

   For solver invocations, give the fixture deterministic responses for the groom draft, both grills and synthesis. Have the draft preserve the disposable task contract and write the expected proposal, and have the review and synthesis steps produce valid, matching results with no findings. Provide the response and any declared artifact writes required by the rendered node and output schema. Keep ordinary gates and the real Archon provider in the path. Capture one harness groom prompt at the Claude boundary and wait for the real groom to pass before READY. Run `hb task ready BENCH-1 --channel "$ready_decision" --as "$po"`, then `hb task claim BENCH-1 --as "$implementer"`.
5. Re-export the claimed card and preview again before building. Check that `launch.harness.checkout` now names `refs/heads/hb/task/BENCH-1` and the claim baseline. Compare the new card digest to the raw card passed to the build, and the effective task workflow digest to the source selected by Hornbook's task-effort rewrite. Run `hb run hornbook-task --task BENCH-1 --as "$implementer"`. Capture the implement loop at the Claude boundary after the provenance gate and compare the worktree's starting commit to the preview. Stop the fixture run through `hb run --cancel "$build_run"` after that capture, wait for it to finish and retain the resulting status. A deliberately stopped fixture build supplies launch evidence.

Use `hb run hornbook-groom --task BENCH-1 --as "$coordinator"` and `hb run --wait "$groom_run" --as "$coordinator" --json` for step 4. If a fixture has written Claude state before a new preview, use fresh copies of the same dedicated settings and take new config identities for that capture. Record a blocked proof if a fixture cannot satisfy the real gates, the required provider is unavailable, or the effective launch differs from the preview.

Keep the harness checkout clean at the committed activation. Run the groom preview and launch from the checked-out `main` branch. The planner resolves the groom's `main` ref or the implement run's claimed task ref in the bare local origin, requires the selected commit to match the inspected checkout, and checks that the dedicated Archon SQLite store has no registered-project environment entries. Use staged Node with `node:sqlite` support. Keep other writers out of the checkout, origin and Archon home between preview and launch. Record only whether unapproved route, authentication and effort override variables were present at the Claude boundary. A route or authentication override, or an effort override other than `medium`, blocks the proof. [Pinned Archon environment precedence](https://raw.githubusercontent.com/coleam00/Archon/v0.14.0/packages/docs-web/src/content/docs/reference/security.md#secrets-handling)

Keep `subscription-route-proof.md` private. Include exact commands with private paths represented by stable labels, exit results, tool and provider pins, both independently rebuilt release tuples, the preview digest and instance pin, run IDs and provenance. Include separate rows for plain, groom prompt and implement loop with the requested model and effort from the actual Claude boundary, effective effort after environment precedence, the three traffic settings, config source, SHA-256 of the resolved config path and exact settings bytes, and the matching arm's preview binding. For harness rows identify the workflow node and source digest, and for the loop include the claimed card digest. Refuse the proof if the recorder sees any solver launch outside the preview bindings. Record only allowlisted observations and check results, never prompts, full environment, headers, credentials or account details. Refresh the witness if the release, client or configuration changes.

### Grade one separately authorized pair

The execution owner authorizes the trial, recipient, operator, account and limits. Use the designated subscription via dedicated Claude config directories and expose only the required subscription credential. Complete trusted login or refresh outside solver attempts. Restrict inference egress to `api.anthropic.com` and stop if billing, recipient, isolation, model, effort or limits drift. Verify subscription billing privately before proceeding. Run arms sequentially with identical evaluated inputs and limits. Record per-arm wall time and reported input and output tokens, with cache counts when available. Take timestamped subscription usage readings immediately before and after each arm in the same reset window with no unrelated account use. Mark usage unavailable if resets, delayed readings or other use prevent attribution. [Anthropic authentication](https://code.claude.com/docs/en/authentication) · [Claude Code network configuration](https://code.claude.com/docs/en/network-config) · [Plan usage reporting](https://code.claude.com/docs/en/costs#plan-usage-breakdown)

Export the plain patch from the pinned Astropy base to its final commit, including any intended new files. Export the harness patch from the recorded claim baseline to the counted passing build receipt's delivered head. Check that the receipt binds the task, run, claimant, release and baseline, that the fetched task branch equals the receipt head, and that the baseline is its ancestor. Use the same byte-preserving Git command for each arm with its own base and head.

```sh
git -C "$checkout" diff --binary --no-ext-diff --no-textconv "$base" "$head" -- > "$patch"
```

From the qualification code checkout, run the grading handoff with the staged config, saved preview and separate patch files. The shared validator authenticates the staged snapshot and its files during preview and grading. Grading requires the same snapshot SHA-256, verifier image ID and verifier timeout recorded in the preview. The verifier uses fresh offline containers. A valid unresolved empty patch is required before awarding either arm a result.

```sh
node --input-type=module - "$config" "$preview" "$plain_patch" "$harness_patch" <<'NODE'
import { readFileSync } from 'node:fs';
import { sha256 } from './src/util.mjs';
import { validateStagedInputs, verify } from './benchmarks/heavy/run.mjs';

const [configPath, previewPath, plain, harness] = process.argv.slice(2);
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const plan = readJson(previewPath);
const instances = validateStagedInputs(readJson(configPath), plan);
if (plan.mode !== 'subscription-preview' || instances.length !== 1 ||
    instances[0].id !== 'astropy__astropy-12907' ||
    instances[0].base !== 'd16bfe05a744909de4b27f5875fe0d4ed41ce607') {
  throw new Error('Expected the pinned subscription benchmark instance');
}
const [instance] = instances;
const baseline = verify(instance, plan, '');
console.log(JSON.stringify({ instance: instance.id, baseline }));
if (baseline.status !== 'scored' || baseline.success !== false) {
  throw new Error('Expected a valid unresolved result on the pristine base');
}
for (const [arm, file] of Object.entries({ plain, harness })) {
  const patch = readFileSync(file);
  const result = verify(instance, plan, patch);
  console.log(JSON.stringify({ instance: instance.id, arm, patchSha256: sha256(patch), result }));
  if (result.status !== 'scored') process.exitCode = 1;
}
NODE
```

Associate those records with the dataset snapshot digest, verifier image ID, empty-patch report hash, release pin, solver heads and per-arm measurements. Keep infrastructure failures distinct from an unresolved patch. One pair records the two outcomes and cannot establish a general improvement.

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
