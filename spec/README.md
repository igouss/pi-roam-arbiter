# `igouss/pi-roam-arbiter` — Native Pi Roam WASM Host for Arbiter

Tier: 1 (thin TypeScript host shell over Tier 1 pure WASM kernel `igouss/arbiter`) · Language: TypeScript (Pi Roam v1 plugin) + Rust WASM (`devboxPkgs.arbiter-wasm`).  
Follows `igouss/architecture/{ARCHITECTURE,SPEC}.md`, `adr:builtin-pi-roam-shell`, `adr:pi-roam-things-and-vault-storage`, `adr:polyglot-services-and-thin-ts-adapters`, `adr:separate-repos-per-component`, and `adr:first-real-adapter-pi-roam-wasm` _(Accepted)_.

---

## Purpose & Glossary

- **Problem:** Running `arbiter` only as a local CLI or per-client stdio MCP process leaves coordination state isolated in local flat files, lacks Pi Roam's `Places`/`Roles`/`Ticks` governance separation (preventing agents from weakening `VerifyGate` policies or advancing `StageGate` unilaterally), cannot trigger Pi Roam native sessions or `igouss.gondolin` sandboxes directly, and gives humans no live visibility inside Pi Roam's native UI.
- **Success:** A thin, zero-iframe Pi Roam v1 plugin (`igouss.arbiter`) that embeds `arbiter_wasm.wasm` in-process on the server facet, models each governed topology session as a Pi Roam `Thing` backed by Chord `Store`, enforces RBAC separation between agent execution and human governance, exposes native agent tools and a cohesive status page, and exports `command-log.json` bundles that replay to the exact same `state_digest` under `arbiter replay`.
- **Terms:**
  - **`ArbiterRun`:** Pi Roam `Thing` (`igouss.arbiter.run`, version 1) representing one validated topology instance, its serialized `TopologyState`, its append-only replay log, and its live summary snapshot.
  - **`WasmKernelHost`:** Server-side singleton wrapping `instantiateArbiter` from `bindings/ts/arbiter.mjs` over `arbiter_wasm.wasm` with per-run serialized command execution.
  - **`AdapterDispatcher`:** Host-side boundary translating `arbiter-core` outbound `Request`s (`RunFast`, `RunAgent`, `RunVerifyGate`, `ReloadDoctrine`, `WakeSubscriber`, `MineRituals`, `SynthesizeFastOp`) into Pi Roam host operations or pullable pending-request queues.
  - **`ReplayBundle`:** Exportable `{ topology, commandLog }` JSON artifact compatible verbatim with `arbiter replay --json`.

---

## Facet Architecture & Domain Boundary (Pi Roam v1)

All coordination physics and invariants stay inside `arbiter_wasm.wasm` (`inv:plugin.zero_domain_logic_in_ts`). The TypeScript plugin owns strictly Pi Roam integration, persistence, RBAC, UI, and host I/O:

| Facet / Module                            | Pi Roam v1 Surface                                                 | Responsibility                                                                                                                                                        |
| :---------------------------------------- | :----------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plugin.json`, `plugin.ts`                | `plugin("igouss.arbiter")`                                         | Plugin identity and manifest (`$schema: pi-roam-plugin.schema.json`).                                                                                                 |
| `contract.ts`                             | `arbiterPlugin.thing("run", ...)`                                  | Typed Chord contract for `ArbiterRun` (`state`, `methods`, `ticks`, `input`) and RBAC roles (`viewer`, `editor`, `admin`).                                            |
| `store.ts`                                | `arbiterPlugin.document(...)`, `arbiterPlugin.local("store", ...)` | Persisted keyed Chord documents (`topology`, `kernelState`, `commandLog`, `summary`) with checkpointing on every accepted step; zero sidecar SQLite.                  |
| `kernel.ts`                               | `bindings/ts/arbiter.mjs` + `arbiter_wasm.wasm`                    | In-process WASM loader (`WebAssembly.instantiate`), per-`runId` FIFO mutation queue, monotonic `Tick` assignment, and digest/snapshot projection.                     |
| `server.ts`                               | `defineFacet((host) => ...)`                                       | Serves `ArbiterStore` and `ArbiterRun` Thing methods; executes `decide`/`step` via `WasmKernelHost`; manages `AdapterDispatcher`.                                     |
| `worker.ts`, `agent-tools.ts`             | `thingHarness`, `thingTools`, `defineTool`                         | Exposes native Pi Roam agent tools bound to `ArbiterRun` ticks (`inspect`, `operate`, `govern`).                                                                      |
| `web.tsx`, `run-page.tsx`, `run-make.tsx` | `thingPage`, `Translations`                                        | Cohesive native Pi Roam UI for creating an `ArbiterRun` from canonical JSON IR, inspecting stage/locks/channels/budgets/board/ledger, and exporting a `ReplayBundle`. |

### Thing Contract (`ArbiterRun`)

- **Creation Input (`ArbiterRunInput`):**
  - `topologyJson`: canonical JSON IR string (`IR_SCHEMA_VERSION = 1`, validated via `arbiter_wasm.wasm`; TOML authoring stays outside the plugin via `arbiter compile`)
  - `verifyMachine` _(optional)_: linked Pi Roam `Machine` ID (preferring an `igouss.gondolin` sandbox; local execution requires explicit opt-in)
  - `autoDispatchAgents` _(optional, default `false`)_: keeps `RunAgent` in pull/advisory mode by default
- **Persisted State (projected to UI & tools):**
  - `topologyName`, `schemaVersion`, `stage` (`plan_space` | `work_graph_space` | `execution_space`), `doctrineRev`
  - `clock` (`Tick`), `stateDigest` (hex digest from `arbiter_state_digest`)
  - `summary` (`inflightJobs`, `activeLocks`, `readyWorkNodes`, `boardEntries`, `promotedHabits`, `channelDepths`, `ledger`)
  - `pendingRequests` (typed outbound `Request`s awaiting completion or host dispatch)
  - `lastProblem` (`Problem | null`)
- **Methods & Typed Rejections:**
  - `decide(command, env?)` → pure preview (`DecisionOutput` | kernel `Rejection` | `InvalidIr`) with zero state mutation
  - `step(command, env?)` → atomic serialized execution (`DecisionOutput`, `stateDigest`, `summary` | kernel `Rejection`)
  - `setStage(stage, doctrineRev)` → convenience wrapper compiling to `Command::SetStage`
  - `claimWork(nodeId, agentId, lockScopes, ttlTicks?)` → convenience wrapper compiling to `Command::ClaimWork`
  - `complete(jobId, outcome)` → convenience wrapper compiling to `Command::Complete`
  - `boardPost(boardId, entry)` / `boardClaim(boardId, taskId, claimant)` → `Board` wrappers
  - `handleCompaction(agentId, action)` → proactive checkpoint-and-rotate or reactive `ReloadDoctrine` wrapper
  - `applyPatch(patch)` → guarded `VerifyGate` / `HabitCompiler` promotion wrapper
  - `exportReplay()` → returns `{ topology, commandLog, stateDigest }`
- **RBAC `ticks` Separation:**
  - `inspect` _(people: viewer+, agents: viewer+)_: read `summary`, `stateDigest`, `pendingRequests`, `decide`, `exportReplay`
  - `operate` _(people: editor+, agents: editor+)_: `inspect` + `step` (for operational commands), `claimWork`, `complete`, `boardPost`, `boardClaim`, `handleCompaction`
  - `govern` _(people: editor+, agents: admin only)_: `operate` + `setStage`, `applyPatch`, `reset` — prevents ordinary agents from bypassing `StageGate` or weakening `VerifyGate` policies (`inv:verify.no_silent_goal_drift`)

### Outbound Host Ports (`AdapterDispatcher`)

| Kernel `Request`                   | Host Adapter Action (Pi Roam)                                                                                                                                                                                              | Failure Classes                     |
| :--------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------- |
| `RunFast` / `RunVerifyGate`        | Execute deterministic verification command on the configured `verifyMachine` (preferring a linked `igouss.gondolin` sandbox; local execution only when explicitly opted in) and feed typed `JobOutcome` back to `complete` | `transient`, `permanent`, `refused` |
| `RunAgent`                         | Default to **pull/advisory mode** (surface in `pendingRequests` for Pi Roam agents to claim & complete via tools); support opt-in auto-spawn of scoped Pi Roam subagent sessions per run in `slice:live-request-dispatch`  | `transient`, `permanent`, `refused` |
| `ReloadDoctrine`                   | Return pinned `AGENTS.md` revision + externalized checkpoint notes for clean-window rotation or post-compaction injection                                                                                                  | `transient`, `permanent`            |
| `WakeSubscriber`                   | Deliver selective wakeup notification only to `@mentioned` / subscribed Pi Roam sessions/participants (dormant subscribers incur zero calls)                                                                               | `transient`, `refused`              |
| `MineRituals` / `SynthesizeFastOp` | Surface promotion candidate to human `govern` review queue (never auto-activates without `ApplyPatch` approval)                                                                                                            | `transient`, `permanent`            |

---

## Requirements & Stories

- **`req:plugin.wasm_in_process_execution`** All topology validation, `decide`, `step`, `snapshot_summary`, and `state_digest` operations execute inside `arbiter_wasm.wasm` instantiated via `bindings/ts/arbiter.mjs` on the server facet with zero subprocess spawning.
- **`req:plugin.serialized_thing_persistence`** Creating or stepping an `ArbiterRun` validates canonical JSON IR via WASM, serializes concurrent mutations per `runId`, checkpoints updated `kernelState` + appended `commandLog` entry in Chord `Store`, and survives Pi Roam server restarts without losing state or digest continuity.
- **`req:plugin.replay_equivalence_with_cli`** Any `ReplayBundle` exported via `exportReplay()` replays cleanly with `arbiter replay --json <topology.json> <command-log.json>` to the exact same `state_digest` and `LedgerCounts` reported by the plugin.
- **`req:plugin.rbac_tick_separation`** Agents holding only `operate` ticks can claim work, post/claim board items, report completions, and trigger checkpoint-and-rotate, but calls to `setStage` or `applyPatch` (or passing `SetStage` / `ApplyPatch` through raw `step`) are rejected unless the principal holds `govern`.
- **`req:plugin.native_agent_tools`** `worker.ts` registers `thingHarness` and `thingTools` so Pi Roam agents can discover, inspect, and drive `ArbiterRun` things natively with structured schemas and actionable rejection messages.
- **`req:plugin.checkpoint_and_rotate_hook`** Invoking `handleCompaction` with checkpoint notes persists the externalized handoff record on the `ArbiterRun` and returns a clean-window bootstrap payload (`doctrineRev`, `workNode`, `checkpointNotes`, `boardContext`) so a fresh Pi Roam session can resume without lossy compaction chains.
- **`req:plugin.host_request_bridge`** Emitted kernel `Request`s are tracked in `pendingRequests`, cleared deterministically when their matching `Complete` command applies, and never silently dropped on transient host errors; `RunAgent` defaults to pull/advisory mode (opt-in auto-spawn per run), and `RunVerifyGate` executes on the run's selected `Machine` (preferring linked `igouss.gondolin` sandbox; local only when explicitly opted in).
- **`req:plugin.native_status_page`** `web.tsx` renders a native Pi Roam `thingPage` accepting canonical JSON IR in the Make form and displaying stage gate, active `ResourceLock` leases, channel depths, budget headroom/breakers, ledger counts, recent `Board` entries, pending requests, and a one-click `ReplayBundle` export action (zero iframes).
- **`req:plugin.nix_wasm_injection`** `devbox-nix` supplies the pinned `devboxPkgs.arbiter-wasm` bundle (`arbiter_wasm.wasm` + `bindings/ts/{arbiter.mjs,arbiter.d.ts}`) into the packaged plugin at build time; no compiled `.wasm` binary is committed to git in `igouss/pi-roam-arbiter`.

---

## Invariants & Properties

- **`inv:plugin.zero_domain_logic_in_ts`** TypeScript code never reimplements topology validation, backpressure, budget hysteresis, lock conflict detection, DAG triage, or habit promotion; every rule decision originates from `arbiter_wasm.wasm`.
- **`inv:plugin.serialized_mutations_per_run`** Concurrent `step` calls targeting the same `ArbiterRun` execute strictly serially in FIFO order with monotonically non-decreasing `Tick` values.
- **`inv:plugin.replay_digest_parity`** For every committed `ArbiterRun` state, `stateDigest` equals `arbiter replay` over its persisted `topology` and `commandLog`.
- **`inv:plugin.no_sidecar_storage`** Zero plugin-owned SQLite databases, ad-hoc local state files, or plaintext secrets; all durable state lives in Chord `Store` / Pi Roam `Things`.
- **`prop:plugin.wasm_cli_replay_roundtrip`** (`round-trip`, covers `req:plugin.wasm_in_process_execution, req:plugin.replay_equivalence_with_cli, inv:plugin.replay_digest_parity`): Driving randomized command sequences through `ArbiterRun` Thing methods in Pi Roam's test harness and replaying the exported `ReplayBundle` through `arbiter-cli` always yields identical digests and ledger counts.

---

## Vertical Slices

| Slice                             | Goal                                                                                                                                                                                                                                                      | Covers                                                                                                                                                                                                                                                                                                      | Verification                           | Status    |
| :-------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------- | :-------- |
| **`slice:wasm-thing-skeleton`**   | Repo scaffold (`plugin.json`, `foundations/arch.toml`, `contract.ts`, `store.ts`, `kernel.ts`, `server.ts`), in-process `arbiter_wasm.wasm` loading, serialized `ArbiterRun` CRUD + `decide`/`step`/`exportReplay`, server tests with replay-parity check | `req:plugin.wasm_in_process_execution, req:plugin.serialized_thing_persistence, req:plugin.replay_equivalence_with_cli, inv:plugin.zero_domain_logic_in_ts, inv:plugin.serialized_mutations_per_run, inv:plugin.replay_digest_parity, inv:plugin.no_sidecar_storage, prop:plugin.wasm_cli_replay_roundtrip` | `npm run check && npm run test:server` | `done`    |
| **`slice:agent-tools-and-rbac`**  | `worker.ts` + `agent-tools.ts` (`thingHarness`, `thingTools`), `inspect`/`operate`/`govern` tick enforcement (including rejecting governance commands passed via raw `step`), `checkpoint_and_rotate` bootstrap payload, RBAC & tool tests                | `req:plugin.rbac_tick_separation, req:plugin.native_agent_tools, req:plugin.checkpoint_and_rotate_hook`                                                                                                                                                                                                     | `npm run check && npm run test:server` | `done`    |
| **`slice:native-status-ui`**      | `web.tsx`, `run-make.tsx`, `run-page.tsx` cohesive Pi Roam status page (JSON IR Make form, stage, locks, channels, budgets, board, pending requests, replay export) + page tests                                                                          | `req:plugin.native_status_page`                                                                                                                                                                                                                                                                             | `npm run check && npm test`            | `done`    |
| **`slice:live-request-dispatch`** | `AdapterDispatcher` wiring `RunVerifyGate` (selectable `Machine`, preferring linked `igouss.gondolin` sandbox; local only with explicit opt-in), selective `WakeSubscriber`, and pull-by-default / opt-in auto-spawn `RunAgent`                           | `req:plugin.host_request_bridge`                                                                                                                                                                                                                                                                            | `npm run check && npm test`            | `done`    |
| **`slice:devbox-nix-packaging`**  | Package `igouss/pi-roam-arbiter` in `devbox-nix` injecting `devboxPkgs.arbiter-wasm` + `pi-roam plugin check` verification                                                                                                                                | `req:plugin.nix_wasm_injection`                                                                                                                                                                                                                                                                             | `nix flake check`                      | `planned` |

---

## Decisions & Non-Goals

### Settled Decisions

- **`adr:first-real-adapter-pi-roam-wasm`** _(Accepted, `igouss/arbiter`)_ — Native Pi Roam WASM plugin as the first live runtime adapter while keeping `arbiter mcp` for non-Pi-Roam harnesses.
- **Pull/advisory mode first (settles `q:plugin.auto_dispatch_mode`):** `RunAgent` requests default to pull/advisory mode (surfaced in `pendingRequests` for agents to claim & report `Complete` via tools), with opt-in auto-spawn per run added in `slice:live-request-dispatch`.
- **Canonical JSON IR only in Make form (settles `q:plugin.toml_authoring_in_ui`):** Keep the plugin zero-dependency on TOML parsers; humans/agents author TOML externally and compile via `arbiter compile` before creating an `ArbiterRun`.
- **Selectable `Machine` for `RunVerifyGate` (settles `q:plugin.gondolin_verify_binding`):** Each `ArbiterRun` selects its verification `Machine`, preferring a linked `igouss.gondolin` sandbox when configured and permitting local execution only when explicitly opted in.
- **`adr:builtin-pi-roam-shell`, `adr:pi-roam-things-and-vault-storage`, `adr:separate-repos-per-component`** _(Accepted, `igouss/pi-roam-workspace`)_ — Native TS UI without iframes, Pi Roam `Things`/`Store` persistence, independent repo assembled in `devbox-nix`.

### Non-Goals

- **No Pi Roam fork or custom shell/iframe UI.**
- **No Rust source or compiled `.wasm` checked into `igouss/pi-roam-arbiter`** (all Rust kernel code stays in `igouss/arbiter`).
- **No cross-repo npm contract package** (consume `arbiter_wasm.wasm` + `bindings/ts/` directly via Nix packaging in `devbox-nix` or `ARBITER_WASM_PATH` in local dev).
- **No Cloudflare Worker/DO adapter in this repo** (kept independent so `igouss/pi-roam-arbiter` stays focused on Pi Roam v1).
