# Architecture — `igouss/pi-roam-arbiter`

Thin native **Pi Roam v1 TypeScript host plugin** (`igouss.arbiter`) embedding [`igouss/arbiter`](https://github.com/igouss/arbiter)'s pure `#![no_std]` WASM kernel (`arbiter_wasm.wasm`). Concrete contracts, invariants, and vertical slices live in [`spec/README.md`](spec/README.md) and code.

## Design Principles

- **Zero Domain Logic in TypeScript (`inv:plugin.zero_domain_logic_in_ts`):** Every topology check, `decide`, `step`, `snapshot_summary`, and `state_digest` runs in-process inside `arbiter_wasm.wasm` via `bindings/ts/arbiter.mjs` on Pi Roam's server facet.
- **Pi Roam Native Storage & Governance (`adr:pi-roam-things-and-vault-storage`):** Each governed topology session is an `ArbiterRun` `Thing` backed by persisted Chord `Store` documents (canonical `topology.json`, serialized `TopologyState`, and append-only `command-log.json`). RBAC `ticks` enforce separation between `inspect`, `operate` (agent execution), and `govern` (human/admin `SetStage` and `ApplyPatch`).
- **Built-in Shell & Cohesive TS UI (`adr:builtin-pi-roam-shell`):** Surface live kernel state and one-click replay-bundle export directly through Pi Roam's native `thingPage` with zero iframes and zero custom shell replacement.
- **Declarative Nix Assembly (`adr:separate-repos-per-component`):** Keep `igouss/pi-roam-arbiter` independent from `igouss/arbiter` with no checked-in `.wasm` artifacts and no cross-repo npm contract package; `devbox-nix` injects `devboxPkgs.arbiter-wasm` at package build time.
- **Byte-Exact Replay Parity (`inv:plugin.replay_digest_parity`):** Any `ReplayBundle` exported from an `ArbiterRun` replays identically offline with `arbiter replay --json` to the exact same `state_digest` and `LedgerCounts`.

## Referenced Architecture Decision Records

- [`igouss/arbiter` `adr:first-real-adapter-pi-roam-wasm`](https://github.com/igouss/arbiter/blob/main/docs/adr/first-real-adapter-pi-roam-wasm.md) *(Accepted)* — Native Pi Roam WASM plugin as the first real adapter for `igouss/arbiter`
- [`igouss/arbiter` `adr:rust-nostd-wasm-core`](https://github.com/igouss/arbiter/blob/main/docs/adr/rust-nostd-wasm-core.md) *(Accepted)* — Pure `#![no_std]` Rust core targeting native & `wasm32-unknown-unknown`
- [`igouss/arbiter` `adr:canonical-topology-ir`](https://github.com/igouss/arbiter/blob/main/docs/adr/canonical-topology-ir.md) *(Accepted)* — Canonical JSON IR at the kernel boundary
- `adr:builtin-pi-roam-shell`, `adr:pi-roam-things-and-vault-storage`, `adr:separate-repos-per-component` *(Accepted, `igouss/pi-roam-workspace`)*
- `adr:polyglot-services-and-thin-ts-adapters` *(Proposed, `igouss/pi-roam-workspace`)*
