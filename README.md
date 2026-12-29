# Arbiter for Pi Roam

> **Status:** `slice:wasm-thing-skeleton`, `slice:agent-tools-and-rbac`, `slice:native-status-ui`, and `slice:live-request-dispatch` are implemented and verified (`npm run check`, `npm test`, `arch-check check .`). `slice:devbox-nix-packaging` remains `planned` for the follow-up `igouss/devbox-nix` wiring pass. Settles `q:first-real-adapter` per [`igouss/arbiter` `adr:first-real-adapter-pi-roam-wasm`](https://github.com/igouss/arbiter/blob/main/docs/adr/first-real-adapter-pi-roam-wasm.md).

Thin, zero-iframe **Pi Roam v1 TypeScript plugin** that embeds [`igouss/arbiter`](https://github.com/igouss/arbiter)'s `#![no_std]` Rust WASM kernel (`arbiter_wasm.wasm`) in-process on the server facet.

- **Pure kernel stays in Rust/WASM:** All topology validation, bounded backpressure, Dual-Process routing, in-flight budget reservations + hysteresis, exclusive `ResourceLock` leases, `StageGate`, `WorkGraph` critical-path triage, `Board` selective wakeups, and `HabitCompiler` rules execute inside `arbiter_wasm.wasm` (`inv:plugin.zero_domain_logic_in_ts`).
- **Pi Roam owns storage, RBAC, tools, and UI:** Each governed topology session is a Pi Roam `Thing` (`igouss.arbiter.run`) persisted in Chord `Store`, protected by `inspect` / `operate` / `govern` `ticks`, controllable via native agent tools, and inspectable on a cohesive native `thingPage` with one-click `command-log.json` replay export.
- **No checked-in `.wasm` binaries (`req:plugin.nix_wasm_injection`):** Load `arbiter_wasm.wasm` from explicit runtime options, `ARBITER_WASM_DIR` / `ARBITER_WASM_PATH`, or `./wasm/` injected at packaging time.

## Repository Layout

- `plugin.json`, `plugin.ts`, `messages.ts`, `contract.ts` — plugin manifest, identity, translations, and typed `ArbiterRun` contract (`inspect` / `operate` / `govern` ticks).
- `store.ts` — keyed, checkpointed Chord `Store` documents backing `ArbiterRun` (`inv:plugin.no_sidecar_storage`).
- `kernel.ts` — in-process `arbiter_wasm.wasm` loader, thin linear-memory C ABI wrapper, per-run FIFO serialization queue, and summary/bootstrap projections.
- `run.ts`, `dispatcher.ts`, `server.ts` — server facet serving `ArbiterRun` methods and bridging outbound kernel requests (`RunVerifyGate` / `RunFast`, selective `WakeSubscriber`, pull-by-default / opt-in `RunAgent`) into Pi Roam host ports.
- `agent-tools.ts`, `worker.ts` — worker facet registering `thingHarness` and kebab-case `thingTools` for `ArbiterRun`.
- `run-make.tsx`, `run-page.tsx`, `web.tsx` — native zero-iframe `thingPage` Make form (canonical JSON IR) and status view with replay bundle export.
- `foundations/arch.toml` — Tier-0 architecture boundaries checked by `arch-check`.
- `test/` — server, RBAC/tool, dispatch mock-port, and browser `componentPage` tests plus replay fixtures.
- `spec/README.md` — product specification, facet architecture, invariants, and vertical slices.
- `ARCHITECTURE.md` — high-level boundaries and referenced ADRs.
- `AGENTS.md` — agent operating rules and verification gates.
- `docs/prompts/pi-roam-arbiter-implementation.md` — self-contained handoff prompt for implementing the plugin slice by slice.
