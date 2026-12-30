# Arbiter for Pi Roam

Thin, zero-iframe **Pi Roam v1 plugin** (`igouss.arbiter`) embedding [`igouss/arbiter`](https://github.com/igouss/arbiter)'s `#![no_std]` Rust WASM kernel (`wasm/arbiter_wasm.wasm`) in-process on the server facet.

## Install

```sh
pi-roam plugin install git:github.com/igouss/pi-roam-arbiter
```

## Boundaries

- **Zero domain logic in TypeScript:** All topology validation, routing, budgets, locks, stage gates, board wakeups, and projections run inside `wasm/arbiter_wasm.wasm`.
- **Self-contained WASM bundle:** Prebuilt `wasm/{arbiter_wasm.wasm,arbiter.mjs,arbiter.d.ts}` ship in `./wasm/` (overridable via `ARBITER_WASM_DIR` / `ARBITER_WASM_PATH`).
- **Pi Roam native state & UI:** State lives in Chord `Store` / `Things` (`igouss.arbiter.run`) with `inspect` / `operate` / `govern` RBAC ticks and a native zero-iframe `thingPage`.
