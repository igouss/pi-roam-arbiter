# Agent Instructions — `igouss/pi-roam-arbiter`

Read [`ARCHITECTURE.md`](ARCHITECTURE.md) and [`spec/README.md`](spec/README.md) before making changes.

## Reference Sources (Never Guess APIs)

- **Pi Roam v1 SDK & conventions:** Inspect sibling plugins under `~/igouss/pi-roam-gondolin`, `~/igouss/pi-roam-accounts`, and `~/igouss/pi-roam-rexweb` (plus upstream `earendil-works/pi` under `~/.pi/agent/repos/` or via `gh api`) before writing `@earendil-works/pi-roam/v1` code.
- **Arbiter WASM ABI:** Inspect `~/igouss/arbiter/bindings/ts/arbiter.mjs`, `~/igouss/arbiter/bindings/ts/arbiter.d.ts`, and `~/igouss/arbiter/examples/` for exact C ABI exports, JSON envelopes, and replay-log format.
- **Devbox packaging:** Inspect `~/igouss/devbox-nix/modules/pi-plugins/framework.nix` and `~/igouss/devbox-nix/modules/tools/arbiter.nix` when wiring `slice:devbox-nix-packaging`.

## Working Rules

- **Zero domain logic in TypeScript (`inv:plugin.zero_domain_logic_in_ts`):** Never reimplement topology validation, channel backpressure, lock conflict checks, budget hysteresis, DAG triage, or habit promotion in TS. Delegate every rule transition to `arbiter_wasm.wasm`.
- **Pi Roam native storage & UI (`adr:pi-roam-things-and-vault-storage`, `adr:builtin-pi-roam-shell`):** Store all state in Pi Roam `Things` and Chord `Store` (no sidecar SQLite, no ad-hoc state files, no plaintext secrets). Build cohesive native TS UI on `thingPage` with zero iframes.
- **No checked-in `.wasm` binaries:** Load `arbiter_wasm.wasm` from the Nix-injected bundle (`devboxPkgs.arbiter-wasm`) or an explicit env/dev path (`ARBITER_WASM_PATH`).
- **Semantic, order-free notation:** Never use numbered or lettered headings (`## 1.`, `### A.`) or numeric section citations (`§6`, `section 3`). Use semantic handles (`req:*`, `inv:*`, `prop:*`, `slice:*`, `adr:*`, `q:*`).
- **Human judgment & ADRs:** Never mark an ADR `Status: Accepted` or settle an open `q:*` without explicit user approval.
- **Verification:** Run `npm run check` (`typecheck`, `lint`, `check:plugin`), `npm test` (server + page tests), and `arch-check check .` (when `foundations/arch.toml` and `arch-check` are present) before finishing.
