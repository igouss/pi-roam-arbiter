# Agent Handoff Prompt — Implement `igouss/pi-roam-arbiter`

Use this prompt to task an agent with implementing `igouss/pi-roam-arbiter` (`igouss.arbiter`) one verified vertical slice at a time.

---

You are implementing **`igouss/pi-roam-arbiter`** (`plugin.json` name `igouss.arbiter`) — a thin, zero-iframe **Pi Roam v1 TypeScript plugin** that embeds `igouss/arbiter`'s pure `#![no_std]` WASM kernel (`arbiter_wasm.wasm`) in-process on the server facet.

## Required Reading First (Never Guess Pi Roam or Arbiter APIs)

Read these files before writing code:

- In `igouss/pi-roam-arbiter`: `AGENTS.md`, `ARCHITECTURE.md`, `spec/README.md`
- Sibling Pi Roam v1 plugin reference (match exact SDK imports, scripts, Biome/TS config, test harness, and `foundations/arch.toml` structure):
  - `~/igouss/pi-roam-gondolin/package.json`, `plugin.json`, `plugin.ts`, `contract.ts`, `store.ts`, `server.ts`, `worker.ts`, `agent-tools.ts`, `web.tsx`, `foundations/arch.toml`, `biome.json`, `tsconfig.json`, and `test/`
- Arbiter WASM C ABI & canonical JSON IR reference:
  - `~/igouss/arbiter/bindings/ts/arbiter.mjs`
  - `~/igouss/arbiter/bindings/ts/arbiter.d.ts`
  - `~/igouss/arbiter/bindings/ts/smoke.test.mjs`
  - `~/igouss/arbiter/examples/minimal-topology.json`
  - `~/igouss/arbiter/examples/minimal-replay-log.json`

## Hard Architectural Guardrails

- **Zero domain logic in TypeScript (`inv:plugin.zero_domain_logic_in_ts`):** Never reimplement topology validation, channel backpressure, lock conflict detection, budget hysteresis, DAG triage, or habit promotion in TS. Every state transition, summary snapshot, and digest calculation must execute inside `arbiter_wasm.wasm`.
- **Zero checked-in `.wasm` binaries (`req:plugin.nix_wasm_injection`):** Never commit `arbiter_wasm.wasm` to git. Resolve the WASM bundle from (in priority order): explicit injected runtime option, `ARBITER_WASM_PATH` / `ARBITER_WASM_DIR` env var, or a local `./wasm/` directory populated at Nix build time by `devboxPkgs.arbiter-wasm`. Vendor or import the thin zero-dep ESM wrapper cleanly without introducing a cross-repo npm contract package.
- **Pi Roam native storage & RBAC (`adr:pi-roam-things-and-vault-storage`, `inv:plugin.no_sidecar_storage`):** Persist `topologyJson`, `kernelStateJson`, `commandLog`, and `summary` exclusively in keyed Chord `Store` documents (`persist: true, checkpointWhen: () => true`) backing the `ArbiterRun` `Thing`. Zero sidecar SQLite, zero ad-hoc state files, zero plaintext secrets.
- **Strict RBAC governance boundary (`req:plugin.rbac_tick_separation`):** Separate `inspect`, `operate`, and `govern` ticks. Reject `SetStage` and `ApplyPatch` commands even when submitted via the generic `step` method unless the caller holds `govern`.
- **Settled v1 product choices (do not reopen):**
  - `RunAgent` defaults to **pull/advisory mode** (`pendingRequests` queue; opt-in auto-spawn per run in `slice:live-request-dispatch`).
  - Make form accepts **canonical JSON IR only** (TOML stays compiled externally via `arbiter compile`).
  - `RunVerifyGate` targets a **selectable `Machine` per `ArbiterRun`** (preferring a linked `igouss.gondolin` sandbox; local execution only when explicitly opted in).
- **Zero license inspection:** Never inspect `LICENSE` files or query package license metadata.
- **Semantic, order-free notation:** Never use numbered or lettered headings (`## 1.`, `### A.`) or numeric section citations (`§6`, `section 3`) in docs, code comments, or summaries; always reference semantic handles (`req:*`, `inv:*`, `prop:*`, `slice:*`, `adr:*`).

## Vertical Execution Plan (Ship One Verified Slice at a Time)

Implement the slices from `spec/README.md` in strict order, verifying every gate at each slice boundary before moving on:

### Slice `slice:wasm-thing-skeleton`

- Scaffold plugin manifests & tooling matching `igouss/pi-roam-gondolin`: `plugin.json` (`igouss.arbiter`), `package.json` (`typecheck`, `lint`, `check:plugin`, `check`, `test:server`, `test:page`, `test`), `tsconfig.json`, `biome.json`, `foundations/arch.toml`, `plugin.ts`, `messages.ts`.
- Implement `contract.ts` (`ArbiterRun` Thing, version 1), `store.ts` (keyed persisted Chord documents for `topology`, `kernelState`, `commandLog`, `summary`, `pendingRequests`), `kernel.ts` (in-process `arbiter_wasm.wasm` loader + per-`runId` serialized FIFO queue + monotonic `Tick` + digest/snapshot helpers), and `server.ts` (`serveStore` + `serveArbiterRun`).
- Add server integration tests using `@earendil-works/pi-roam/v1/testing/register` proving:
  - Creating an `ArbiterRun` validates canonical JSON IR via WASM and rejects malformed/invalid topologies cleanly.
  - Concurrent `step` calls serialize cleanly with monotonic `Tick`s (`inv:plugin.serialized_mutations_per_run`).
  - Replaying `examples/minimal-replay-log.json` through `ArbiterRun.step` produces the exact digest `f1d89a4f030c1c7ab5de6dc6d622d07d` and `LedgerCounts`, and exporting `exportReplay()` round-trips identically through `arbiter replay --json` (`prop:plugin.wasm_cli_replay_roundtrip`).
  - Persisted state survives restart cleanly.

### Slice `slice:agent-tools-and-rbac`

- Implement `worker.ts` and `agent-tools.ts` using `thingHarness(self, ArbiterRun)` and `thingTools(self, ArbiterRun, AGENT_TOOLS)` with typed tools for `decide`, `step`, `setStage`, `claimWork`, `complete`, `boardPost`, `boardClaim`, `handleCompaction`, `applyPatch`, `snapshot`, `digest`, and `exportReplay`.
- Enforce `inspect` / `operate` / `govern` RBAC ticks on both dedicated methods and raw `step` commands.
- Implement `req:plugin.checkpoint_and_rotate_hook`: `handleCompaction` persists externalized checkpoint notes and returns a clean-window bootstrap payload (`doctrineRev`, `workNode`, `checkpointNotes`, `boardContext`) for fresh session handoff.
- Add server tests covering RBAC denial/approval, agent tool invocations, and checkpoint-and-rotate handoff.

### Slice `slice:native-status-ui`

- Implement `web.tsx`, `run-make.tsx`, and `run-page.tsx` using Pi Roam's native `thingPage` (zero iframes, cohesive TS/TSX matching `igouss/pi-roam-gondolin`).
- Support canonical JSON IR input + optional `verifyMachine` selector in `run-make.tsx`.
- Render stage gate badge, active `ResourceLock` leases, channel depths, budget headroom/breakers, ledger counts, recent `Board` entries, `pendingRequests`, and one-click `ReplayBundle` export in `run-page.tsx`.
- Add page tests (`npm run test:page`) verifying rendering, validation feedback, and replay export.

### Slice `slice:live-request-dispatch`

- Implement `dispatcher.ts` (`AdapterDispatcher`) bridging emitted kernel `Request`s:
  - `RunVerifyGate` / `RunFast` executing on the configured `verifyMachine` (preferring linked `igouss.gondolin` sandbox via Pi Roam `MachineEnvs`; local execution only when explicitly opted in) and reporting typed `JobOutcome` (`Succeeded` / `Failed { class: Transient | Permanent | Refused }`) back into `complete`.
  - `WakeSubscriber` delivering selective notifications only to `@mentioned`/subscribed targets (`inv:board.dormant_zero_cost`).
  - `RunAgent` staying pull/advisory by default (`pendingRequests`) with opt-in per-run auto-dispatch hook.
- Add deterministic mock-adapter server tests covering success, transient retry, permanent quarantine, and refused lock violation paths.

_(Leave `slice:devbox-nix-packaging` for the follow-up `igouss/devbox-nix` wiring pass once `slice:wasm-thing-skeleton` through `slice:live-request-dispatch` are green in `igouss/pi-roam-arbiter`.)_

## Verification Gate (Required After Every Slice)

Run and ensure zero errors and zero warnings before moving to the next slice (and update slice status in `spec/README.md` as each slice passes):

```sh
npm run check
npm test
```
Also run `arch-check check .` (when `arch-check` is available). Commit cleanly and push to `origin/main` once verified.
