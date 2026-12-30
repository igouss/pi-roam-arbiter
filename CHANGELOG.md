# Changelog

All notable changes to `igouss.arbiter` (`igouss/pi-roam-arbiter`) are documented here.

## [1.0.0]

- Initial greenfield Pi Roam v1.12 plugin embedding `arbiter_wasm.wasm` (`IR_SCHEMA_VERSION = 2`) in-process on the server facet.
- Atomic Chord table storage (`runs` and indexed `peer_bindings`) with `SessionRemoved` cleanup and zero sidecar files (`inv:plugin.no_sidecar_storage`).
- RBAC `inspect` / `operate` / `govern` ticks gating all governance commands (`set_stage`, `apply_patch`, `mark_work_graph_polished`, `record_habit_evaluation`) and per-place `igouss.arbiter.tools` tool switches (`switchedTools` / `switchesTools` / `switchesPage`).
- Lateral peer session bindings (`peerBindings`), inline budget-accounted `Board` wakeups, `profileModels` + `reasoningEffort` heterogeneous model routing on spawned sessions, and Gondolin `RunVerifyGate` dispatch with `ThisDevice` safety guard.
- Zero-iframe native `thingPage` status view, Make form, and Settings face with one-click `ReplayBundle` export matching `arbiter replay --json`.
