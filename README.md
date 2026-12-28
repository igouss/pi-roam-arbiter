# Arbiter for Pi Roam (`igouss.arbiter`)

> **Status:** Specification & agent handoff docs finalized (`slice:wasm-thing-skeleton` ready to implement). Settles `q:first-real-adapter` per [`igouss/arbiter` `adr:first-real-adapter-pi-roam-wasm`](https://github.com/igouss/arbiter/blob/main/docs/adr/first-real-adapter-pi-roam-wasm.md).

Thin, zero-iframe **Pi Roam v1 TypeScript plugin** that embeds [`igouss/arbiter`](https://github.com/igouss/arbiter)'s `#![no_std]` Rust WASM kernel (`arbiter_wasm.wasm`) in-process on the server facet.

- **Pure kernel stays in Rust/WASM:** All topology validation, bounded backpressure, Dual-Process routing, in-flight budget reservations + hysteresis, exclusive `ResourceLock` leases, `StageGate`, `WorkGraph` critical-path triage, `Board` selective wakeups, and `HabitCompiler` rules execute inside `arbiter_wasm.wasm` (`inv:plugin.zero_domain_logic_in_ts`).
- **Pi Roam owns storage, RBAC, tools, and UI:** Each governed topology session is a Pi Roam `Thing` (`igouss.arbiter.run`) persisted in Chord `Store`, protected by `inspect` / `operate` / `govern` `ticks`, controllable via native agent tools, and inspectable on a cohesive native `thingPage` with one-click `command-log.json` replay export.

## Repository Layout

- `spec/README.md` — product specification, facet architecture, invariants, and vertical slices.
- `ARCHITECTURE.md` — high-level boundaries and referenced ADRs.
- `AGENTS.md` — agent operating rules and verification gates.
- `docs/prompts/pi-roam-arbiter-implementation.md` — self-contained handoff prompt for implementing the plugin slice by slice.
