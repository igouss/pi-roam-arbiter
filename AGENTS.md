# Agent Instructions — `igouss/pi-roam-arbiter`

Read [`ARCHITECTURE.md`](ARCHITECTURE.md) and [`spec/README.md`](spec/README.md) before making changes.

## Reference Sources (Never Guess APIs)

- **Pi Roam v1 SDK & conventions:** Inspect sibling plugins under `~/igouss/pi-roam-gondolin`, `~/igouss/pi-roam-accounts`, and `~/igouss/pi-roam-rexweb` (plus upstream `earendil-works/pi` under `~/.pi/agent/repos/` or via `gh api`) before writing `@earendil-works/pi-roam/v1` code.
- **Arbiter WASM ABI:** Inspect `wasm/arbiter.mjs` and `wasm/arbiter.d.ts` (or sibling `igouss/arbiter` `bindings/ts/` and `examples/`) for exact C ABI exports, JSON envelopes, and replay-log format.
- **Infrastructure is invisible:** Treat this repository as a standalone, self-contained Pi Roam v1 plugin. Never depend on or edit host infrastructure repos (NixOS, devbox, containers, proxies, or server paths).

## Working Rules

- **Zero domain logic in TypeScript (`inv:plugin.zero_domain_logic_in_ts`):** Never reimplement topology validation, channel backpressure, lock conflict checks, budget hysteresis, DAG triage, or habit promotion in TS. Delegate every rule transition to `arbiter_wasm.wasm`.
- **Pi Roam native storage & UI (`adr:pi-roam-things-and-vault-storage`, `adr:builtin-pi-roam-shell`):** Store all state in Pi Roam `Things` and Chord `Store` (no sidecar SQLite, no ad-hoc state files, no plaintext secrets). Build cohesive native TS UI on `thingPage` with zero iframes.
- **Self-contained WASM bundle:** Ship prebuilt, path-remapped `wasm/{arbiter_wasm.wasm,arbiter.mjs,arbiter.d.ts}` in `./wasm/` (overridable via `ARBITER_WASM_PATH` / `ARBITER_WASM_DIR`) so `pi-roam plugin install git:github.com/igouss/pi-roam-arbiter` works on any Pi Roam host without a Rust toolchain.
- **Local hot-swap loop:** Link locally once with `pi-roam plugin install ./ --yes`, then run `pi-roam apply` after edits to roll changes out live.
- **Semantic, order-free notation:** Never use numbered or lettered headings (`## 1.`, `### A.`) or numeric section citations (`§6`, `section 3`). Use semantic handles (`req:*`, `inv:*`, `prop:*`, `slice:*`, `adr:*`, `q:*`).
- **Human judgment & ADRs:** Never mark an ADR `Status: Accepted` or settle an open `q:*` without explicit user approval.
- **Verification:** Run `npm run check` (`typecheck`, `lint`, `check:plugin`), `npm test` (server + page tests), and `arch-check check .` (when `foundations/arch.toml` and `arch-check` are present) before finishing.
