import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  type WasmBundleOptions as KitWasmBundleOptions,
  loadWasmSource,
  resolveWasmBundle as resolveKitWasmBundle,
  WasmLinearMemoryBridge,
} from "@igouss/pi-roam-kit/server/wasm";
import type {
  BoardSignalKind,
  KernelJsonObject,
  LedgerCounts,
  PolishStatus,
  ReasoningStage,
} from "./contract.ts";

/** Options for resolving the bundled or overridden `arbiter_wasm.wasm` artifact. */
export interface WasmBundleOptions extends KitWasmBundleOptions {
  readonly bindingsPath?: string;
}

export interface RawValidationEnvelope {
  readonly status: "valid" | "parse_error" | "invalid";
  readonly name?: string;
  readonly operators?: number;
  readonly channels?: number;
  readonly work_nodes?: number;
  readonly message?: string;
  readonly errors?: readonly KernelJsonObject[];
}

export interface RawInitEnvelope {
  readonly status: "ok" | "parse_error" | "invalid";
  readonly state?: KernelJsonObject;
  readonly message?: string;
  readonly errors?: readonly KernelJsonObject[];
}

export interface RawDecisionOutput {
  readonly facts: KernelJsonObject[];
  readonly requests: KernelJsonObject[];
  readonly reply: KernelJsonObject;
}

export type RawStepEnvelope =
  | {
      readonly status: "ok";
      readonly state: KernelJsonObject;
      readonly output: RawDecisionOutput;
    }
  | {
      readonly status: "parse_error";
      readonly message: string;
    }
  | {
      readonly status: "rejected";
      readonly rejection: KernelJsonObject;
    };

export interface RawStateProjection {
  readonly polish: PolishStatus;
  readonly locks: readonly {
    readonly scope: string;
    readonly owner: string;
    readonly work_node_id: string | null;
    readonly expires_at: number;
    readonly reason: string;
  }[];
  readonly channels: readonly {
    readonly id: string;
    readonly from: string;
    readonly to: string;
    readonly item_kind: string;
    readonly depth: number;
    readonly capacity: number;
  }[];
  readonly budgets: readonly {
    readonly id: string;
    readonly spend_limit: number;
    readonly burst_reserve: number;
    readonly active_usage: number;
    readonly reserved_inflight: number;
    readonly breaker: "closed" | "open";
    readonly cooldown_until: number | null;
  }[];
  readonly board_ids: readonly string[];
  readonly recent_board_entries: readonly {
    readonly board_id: string;
    readonly entry_id: string;
    readonly author: string;
    readonly topic: string;
    readonly signal_kind?: BoardSignalKind | null;
    readonly mentions: readonly string[];
    readonly ritual_tag: string | null;
    readonly body_ref: string;
    readonly posted_at: number;
    readonly woken_subscribers: readonly string[];
    readonly shed_subscribers?: readonly string[];
  }[];
  readonly board_subscriptions: readonly {
    readonly board_id: string;
    readonly subscriber_id: string;
    readonly topics: readonly string[];
  }[];
  readonly promotion_candidates: readonly {
    readonly pattern: string;
    readonly verified_traces: number;
    readonly ritual_hits: number;
    readonly lifecycle_state: string;
  }[];
  readonly claimed_work_nodes: readonly {
    readonly node_id: string;
    readonly agent_id: string;
    readonly lock_scope: string;
    readonly test_obligations: readonly string[];
    readonly context_digest: string;
    readonly checkpoint_notes: readonly string[];
  }[];
}

export interface RawSnapshotEnvelope {
  readonly status: "ok" | "parse_error";
  readonly clock?: number;
  readonly stage?: ReasoningStage;
  readonly doctrine_rev?: number;
  readonly inflight_jobs?: number;
  readonly active_locks?: number;
  readonly ready_work_nodes?: number;
  readonly board_entries?: number;
  readonly promoted_habits?: number;
  readonly channel_depths?: Record<string, number>;
  readonly ledger?: LedgerCounts;
  readonly projection?: RawStateProjection;
  readonly message?: string;
}

export interface RawDigestEnvelope {
  readonly status: "ok" | "parse_error";
  readonly state_digest?: string;
  readonly ledger?: LedgerCounts;
  readonly message?: string;
}

interface ArbiterAbiExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  readonly arbiter_alloc: (len: number) => number;
  readonly arbiter_dealloc: (ptr: number, len: number) => void;
  readonly arbiter_validate_topology: (ptr: number, len: number) => bigint;
  readonly arbiter_initial_state: (ptr: number, len: number) => bigint;
  readonly arbiter_decide: (
    statePtr: number,
    stateLen: number,
    cmdPtr: number,
    cmdLen: number,
    envPtr: number,
    envLen: number,
  ) => bigint;
  readonly arbiter_step: (
    statePtr: number,
    stateLen: number,
    cmdPtr: number,
    cmdLen: number,
    envPtr: number,
    envLen: number,
  ) => bigint;
  readonly arbiter_snapshot_summary: (statePtr: number, stateLen: number) => bigint;
  readonly arbiter_orientation: (statePtr: number, stateLen: number) => bigint;
  readonly arbiter_state_digest: (statePtr: number, stateLen: number) => bigint;
}

export interface ArbiterKernelBinding {
  validateTopologyRaw(topologyJson: string): string;
  initialStateRaw(topologyJson: string): string;
  decideRaw(stateJson: string, commandJson: string, envJson: string): string;
  stepRaw(stateJson: string, commandJson: string, envJson: string): string;
  snapshotSummaryRaw(stateJson: string): string;
  orientationRaw(stateJson: string): string;
  stateDigestRaw(stateJson: string): string;
}

/**
 * Thin linear-memory C ABI marshaler for `arbiter_wasm.wasm`,
 * matching `wasm/arbiter.mjs` with zero domain logic.
 */
async function instantiateArbiterAbi(
  source: BufferSource | WebAssembly.Module,
): Promise<ArbiterKernelBinding> {
  const instance =
    source instanceof WebAssembly.Module
      ? await WebAssembly.instantiate(source, {})
      : (await WebAssembly.instantiate(source, {})).instance;
  const exports = instance.exports as ArbiterAbiExports;
  const bridge = new WasmLinearMemoryBridge(
    {
      memory: exports.memory,
      alloc: exports.arbiter_alloc,
      dealloc: exports.arbiter_dealloc,
    },
    "arbiter",
  );

  return {
    validateTopologyRaw: (topologyJson) =>
      bridge.withUtf8Input(topologyJson, (ptr, len) =>
        bridge.readPackedU64(exports.arbiter_validate_topology(ptr, len)),
      ),
    initialStateRaw: (topologyJson) =>
      bridge.withUtf8Input(topologyJson, (ptr, len) =>
        bridge.readPackedU64(exports.arbiter_initial_state(ptr, len)),
      ),
    decideRaw: (stateJson, commandJson, envJson) =>
      bridge.withUtf8Input(stateJson, (sPtr, sLen) =>
        bridge.withUtf8Input(commandJson, (cPtr, cLen) =>
          bridge.withUtf8Input(envJson, (ePtr, eLen) =>
            bridge.readPackedU64(exports.arbiter_decide(sPtr, sLen, cPtr, cLen, ePtr, eLen)),
          ),
        ),
      ),
    stepRaw: (stateJson, commandJson, envJson) =>
      bridge.withUtf8Input(stateJson, (sPtr, sLen) =>
        bridge.withUtf8Input(commandJson, (cPtr, cLen) =>
          bridge.withUtf8Input(envJson, (ePtr, eLen) =>
            bridge.readPackedU64(exports.arbiter_step(sPtr, sLen, cPtr, cLen, ePtr, eLen)),
          ),
        ),
      ),
    snapshotSummaryRaw: (stateJson) =>
      bridge.withUtf8Input(stateJson, (ptr, len) =>
        bridge.readPackedU64(exports.arbiter_snapshot_summary(ptr, len)),
      ),
    orientationRaw: (stateJson) =>
      bridge.withUtf8Input(stateJson, (ptr, len) =>
        bridge.readPackedU64(exports.arbiter_orientation(ptr, len)),
      ),
    stateDigestRaw: (stateJson) =>
      bridge.withUtf8Input(stateJson, (ptr, len) =>
        bridge.readPackedU64(exports.arbiter_state_digest(ptr, len)),
      ),
  };
}

/** Resolves the bundled `./wasm/arbiter_wasm.wasm` artifact or explicit env/dev override. */
export function resolveWasmBundle(options: WasmBundleOptions = {}): {
  readonly wasmPath: string | undefined;
  readonly wasmBytes: BufferSource | WebAssembly.Module | undefined;
} {
  const resolved = resolveKitWasmBundle({
    filename: "arbiter_wasm.wasm",
    envPrefix: "ARBITER_WASM",
    options,
  });
  if (resolved.wasmPath !== undefined && !existsSync(resolved.wasmPath)) {
    const siblingDevWasm = resolve(
      "..",
      "arbiter",
      "target",
      "wasm32-unknown-unknown",
      "release",
      "arbiter_wasm.wasm",
    );
    if (existsSync(siblingDevWasm)) {
      return { wasmPath: siblingDevWasm, wasmBytes: undefined };
    }
  }
  return resolved;
}

export async function loadKernelBinding(options: WasmBundleOptions): Promise<ArbiterKernelBinding> {
  const source = await loadWasmSource({
    filename: "arbiter_wasm.wasm",
    envPrefix: "ARBITER_WASM",
    options,
    installHint:
      "Ensure ./wasm/arbiter_wasm.wasm is present or set ARBITER_WASM_DIR / ARBITER_WASM_PATH.",
  });
  return instantiateArbiterAbi(source);
}
