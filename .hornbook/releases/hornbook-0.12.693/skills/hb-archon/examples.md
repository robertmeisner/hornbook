# hb-archon examples

These excerpts illustrate the shipped workflow layout and commands. Their line numbers are those of the harness source when this file was written; search for the text if they have moved. In a built release, `{{…}}` tokens are already replaced.

## Provenance gate: the first node of every workflow

`verify` checks the ledger, release, drift and core digest; `provenance` writes `provenance.json`.

`components/workflows/hornbook-task/hornbook-task.yaml` lines 7-11:

```yaml
  - id: provenance # hb:gate
    bash: |
      set -euo pipefail
      node .archon/workflows/hornbook/.shared/gate.mjs verify {{releaseId}} {{coreDigest}}
      node .archon/workflows/hornbook/.shared/gate.mjs provenance "$ARTIFACTS_DIR" "$WORKFLOW_ID" hornbook-task "$ARGUMENTS"
```

## The only native loop

Archon requires `max_iterations`; the stop check is `until_bash`.

The commit checks pass `$ARTIFACTS_DIR`, so they count the commits since the run started, from the start commit in the run's `provenance.json`, which must be Archon's checkout baseline for the run. The run never pushes the task branch: for a claimed task, `hb run` tries to publish it when the run ends completed, failed or cancelled, and a refused publish is retried with `hb run --check <run-id>` once its cause is fixed. A run started without `--task` is never published; explicit `--branch` and `--no-worktree` runs are refused.

`components/workflows/hornbook-task/hornbook-task.yaml` the implement node:

```yaml
  - id: implement
    depends_on: [provenance]
    loop:
      fresh_context: false
      max_iterations: {{implementMaxTries}}
      until_bash: ( node .archon/workflows/hornbook/.shared/gate.mjs implement-complete "$ARTIFACTS_DIR" ) 2>"$ARTIFACTS_DIR/implement-gate.txt" || { cat "$ARTIFACTS_DIR/implement-gate.txt" >&2; false; }
      prompt: |
```

## A node reading a structured output

The output is assigned to a variable before it is quoted.

`components/workflows/hornbook-task/hornbook-task.yaml`:

```yaml
        - id: save-review
          depends_on: [review]
          bash: |
            set -euo pipefail
            out=$review.output
            printf '%s' "$out" | node .archon/workflows/hornbook/.shared/gate.mjs save-review "$ARTIFACTS_DIR" {{round}} >&2
            node .archon/workflows/hornbook/.shared/gate.mjs fix-route "$ARTIFACTS_DIR" {{round}}
```

## hb_rounds with hb_resume

Round 1 of `draft` starts fresh; round N resumes `draft-r(N-1)`. `hb_later_after` adds outer nodes that rounds 2 and later wait for: `draft-r1` drafts beside `baseline-check`, while a failed baseline skips the later drafts.

Current excerpt from `components/workflows/hornbook-groom/hornbook-groom.yaml`:

```yaml
  # Draft, grill and synthesize until no material finding remains; hb build unrolls the rounds and the limit fails the run.
  - id: refine-cycle
    depends_on: [context-pack]
    hb_rounds:
      max: 3
      until_bash: node .archon/workflows/hornbook/.shared/gate.mjs settled "$ARTIFACTS_DIR"
      stop_bash: node .archon/workflows/hornbook/.shared/gate.mjs credits-stop
      nodes:
        - id: draft
          hb_resume: previous
          hb_later_after: [baseline-check]
          systemPrompt: {{policy}}
          #hb-claude plugins: {{workflowPlugins}}
          #hb-claude skills: [hb-guide]
          prompt: |
```

## {{round}} and output quoting inside a round

`{{round}}` becomes the round number; `fix` uses the exempt `when:` form.

`components/workflows/hornbook-task/hornbook-task.yaml` lines 128-137:

```yaml
        - id: save-review
          depends_on: [review]
          bash: |
            set -euo pipefail
            out=$review.output
            printf '%s' "$out" | node .archon/workflows/hornbook/.shared/gate.mjs save-review "$ARTIFACTS_DIR" {{round}}

        - id: fix
          depends_on: [save-review]
          when: "$review.output.verdict == 'changes'"
```

## Final gate after a round cycle

It depends only on the cycle node and uses `trigger_rule: all_done`.

`components/workflows/hornbook-task/hornbook-task.yaml` lines 150-160:

```yaml
  - id: final-gate # hb:gate
    depends_on: [review-cycle]
    trigger_rule: all_done
    bash: |
      set -euo pipefail
      node .archon/workflows/hornbook/.shared/gate.mjs verify {{releaseId}} {{coreDigest}}
      node .archon/workflows/hornbook/.shared/gate.mjs commits "$ARTIFACTS_DIR"
      node .archon/workflows/hornbook/.shared/gate.mjs checks "$ARTIFACTS_DIR" final-gate --reuse
      node .archon/workflows/hornbook/.shared/gate.mjs untouched "$ARTIFACTS_DIR"
      node .archon/workflows/hornbook/.shared/gate.mjs approved "$ARTIFACTS_DIR"
      test -z "$(git status --porcelain)"
```

## Why there is no approval node

`components/workflows/hornbook-groom/hornbook-groom.yaml` lines 138-139:

```yaml
  # No approval node: Archon cannot record who approved, and the coordinator adjudicates first.
  # hb run --check records every round; then the coordinator adjudicates and the PO decides with hb task ready.
```

## What expandRounds emits for each round

`src/build.mjs` lines 147-165:

```js
    const ref = (s, r) => ids.reduce((acc, id) => acc.replace(new RegExp(`\\$${id}\\.output`, 'g'), `$${id}-r${r}.output`), s);
    for (let r = 1; r <= max; r++) {
      out.push(`  # ${cycle}: round ${r} of ${max}`);
      for (const n of inner) {
        if (n.root && r > 1 && n.lines.some((l) => /^    when:/.test(l))) throw new Error(`${name}: ${cycle}.${n.id}: the first node of a round cannot use when`);
        const deps = (n.root ? (r === 1 ? outer : [`${cycle}-check-r${r - 1}`, ...outer]) : n.deps.map((d) => (ids.includes(d) ? `${d}-r${r}` : d))).join(', ');
        // hb_resume: previous continues the same node's previous round; round 1 starts fresh.
        const lines = n.resume === undefined ? n.lines : n.lines.with(n.resume, r === 1 ? '    context: fresh' : `    context: { resume: ${n.id}-r${r - 1} }`);
        const body2 = lines.slice(1).filter((l) => !/^    depends_on: \[/.test(l)).map((l) => ref(l, r).replace(/\{\{round\}\}/g, String(r)));
        out.push(`  - id: ${n.id}-r${r}`);
        if (deps) out.push(`    depends_on: [${deps}]`);
        if (n.root && r > 1) out.push(`    when: "$${cycle}-check-r${r - 1}.output == 'open'"`);
        out.push(...body2);
      }
      out.push(`  - id: ${cycle}-check-r${r}`, `    depends_on: [${[...leaves.map((l) => `${l}-r${r}`), ...(r > 1 ? [`${cycle}-check-r${r - 1}`] : [])].join(', ')}]`,
        '    trigger_rule: all_done', '    bash: |', `      if ${until}; then echo settled; else echo open; fi`, '');
    }
    out.push(`  - id: ${cycle}`, `    depends_on: [${cycle}-check-r${max}]`, '    trigger_rule: all_done', '    bash: |',
      `      if ${until}; then echo "${cycle} settled"; else echo "${cycle} reached its limit of ${max} rounds without settling"; exit 1; fi`, '');
```

## Gate rules

`src/build.mjs` lines 65-92:

```js
// A skipped ancestor would let a run complete without its gate executing.
export function checkGateRules(name, yaml) {
  // Archon injects single-quoted values, so a quoted reference compares against literal quotes.
  const quoted = yaml.split('\n').find((l) => /"\$[\w-]+\.output/.test(l) && !/^\s+when:/.test(l));
  if (quoted) throw new Error(`${name}: assign node output to a variable before quoting it: ${quoted.trim()}`);
  const nodes = new Map();
  let cur;
  for (const line of yaml.split('\n')) {
    const id = line.match(/^\s+- id: ([\w-]+)/);
    if (id) nodes.set(id[1], (cur = { deps: [], when: false, gate: false, allDone: false }));
    if (!cur) continue;
    const deps = line.match(/^\s+depends_on: \[(.*)\]/);
    if (deps) cur.deps = deps[1].split(',').map((s) => s.trim()).filter(Boolean);
    if (/^\s+when:/.test(line)) cur.when = true;
    if (/# hb:gate/.test(line)) cur.gate = true;
    if (/trigger_rule: all_done/.test(line)) cur.allDone = true;
  }
  const ancestors = (id, seen = new Set()) => {
    for (const d of nodes.get(id)?.deps ?? []) if (!seen.has(d)) { seen.add(d); ancestors(d, seen); }
    return seen;
  };
  const gates = [...nodes].filter(([, n]) => n.gate);
  if (!gates.length) throw new Error(`${name}: workflow has no # hb:gate node`);
  for (const [id, n] of gates) {
    if (n.when) throw new Error(`${name}: gate ${id} must not use when:`);
    const conditional = [...ancestors(id)].filter((a) => nodes.get(a)?.when);
    if (conditional.length && !n.allDone) throw new Error(`${name}: gate ${id} has conditional ancestors ${conditional} without trigger_rule: all_done`);
  }
```

## The push and drift checks in verify

Excerpt from `verify` in `components/workflows/.shared/gate.mjs`. The lookup uses the project’s active state folder.

```js
function verify(release, digest) {
  const ledgerFile = statePath('.', 'ledger.json');
  if (!fs.existsSync(ledgerFile)) die(`no ${ledgerFile}; activation is not committed and pushed`);
  const ledger = readJson(ledgerFile);
  if (ledger.release !== release) die(`worktree holds ${ledger.release}, workflow expects ${release}; activation not pushed`);
  const drift = Object.entries({ ...ledger.files, ...ledger.preexisting }).filter(([f, h]) => !fs.existsSync(f) || hashFile(f) !== h).map(([f]) => f);
  const rulesDir = stateRel('.', 'rules');
  const roots = ['.archon/workflows/hornbook', stateRel('.', 'bin'), ...(fs.existsSync(rulesDir) ? fs.readdirSync(rulesDir).map((d) => `${rulesDir}/${d}`) : []), ...(fs.existsSync('.claude/skills') ? fs.readdirSync('.claude/skills', { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('hb-')).map((e) => `.claude/skills/${e.name}`) : [])];
  roots.push(...new Set(Object.keys({ ...ledger.files, ...ledger.preexisting }).map((f) => f.match(/^(\.(?:agents|claude)\/skills\/[^/]+)\//)?.[1]).filter(Boolean)));
  for (const root of roots) for (const f of walk(root)) { const rel = `${root}/${f}`; if (!ledger.files[rel] && !ledger.preexisting?.[rel]) drift.push(rel); }
  if (drift.length) die(`harness surfaces drifted: ${drift.join(', ')}`);
  if (coreDigest() !== digest) die('core digest differs from the digest built into this workflow');
  console.log(`harness ${release} verified`);
}
```

## provenance.json and the workflow digest

Excerpts from `provenance` in `components/workflows/.shared/gate.mjs`.

```js
function provenance(outDir, runId, workflow, task) {
  const git = (...a) => spawnHidden('git', a, { encoding: 'utf8' }).stdout.trim();
  const identity = readJson(`${SHARED}/identity.json`);
  const active = readJson(statePath('.', 'active.json'));
  if (active.release !== identity.release || active.lockFingerprint !== identity.lockFingerprint) die('active release does not match workflow identity');
  // …
  const record = {
    ...(snapshot && { criteriaSnapshot: snapshot }),
    run: runId, workflow, task: originalTask, claimBaseline: workflow === 'hornbook-task' ? (task.match(/^Claim baseline: ([0-9a-f]{40})$/gm)?.length === 1 ? task.match(/^Claim baseline: ([0-9a-f]{40})$/m)[1] : null) : null, baseline: git('rev-parse', 'HEAD'), branch: git('branch', '--show-current'),
    release: identity.release, lockFingerprint: identity.lockFingerprint, builder: active.builder,
    workflowDigest: hashFile(path.join('.archon/workflows/hornbook', workflow, `${workflow}.yaml`)),
    provider: identity.provider, requestedModel: identity.model, effort: identity.effort,
    node: process.version, startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDir, 'provenance.json'), JSON.stringify(record, null, 2));
  console.log(JSON.stringify({ release: record.release, baseline: record.baseline }));
}
```

## Second workflows component and merged shared maps

`src/build.mjs` lines 324-331:

```js
    } else if (c.kind === 'workflows') {
      // A second workflows component may add workflows but not silently replace one.
      for (const f of content.files) {
        if (exists(path.join(tmp, 'archon/hornbook', f))) throw new Error(`${cid}: ${f} is already provided by another workflows component; choose another path for the new component`);
      }
      copyComponent(content, path.join(tmp, 'archon/hornbook'));
      workflows = { ...c, shared: { ...workflows?.shared, ...c.shared } };
    } else if (c.kind === 'backlog') {
```

## The default workflows component and its shared folder

The `workflows` entry in `profiles/default/hornbook.json`.

```json
    "workflows": {
      "kind": "workflows",
      "source": { "type": "local", "path": "../../components/workflows" },
      "shared": { "egm": "egm:agents" }
    }
```
