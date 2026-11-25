# DH-264 Codex provider isolation evidence

## Pinned source inspection

Archon 0.14.0 at commit `8def159a6b2c23e832a5283b4131cfffd9af9344` declares both `sandbox` and `containerExec` unavailable for its Codex provider. Archon loads its home and repository dotenv files during startup. Provider capability flags and a filtered parent shell therefore cannot provide the Hornbook boundary. [Codex capabilities](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/providers/src/codex/capabilities.ts), [Archon environment loader](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/paths/src/env-loader.ts)

## Local runtime evidence

The offline proof uses the installed Archon 0.14.0 binary and matching installed Codex provider, with an offline model response and synthetic credentials. It exercises the Linux x64 filesystem and PID namespace boundary before starting Archon. The protected process read the selected head and a conflict resolution, saw only the dedicated profile, and could not write to the outside marker through the worktree link. The ordinary reviewer read a synthetic key from the launching session keyring. The protected reviewer received a permission error. Doctor, preflight and launch all refused when the host blocked joining an anonymous session keyring. The host inspected the proposal digest and recorded a recheck receipt for the selected head. A held review reached cancelled and its model process and detached descendant ended.

```sh
HB_STEP_BOUNDARY_TEST_PIN_DIR=/absolute/path/to/offline-pin-fixture npm test -- test/step-boundary.test.mjs
```

The fixture contains `archon-linux-x64`, `archon-provider-codex` and the matching provider `receipt.json`. The test checks their pin evidence before staging them in disposable state. Provider traffic and a live sign-in are outside this offline proof. Wider per-step permissions remain parked under DH-42.

Publication of an upstream issue requires the owner's authorization. The task record carries no verified existing issue link.
