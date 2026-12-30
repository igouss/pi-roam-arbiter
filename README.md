# Arbiter for Pi Roam

> **Status:** `slice:wasm-thing-skeleton`, `slice:agent-tools-and-rbac`, `slice:native-status-ui`, `slice:live-request-dispatch`, and `slice:devbox-nix-packaging` are implemented and verified (`npm run check`, `npm test`, `arch-check check .`). Settles `q:first-real-adapter` per [`igouss/arbiter` `adr:first-real-adapter-pi-roam-wasm`](https://github.com/igouss/arbiter/blob/main/docs/adr/first-real-adapter-pi-roam-wasm.md).

Thin, zero-iframe **Pi Roam v1 TypeScript plugin** that embeds [`igouss/arbiter`](https://github.com/igouss/arbiter)'s `#![no_std]` Rust WASM kernel (`arbiter_wasm.wasm`) in-process on the server facet.

- **Pure kernel stays in Rust/WASM:** All topology validation, bounded backpressure, Dual-Process routing, in-flight budget reservations + hysteresis, exclusive `ResourceLock` leases, `StageGate`, `WorkGraph` critical-path triage, `Board` selective/budgeted wakeups, `StateProjection`, and `HabitCompiler` rules execute inside `arbiter_wasm.wasm` (`inv:plugin.zero_domain_logic_in_ts`).
- **Pi Roam owns storage, RBAC, tools, and UI:** Each governed topology session is a Pi Roam `Thing` (`igouss.arbiter.run`) persisted in Chord `Store`, protected by `inspect` / `operate` / `govern` `ticks`, controllable via per-place switched agent tools (`igouss.arbiter.tools`), and inspectable on a cohesive native `thingPage` with one-click `command-log.json` replay export.
- **Self-contained WASM bundle:** Ships prebuilt `wasm/{arbiter_wasm.wasm,arbiter.mjs,arbiter.d.ts}` in `./wasm/` (overridable via explicit runtime options or `ARBITER_WASM_DIR` / `ARBITER_WASM_PATH`), so any Pi Roam instance can install it directly via `pi-roam plugin install git:github.com/igouss/pi-roam-arbiter`.

## Repository Layout

- `plugin.json`, `plugin.ts`, `messages.ts`, `contract.ts` — plugin manifest, identity, translations, `ArbiterRun` contract (`inspect` / `operate` / `govern` ticks), and `ArbiterTools` per-place switches.
- `store.ts` — keyed, checkpointed Chord `Store` documents backing `ArbiterRun` and lateral `peerBindings` (`inv:plugin.no_sidecar_storage`).
- `kernel.ts` — in-process `arbiter_wasm.wasm` loader, thin linear-memory C ABI wrapper, per-run FIFO serialization queue, and `StateProjection` / bootstrap mapping.
- `run.ts`, `dispatcher.ts`, `server.ts` — server facet serving `ArbiterRun` and `ArbiterTools` and bridging outbound kernel requests (`RunVerifyGate` / `RunFast`, inline peer-bound `WakeSubscriber`, pull-by-default / opt-in `profileModels`-aware `RunAgent`) into Pi Roam host ports.
- `agent-tools.ts`, `worker.ts` — worker facet registering `thingHarness`, `switchedTools`, and `switchesTools` for `igouss__arbiter__run`.
- `run-make.tsx`, `run-page.tsx`, `web.tsx` — native zero-iframe `thingPage` Make form (canonical v2 JSON IR), status view with replay bundle export, and `switchesPage`.
- `foundations/arch.toml` — Tier-0 architecture boundaries checked by `arch-check`.
- `test/` — server, RBAC/tool, dispatch mock-port, and browser `componentPage` tests plus replay fixtures.
- `spec/README.md` — product specification, facet architecture, invariants, and vertical slices.
- `ARCHITECTURE.md` — high-level boundaries and referenced ADRs.
- `AGENTS.md` — agent operating rules and verification gates.
- `docs/prompts/pi-roam-arbiter-implementation.md` — self-contained handoff prompt for implementing the plugin slice by slice.
