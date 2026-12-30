# Architecture — `igouss/pi-roam-arbiter`

Thin native **Pi Roam v1 TypeScript host plugin** (`igouss.arbiter`) embedding [`igouss/arbiter`](https://github.com/igouss/arbiter)'s pure `#![no_std]` WASM kernel (`arbiter_wasm.wasm`). Concrete contracts, invariants, and vertical slices live in [`spec/README.md`](spec/README.md) and code.

## Design Principles

- **Zero Domain Logic in TypeScript (`inv:plugin.zero_domain_logic_in_ts`):** Every topology check, `decide`, `step`, `snapshot_summary`, and `state_digest` runs in-process inside `arbiter_wasm.wasm` via `bindings/ts/arbiter.mjs` on Pi Roam's server facet.
- **Pi Roam Native Storage & Governance (`adr:pi-roam-things-and-vault-storage`):** Each governed topology session is an `ArbiterRun` `Thing` backed by persisted Chord `Store` documents (canonical `topology.json`, serialized `TopologyState`, and append-only `command-log.json`). RBAC `ticks` enforce separation between `inspect`, `operate` (agent execution), and `govern` (human/admin `SetStage` and `ApplyPatch`).
- **Built-in Shell & Cohesive TS UI (`adr:builtin-pi-roam-shell`):** Surface live kernel state and one-click replay-bundle export directly through Pi Roam's native `thingPage` with zero iframes and zero custom shell replacement.
- **Self-Contained Plugin Distribution (`adr:separate-repos-per-component`):** Keep `igouss/pi-roam-arbiter` independent from `igouss/arbiter` with no cross-repo npm contract package; bundle the prebuilt, path-remapped `wasm/{arbiter_wasm.wasm,arbiter.mjs,arbiter.d.ts}` artifacts directly in `./wasm/` so any Pi Roam host can install and hot-swap the plugin natively via `pi-roam plugin install git:github.com/igouss/pi-roam-arbiter` with zero host compiler or infrastructure coupling.
- **Byte-Exact Replay Parity (`inv:plugin.replay_digest_parity`):** Any `ReplayBundle` exported from an `ArbiterRun` replays identically offline with `arbiter replay --json` to the exact same `state_digest` and `LedgerCounts`.

## Referenced Architecture Decision Records

- [`igouss/arbiter` `adr:first-real-adapter-pi-roam-wasm`](https://github.com/igouss/arbiter/blob/main/docs/adr/first-real-adapter-pi-roam-wasm.md) _(Accepted)_ — Native Pi Roam WASM plugin as the first real adapter for `igouss/arbiter`
- [`igouss/arbiter` `adr:rust-nostd-wasm-core`](https://github.com/igouss/arbiter/blob/main/docs/adr/rust-nostd-wasm-core.md) _(Accepted)_ — Pure `#![no_std]` Rust core targeting native & `wasm32-unknown-unknown`
- [`igouss/arbiter` `adr:canonical-topology-ir`](https://github.com/igouss/arbiter/blob/main/docs/adr/canonical-topology-ir.md) _(Accepted)_ — Canonical JSON IR at the kernel boundary
- `adr:builtin-pi-roam-shell`, `adr:pi-roam-things-and-vault-storage`, `adr:separate-repos-per-component` _(Accepted, `igouss/pi-roam-workspace`)_
- `adr:polyglot-services-and-thin-ts-adapters` _(Proposed, `igouss/pi-roam-workspace`)_
