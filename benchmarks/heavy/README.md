# Heavy benchmark planning

The offline planner selects a seeded subset of a local Harbor SWE-bench Verified export, checks the rendered model bindings of an installed release, and prints the cost ceiling implied by the input caps. It makes no provider calls. The paired Harbor launcher and provider transport are still pending, so planning does not produce an evaluation result.

```sh
node benchmarks/heavy/plan.mjs /path/to/project /path/to/plan.json
```

```json
{
  "dataset": {
    "path": "/path/to/datasets/swebench-verified",
    "revision": "78f471bf655a3137b2e8a75af1501690ec009ec3"
  },
  "releaseId": "benchmark-0.1.0",
  "provider": "claude",
  "model": "local-model",
  "gateway": "http://benchmark-gateway:8000",
  "count": 2,
  "seed": "pilot-1",
  "mode": "local",
  "perArm": { "nanoUsd": 0, "tokens": 2000000, "seconds": 3600, "cpus": 2, "memoryMb": 4096 }
}
```

Use the revision of the data used to generate the export. The planner records that operator-supplied revision and selects by SHA-256 rank of seed and task ID, independent of directory order. The estimate is the number of selected pairs times two arms times the supplied per-arm cap. `comparison` and `production` accept positive caps. Paid execution requires the recorded owner authorization.

A saved score card is named `<scorecards>/<release-id>/<release-content>/heavy-<run-id>.json`. It retains per-arm status, time, tokens and cost when known. Agent errors, gate failures and timeouts count as unsuccessful attempts. Missing and infrastructure-failed attempts exclude that pair and flag potential bias. The report gives the mean harness-minus-plain binary difference and a seeded 95% percentile interval from 10,000 resampled pairs. Fewer than two complete pairs, any excluded pair, or an interval containing zero makes the comparison inconclusive. Local-model runs exercise the plumbing and are always inconclusive as evidence of gain.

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

## Model and isolation checks

Claude Code supports routing through `ANTHROPIC_BASE_URL`. A local endpoint still needs the Claude Code-compatible protocol, tool use, and verifiable usage. The planner checks the route Hornbook would pass to Archon in a clean environment and refuses releases that change it. Hornbook's DeepSeek-only configuration hardcodes the upstream endpoint, so it cannot use this gateway route as currently shipped. [Claude Code LLM gateway](https://code.claude.com/docs/en/llm-gateway)

Codex supports a custom user-level provider using the Responses protocol. The mapping audit reads actual rendered workflows, but the planner refuses a Codex run until the Archon-to-Codex local route can be verified. An OpenAI-compatible Chat Completions URL alone does not establish Responses compatibility. [Codex configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference)

The offline Docker probe uses a local image, a read-only root, private namespaces, no host mounts, no network, a clean child environment and automatic container removal. Isolation with Harbor scoring and a provider transport still needs verification on the chosen image and installed release. No end-to-end local-model or paid comparison has been recorded here.
