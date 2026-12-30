# Agent Instructions — `igouss/pi-roam-arbiter`

Read [`ARCHITECTURE.md`](ARCHITECTURE.md) and [`spec/README.md`](spec/README.md) before changing contracts or invariants.

- **Infrastructure is invisible:** Treat this repo as a standalone, self-contained Pi Roam v1 plugin. Never touch host infrastructure repos (NixOS, devbox, containers, proxies, or server paths).
- **Zero domain logic in TypeScript (`inv:plugin.zero_domain_logic_in_ts`):** Delegate every topology rule, lock/budget/channel transition, and projection to `wasm/arbiter_wasm.wasm`.
- **Native Pi Roam storage & UI (`adr:pi-roam-things-and-vault-storage`, `adr:builtin-pi-roam-shell`):** Persist state only in Pi Roam `Things` / Chord `Store` (no sidecar DBs, no plaintext secrets); build native `thingPage` UI with zero iframes.
- **Self-contained WASM bundle:** Keep prebuilt, path-remapped `wasm/{arbiter_wasm.wasm,arbiter.mjs,arbiter.d.ts}` in `./wasm/` so `pi-roam plugin install git:...` works on any host with no Rust toolchain.
- **Local hot-swap loop:** Link once with `pi-roam plugin install ./ --yes`, then run `pi-roam apply` after edits.
- **Semantic, order-free notation:** Use semantic handles (`req:*`, `inv:*`, `prop:*`, `slice:*`, `adr:*`, `q:*`) instead of numbered sections.
- **Human judgment & ADRs:** Never mark an ADR `Status: Accepted` or settle an open `q:*` without explicit user approval.
