import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { invalid } from "@earendil-works/pi-roam/v1";
import type {
  BoardEntryView,
  BoardSignalKind,
  BoardSubscriptionView,
  BudgetPoolView,
  ChannelDepthView,
  ClaimedWorkNodeView,
  CommandLogSchema,
  CompactionActionInput,
  CompactionBootstrap,
  KernelEnv,
  KernelJsonObject,
  LedgerCounts,
  LockLeaseView,
  PendingRequestRecord,
  PolishStatus,
  PromotionCandidateView,
  ReasoningStage,
  RunSummary,
} from "./contract.ts";
import { messages } from "./messages.ts";

/** Options for resolving the `arbiter-wasm` bundle without checking `.wasm` into git (`req:plugin.nix_wasm_injection`). */
export interface WasmBundleOptions {
  readonly wasmBytes?: BufferSource | WebAssembly.Module;
  readonly wasmPath?: string;
  readonly wasmDir?: string;
}

interface RawValidationEnvelope {
  readonly status: "valid" | "parse_error" | "invalid";
  readonly name?: string;
  readonly operators?: number;
  readonly channels?: number;
  readonly work_nodes?: number;
  readonly message?: string;
  readonly errors?: readonly KernelJsonObject[];
}

interface RawInitEnvelope {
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

interface RawStateProjection {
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

interface RawSnapshotEnvelope {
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

interface RawDigestEnvelope {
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

interface ArbiterKernelBinding {
  validateTopologyRaw(topologyJson: string): string;
  initialStateRaw(topologyJson: string): string;
  decideRaw(stateJson: string, commandJson: string, envJson: string): string;
  stepRaw(stateJson: string, commandJson: string, envJson: string): string;
  snapshotSummaryRaw(stateJson: string): string;
  orientationRaw(stateJson: string): string;
  stateDigestRaw(stateJson: string): string;
}

export interface InitializedTopology {
  readonly topologyJson: string;
  readonly topologyName: string;
  readonly schemaVersion: number;
  readonly stateJson: string;
  readonly stage: ReasoningStage;
  readonly doctrineRev: number;
  readonly clock: number;
  readonly stateDigest: string;
  readonly summary: RunSummary;
}

export interface EvaluatedTransition {
  readonly status: "ok" | "rejected";
  readonly stateJson: string;
  readonly output?: RawDecisionOutput;
  readonly rejection?: KernelJsonObject;
  readonly stage: ReasoningStage;
  readonly doctrineRev: number;
  readonly clock: number;
  readonly stateDigest: string;
  readonly summary: RunSummary;
}

const GOVERNANCE_COMMANDS = new Set([
  "set_stage",
  "apply_patch",
  "mark_work_graph_polished",
  "record_habit_evaluation",
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function defaultPluginWasmPath(): string {
  try {
    return pluginFile("wasm/arbiter_wasm.wasm");
  } catch {
    return resolve("wasm", "arbiter_wasm.wasm");
  }
}

/**
 * Vendored zero-dependency linear-memory C ABI marshaler for `arbiter_wasm.wasm`,
 * matching `igouss/arbiter/bindings/ts/arbiter.mjs` verbatim with zero domain logic.
 */
async function instantiateArbiterAbi(
  source: BufferSource | WebAssembly.Module,
): Promise<ArbiterKernelBinding> {
  const instance =
    source instanceof WebAssembly.Module
      ? await WebAssembly.instantiate(source, {})
      : (await WebAssembly.instantiate(source, {})).instance;
  const exports = instance.exports as ArbiterAbiExports;

  const withInput = (text: string, fn: (ptr: number, len: number) => string): string => {
    const bytes = encoder.encode(text);
    const len = bytes.byteLength;
    const ptr = exports.arbiter_alloc(len);
    if (len > 0 && ptr === 0) {
      throw new RangeError(`arbiter_alloc(${len}) returned null`);
    }
    if (len > 0) {
      new Uint8Array(exports.memory.buffer, ptr, len).set(bytes);
    }
    try {
      return fn(ptr, len);
    } finally {
      if (len > 0) {
        exports.arbiter_dealloc(ptr, len);
      }
    }
  };

  const readPacked = (packed: bigint): string => {
    const unsigned = BigInt.asUintN(64, packed);
    const outPtr = Number(unsigned >> 32n);
    const outLen = Number(unsigned & 0xffff_ffffn);
    if (outLen === 0) {
      return "";
    }
    if (outPtr === 0) {
      throw new RangeError("arbiter WASM call returned null output buffer");
    }
    try {
      return decoder.decode(new Uint8Array(exports.memory.buffer, outPtr, outLen));
    } finally {
      exports.arbiter_dealloc(outPtr, outLen);
    }
  };

  return {
    validateTopologyRaw: (topologyJson) =>
      withInput(topologyJson, (ptr, len) =>
        readPacked(exports.arbiter_validate_topology(ptr, len)),
      ),
    initialStateRaw: (topologyJson) =>
      withInput(topologyJson, (ptr, len) => readPacked(exports.arbiter_initial_state(ptr, len))),
    decideRaw: (stateJson, commandJson, envJson) =>
      withInput(stateJson, (sPtr, sLen) =>
        withInput(commandJson, (cPtr, cLen) =>
          withInput(envJson, (ePtr, eLen) =>
            readPacked(exports.arbiter_decide(sPtr, sLen, cPtr, cLen, ePtr, eLen)),
          ),
        ),
      ),
    stepRaw: (stateJson, commandJson, envJson) =>
      withInput(stateJson, (sPtr, sLen) =>
        withInput(commandJson, (cPtr, cLen) =>
          withInput(envJson, (ePtr, eLen) =>
            readPacked(exports.arbiter_step(sPtr, sLen, cPtr, cLen, ePtr, eLen)),
          ),
        ),
      ),
    snapshotSummaryRaw: (stateJson) =>
      withInput(stateJson, (ptr, len) => readPacked(exports.arbiter_snapshot_summary(ptr, len))),
    orientationRaw: (stateJson) =>
      withInput(stateJson, (ptr, len) => readPacked(exports.arbiter_orientation(ptr, len))),
    stateDigestRaw: (stateJson) =>
      withInput(stateJson, (ptr, len) => readPacked(exports.arbiter_state_digest(ptr, len))),
  };
}

/** Resolves the local/Nix-injected `arbiter_wasm.wasm` bundle path without checked-in binaries. */
export function resolveWasmBundle(options: WasmBundleOptions = {}): {
  readonly wasmPath: string | undefined;
  readonly wasmBytes: BufferSource | WebAssembly.Module | undefined;
} {
  if (options.wasmBytes !== undefined) {
    return { wasmPath: undefined, wasmBytes: options.wasmBytes };
  }
  if (options.wasmDir !== undefined && options.wasmDir.length > 0) {
    return { wasmPath: join(options.wasmDir, "arbiter_wasm.wasm"), wasmBytes: undefined };
  }
  if (options.wasmPath !== undefined && options.wasmPath.length > 0) {
    return { wasmPath: options.wasmPath, wasmBytes: undefined };
  }
  const envDir = process.env.ARBITER_WASM_DIR;
  if (envDir !== undefined && envDir.length > 0) {
    return { wasmPath: join(envDir, "arbiter_wasm.wasm"), wasmBytes: undefined };
  }
  const envPath = process.env.ARBITER_WASM_PATH;
  if (envPath !== undefined && envPath.length > 0) {
    return { wasmPath: envPath, wasmBytes: undefined };
  }
  const bundled = defaultPluginWasmPath();
  if (existsSync(bundled)) {
    return { wasmPath: bundled, wasmBytes: undefined };
  }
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
  return { wasmPath: bundled, wasmBytes: undefined };
}

async function loadKernelBinding(options: WasmBundleOptions): Promise<ArbiterKernelBinding> {
  const resolved = resolveWasmBundle(options);
  let source = resolved.wasmBytes;
  if (source === undefined) {
    if (resolved.wasmPath === undefined || !existsSync(resolved.wasmPath)) {
      throw new Error(
        `arbiter: arbiter_wasm.wasm not found (checked ${resolved.wasmPath ?? "unspecified"}). ` +
          "Set ARBITER_WASM_DIR / ARBITER_WASM_PATH or populate ./wasm/ via devboxPkgs.arbiter-wasm.",
      );
    }
    const raw = await readFile(resolved.wasmPath);
    source = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  }
  return instantiateArbiterAbi(source);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNonNegInt(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.trunc(value))
    : fallback;
}

/** Parses a raw command argument (object or JSON string) into a canonical command object. */
export function parseCommandInput(command: KernelJsonObject | string): KernelJsonObject {
  if (typeof command === "string") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(command);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw invalid("args", `arbiter: invalid command JSON: ${detail}`, {
        message: messages.message("invalidCommand"),
      });
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw invalid("args", "arbiter: command JSON must decode to an object", {
        message: messages.message("invalidCommand"),
      });
    }
    return parsed as KernelJsonObject;
  }
  return structuredClone(command);
}

/** Checks whether a canonical command requires the `govern` RBAC tick (`req:plugin.rbac_tick_separation`). */
export function isGovernanceCommand(command: Record<string, unknown>): boolean {
  return typeof command.cmd === "string" && GOVERNANCE_COMMANDS.has(command.cmd);
}

/** Resolves the next monotonic logical clock tick matching `arbiter-cli`'s `mcp.rs`. */
export function resolveNextEnv(
  currentClock: number,
  commandLog: CommandLogSchema,
  explicitEnv?: KernelEnv,
): KernelEnv {
  if (explicitEnv !== undefined) {
    return { now: explicitEnv.now };
  }
  let maxLogged = 0;
  for (const entry of commandLog.entries) {
    if (entry.env.now > maxLogged) {
      maxLogged = entry.env.now;
    }
  }
  return { now: Math.max(currentClock, maxLogged) + 1 };
}

function mapLocks(raw: RawStateProjection["locks"]): LockLeaseView[] {
  return raw.map((lock) => ({
    scope: lock.scope,
    owner: lock.owner,
    workNodeId: lock.work_node_id,
    expiresAt: asNonNegInt(lock.expires_at, 0),
    reason: lock.reason,
  }));
}

function mapChannels(raw: RawStateProjection["channels"]): ChannelDepthView[] {
  return raw.map((ch) => ({
    id: ch.id,
    from: ch.from,
    to: ch.to,
    itemKind: ch.item_kind,
    depth: asNonNegInt(ch.depth, 0),
    capacity: Math.max(1, asNonNegInt(ch.capacity, 1)),
  }));
}

function mapBudgets(raw: RawStateProjection["budgets"]): BudgetPoolView[] {
  return raw.map((pool) => ({
    id: pool.id,
    spendLimit: asNonNegInt(pool.spend_limit, 0),
    burstReserve: asNonNegInt(pool.burst_reserve, 0),
    activeUsage: asNonNegInt(pool.active_usage, 0),
    reservedInflight: asNonNegInt(pool.reserved_inflight, 0),
    breaker: pool.breaker === "open" ? "open" : "closed",
    cooldownUntil: pool.cooldown_until === null ? null : asNonNegInt(pool.cooldown_until, 0),
  }));
}

function mapBoardEntries(raw: RawStateProjection["recent_board_entries"]): BoardEntryView[] {
  return raw.map((entry) => ({
    boardId: entry.board_id,
    entryId: entry.entry_id,
    author: entry.author,
    topic: entry.topic,
    signalKind: entry.signal_kind ?? null,
    mentions: [...entry.mentions],
    ritualTag: entry.ritual_tag,
    bodyRef: entry.body_ref,
    postedAt: asNonNegInt(entry.posted_at, 0),
    wokenSubscribers: [...entry.woken_subscribers],
    shedSubscribers: [...(entry.shed_subscribers ?? [])],
  }));
}

function mapBoardSubscriptions(
  raw: RawStateProjection["board_subscriptions"],
): BoardSubscriptionView[] {
  return raw.map((sub) => ({
    boardId: sub.board_id,
    subscriberId: sub.subscriber_id,
    topics: [...sub.topics],
  }));
}

function mapClaimedWorkNodes(raw: RawStateProjection["claimed_work_nodes"]): ClaimedWorkNodeView[] {
  return raw.map((node) => ({
    nodeId: node.node_id,
    agentId: node.agent_id,
    lockScope: node.lock_scope,
    testObligations: [...node.test_obligations],
    contextDigest: node.context_digest,
    checkpointNotes: [...node.checkpoint_notes],
  }));
}

function mapPromotionCandidates(
  raw: RawStateProjection["promotion_candidates"],
): PromotionCandidateView[] {
  return raw.map((cand) => ({
    pattern: cand.pattern,
    verifiedTraces: asNonNegInt(cand.verified_traces, 0),
    ritualHits: asNonNegInt(cand.ritual_hits, 0),
    lifecycleState: cand.lifecycle_state,
  }));
}

function projectSummary(snapshot: RawSnapshotEnvelope): {
  readonly stage: ReasoningStage;
  readonly doctrineRev: number;
  readonly clock: number;
  readonly summary: RunSummary;
} {
  if (snapshot.status !== "ok") {
    throw new Error(`arbiter: snapshot_summary failed: ${snapshot.message ?? "parse_error"}`);
  }
  const projection = snapshot.projection;
  if (projection === undefined) {
    throw new Error(
      "arbiter: snapshot_summary response missing v2 projection (rebuild arbiter_wasm.wasm)",
    );
  }
  const stage: ReasoningStage = snapshot.stage ?? "plan_space";
  const clock = asNonNegInt(snapshot.clock, 0);
  const doctrineRev = asNonNegInt(snapshot.doctrine_rev, 1);

  return {
    stage,
    doctrineRev,
    clock,
    summary: {
      inflightJobs: asNonNegInt(snapshot.inflight_jobs, 0),
      activeLocks: asNonNegInt(snapshot.active_locks, 0),
      readyWorkNodes: asNonNegInt(snapshot.ready_work_nodes, 0),
      boardEntries: asNonNegInt(snapshot.board_entries, 0),
      promotedHabits: asNonNegInt(snapshot.promoted_habits, 0),
      channelDepths: snapshot.channel_depths ?? {},
      ledger: snapshot.ledger ?? {
        total_ingested: 0,
        in_channels: 0,
        in_operators: 0,
        delivered: 0,
        rejected_at_ingress: 0,
        quarantined: 0,
      },
      polish: projection.polish === "polished" ? "polished" : "draft",
      locks: mapLocks(projection.locks),
      channels: mapChannels(projection.channels),
      budgets: mapBudgets(projection.budgets),
      boardIds: [...projection.board_ids],
      recentBoardEntries: mapBoardEntries(projection.recent_board_entries),
      boardSubscriptions: mapBoardSubscriptions(projection.board_subscriptions),
      claimedWorkNodes: mapClaimedWorkNodes(projection.claimed_work_nodes),
      promotionCandidates: mapPromotionCandidates(projection.promotion_candidates),
    },
  };
}

/** Builds a deterministic tracking ID for an outbound kernel `Request`. */
export function requestIdFor(request: Record<string, unknown>, tick: number): string {
  const kind = asString(request.request, "unknown");
  switch (kind) {
    case "run_fast":
    case "run_agent":
    case "run_verify_gate":
      return asString(request.job_id, `${kind}:${tick}`);
    case "wake_subscriber":
      return `wake:${asString(request.board_id)}:${asString(request.entry_id)}:${asString(request.subscriber_id)}`;
    case "reload_doctrine":
      return `doctrine:${asString(request.agent_id)}:${asNonNegInt(request.doctrine_rev, 0)}:${tick}`;
    case "mine_rituals":
      return `ritual:${asString(request.operator_id)}:${asString(request.pattern)}:${tick}`;
    case "synthesize_fast_op":
      return `synth:${asString(request.operator_id)}:${asString(request.pattern)}:${tick}`;
    default:
      return `${kind}:${tick}`;
  }
}

function isResolvedByCommand(
  pending: PendingRequestRecord,
  command: Record<string, unknown>,
): boolean {
  const cmd = asString(command.cmd);
  if (cmd === "complete") {
    return pending.id === asString(command.job_id);
  }
  if (cmd === "confirm_doctrine_reload" && pending.requestKind === "reload_doctrine") {
    const req = pending.request;
    return (
      asString(req.agent_id) === asString(command.agent_id) &&
      asNonNegInt(req.doctrine_rev, -1) === asNonNegInt(command.doctrine_rev, -2)
    );
  }
  if (cmd === "record_habit_evaluation" && pending.requestKind === "synthesize_fast_op") {
    return asString(pending.request.pattern) === asString(command.pattern);
  }
  if (cmd === "apply_patch") {
    const op = asRecord(command.op);
    if (op.patch === "promote_habit") {
      return (
        (pending.requestKind === "mine_rituals" || pending.requestKind === "synthesize_fast_op") &&
        asString(pending.request.pattern) === asString(op.pattern)
      );
    }
  }
  return false;
}

/** Projects the updated `pendingRequests` queue after an applied kernel transition. */
export function updatePendingRequests(
  previous: readonly PendingRequestRecord[],
  command: Record<string, unknown>,
  status: "ok" | "rejected",
  output: RawDecisionOutput | undefined,
  tick: number,
): {
  readonly items: PendingRequestRecord[];
  readonly added: PendingRequestRecord[];
} {
  if (status !== "ok" || output === undefined) {
    return { items: [...previous], added: [] };
  }

  const kept = previous.filter((item) => !isResolvedByCommand(item, command));
  const existingIds = new Set(kept.map((item) => item.id));
  const added: PendingRequestRecord[] = [];
  for (const req of output.requests) {
    const id = requestIdFor(req, tick);
    if (existingIds.has(id)) {
      continue;
    }
    const record: PendingRequestRecord = {
      id,
      requestKind: asString(req.request, "unknown"),
      emittedAtTick: tick,
      request: structuredClone(req),
      dispatchStatus: "pending",
      lastError: null,
    };
    kept.push(record);
    added.push(record);
    existingIds.add(id);
  }

  return { items: kept, added };
}

/** Builds the clean-window bootstrap payload from the WASM-emitted `RunSummary` (`req:plugin.checkpoint_and_rotate_hook`). */
export function extractCompactionBootstrap(
  doctrineRev: number,
  summary: RunSummary,
  agentId: string,
  action: CompactionActionInput,
  doctrineText: string | null,
  notes: readonly string[],
): CompactionBootstrap {
  const targetAgentId =
    action.action === "checkpoint_and_rotate" ? action.replacementAgentId : agentId;

  const targetWorkNodes = summary.claimedWorkNodes
    .filter((node) => node.agentId === targetAgentId)
    .map((node) => ({
      nodeId: node.nodeId,
      lockScope: node.lockScope,
      testObligations: [...node.testObligations],
      contextDigest: node.contextDigest,
      checkpointNotes: [...node.checkpointNotes, ...notes],
    }));

  const boardId = action.action === "checkpoint_and_rotate" ? (action.boardId ?? null) : null;
  const boardContext =
    boardId === null
      ? summary.recentBoardEntries.slice(0, 10)
      : summary.recentBoardEntries.filter((entry) => entry.boardId === boardId).slice(0, 10);

  return {
    doctrineRev,
    doctrineText,
    targetAgentId,
    workNode: targetWorkNodes[0] ?? null,
    handedOffWorkNodes: targetWorkNodes.map((n) => n.nodeId),
    checkpointNotes: [...notes],
    boardContext,
  };
}

function skipJsonString(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') {
      return i;
    }
    i += 1;
  }
  return text.length;
}

function scanBalancedObject(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      i = skipJsonString(text, i);
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/** Extracts the raw state JSON value string without mutating key ordering. */
function extractJsonField(envelopeRaw: string, key: string): string | undefined {
  const token = `"${key}":`;
  const startKey = envelopeRaw.indexOf(token);
  if (startKey === -1) {
    return undefined;
  }
  let idx = startKey + token.length;
  while (idx < envelopeRaw.length && envelopeRaw[idx] === " ") {
    idx += 1;
  }
  if (envelopeRaw[idx] !== "{") {
    return undefined;
  }
  const end = scanBalancedObject(envelopeRaw, idx);
  return end === -1 ? undefined : envelopeRaw.slice(idx, end + 1);
}

/** Server-side singleton host wrapping `arbiter_wasm.wasm` with per-`runId` FIFO serialization. */
export class WasmKernelHost {
  readonly #options: WasmBundleOptions;
  readonly #queues = new Map<string, Promise<unknown>>();
  #bindingPromise: Promise<ArbiterKernelBinding> | undefined;

  constructor(options: WasmBundleOptions = {}) {
    this.#options = options;
  }

  /** Serializes async read -> WASM step -> write operations per `runId` (`inv:plugin.serialized_mutations_per_run`). */
  enqueueRun<T>(runId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(runId) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.#queues.set(runId, tail);
    tail.finally(() => {
      if (this.#queues.get(runId) === tail) {
        this.#queues.delete(runId);
      }
    });
    return run;
  }

  #binding(): Promise<ArbiterKernelBinding> {
    if (this.#bindingPromise === undefined) {
      this.#bindingPromise = loadKernelBinding(this.#options).catch((error: unknown) => {
        this.#bindingPromise = undefined;
        throw error;
      });
    }
    return this.#bindingPromise;
  }

  async initializeTopology(topologyJson: string): Promise<InitializedTopology> {
    const binding = await this.#binding();
    const validation = JSON.parse(
      binding.validateTopologyRaw(topologyJson),
    ) as RawValidationEnvelope;
    if (validation.status === "parse_error") {
      throw invalid("args", `arbiter: parse_error: ${validation.message ?? "invalid JSON"}`, {
        message: messages.message("parseErrorTopology"),
      });
    }
    if (validation.status === "invalid") {
      const codes = (validation.errors ?? [])
        .map((err) => asString(err.code, "invalid"))
        .join(", ");
      throw invalid(
        "args",
        `arbiter: invalid topology (${codes}): ${JSON.stringify(validation.errors)}`,
        {
          message: messages.message("invalidTopology"),
        },
      );
    }

    const initRaw = binding.initialStateRaw(topologyJson);
    const init = JSON.parse(initRaw) as RawInitEnvelope;
    if (init.status !== "ok" || init.state === undefined) {
      throw invalid("args", `arbiter: initial_state failed: ${initRaw}`, {
        message: messages.message("invalidTopology"),
      });
    }
    const stateJson = extractJsonField(initRaw, "state") ?? JSON.stringify(init.state);
    const snapshot = JSON.parse(binding.snapshotSummaryRaw(stateJson)) as RawSnapshotEnvelope;
    const digest = JSON.parse(binding.stateDigestRaw(stateJson)) as RawDigestEnvelope;
    if (digest.status !== "ok" || digest.state_digest === undefined) {
      throw new Error(`arbiter: state_digest failed: ${digest.message ?? "parse_error"}`);
    }

    const projected = projectSummary(snapshot);
    const parsedTopology = asRecord(JSON.parse(topologyJson));
    return {
      topologyJson,
      topologyName: validation.name ?? asString(parsedTopology.name, "arbiter-run"),
      schemaVersion: Math.max(1, asNonNegInt(parsedTopology.schema_version, 2)),
      stateJson,
      stage: projected.stage,
      doctrineRev: projected.doctrineRev,
      clock: projected.clock,
      stateDigest: digest.state_digest,
      summary: projected.summary,
    };
  }

  async decide(
    stateJson: string,
    command: Record<string, unknown>,
    env: KernelEnv,
  ): Promise<EvaluatedTransition> {
    const binding = await this.#binding();
    const raw = binding.decideRaw(stateJson, JSON.stringify(command), JSON.stringify(env));
    return this.#finishTransition(binding, stateJson, raw);
  }

  async step(
    stateJson: string,
    command: Record<string, unknown>,
    env: KernelEnv,
  ): Promise<EvaluatedTransition> {
    const binding = await this.#binding();
    const raw = binding.stepRaw(stateJson, JSON.stringify(command), JSON.stringify(env));
    return this.#finishTransition(binding, stateJson, raw);
  }

  #finishTransition(
    binding: ArbiterKernelBinding,
    previousStateJson: string,
    envelopeRaw: string,
  ): EvaluatedTransition {
    const parsed = JSON.parse(envelopeRaw) as RawStepEnvelope;
    if (parsed.status === "parse_error") {
      throw invalid("args", `arbiter: command parse_error: ${parsed.message}`, {
        message: messages.message("invalidCommand"),
      });
    }

    const nextStateJson =
      parsed.status === "ok"
        ? (extractJsonField(envelopeRaw, "state") ?? JSON.stringify(parsed.state))
        : previousStateJson;
    const snapshot = JSON.parse(binding.snapshotSummaryRaw(nextStateJson)) as RawSnapshotEnvelope;
    const digest = JSON.parse(binding.stateDigestRaw(nextStateJson)) as RawDigestEnvelope;
    if (digest.status !== "ok" || digest.state_digest === undefined) {
      throw new Error(`arbiter: state_digest failed: ${digest.message ?? "parse_error"}`);
    }

    const projected = projectSummary(snapshot);
    if (parsed.status === "ok") {
      return {
        status: "ok",
        stateJson: nextStateJson,
        output: parsed.output,
        stage: projected.stage,
        doctrineRev: projected.doctrineRev,
        clock: projected.clock,
        stateDigest: digest.state_digest,
        summary: projected.summary,
      };
    }

    return {
      status: "rejected",
      stateJson: nextStateJson,
      rejection: parsed.rejection,
      stage: projected.stage,
      doctrineRev: projected.doctrineRev,
      clock: projected.clock,
      stateDigest: digest.state_digest,
      summary: projected.summary,
    };
  }
}
