export type ReasoningStage = "plan_space" | "work_graph_space" | "execution_space";

export type PolishStatus = "draft" | "polished";

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";

export type CoordinationStyle =
  | "fast_transform"
  | "dynamic_workflow"
  | "message_board_peer"
  | "adversarial_reviewer"
  | "memory_distiller";

export type BoardSignalKind =
  | "note"
  | "dead_end"
  | "interface_hazard"
  | "pre_verify_pitch"
  | "handoff"
  | "ritual_feedback";

export interface LedgerCounts {
  total_ingested: number;
  in_channels: number;
  in_operators: number;
  delivered: number;
  rejected_at_ingress: number;
  quarantined: number;
}

export interface ActiveLockView {
  scope: string;
  owner: string;
  work_node_id: string | null;
  expires_at: number;
  reason: string;
}

export interface ChannelDepthView {
  id: string;
  from: string;
  to: string;
  item_kind: string;
  depth: number;
  capacity: number;
}

export interface BudgetPoolView {
  id: string;
  spend_limit: number;
  burst_reserve: number;
  active_usage: number;
  reserved_inflight: number;
  breaker: "closed" | "open";
  cooldown_until: number | null;
}

export interface PromotionCandidateView {
  pattern: string;
  verified_traces: number;
  ritual_hits: number;
  lifecycle_state: string;
}

export interface BoardSubscriptionView {
  board_id: string;
  subscriber_id: string;
  topics: string[];
}

export interface ClaimedWorkNodeView {
  node_id: string;
  agent_id: string;
  lock_scope: string;
  test_obligations: string[];
  context_digest: string;
  checkpoint_notes: string[];
}

export interface BoardEntryView {
  board_id: string;
  entry_id: string;
  author: string;
  topic: string;
  signal_kind: BoardSignalKind | null;
  mentions: string[];
  ritual_tag: string | null;
  body_ref: string;
  posted_at: number;
  woken_subscribers: string[];
  shed_subscribers: string[];
}

export interface StateProjection {
  polish: PolishStatus;
  locks: ActiveLockView[];
  channels: ChannelDepthView[];
  budgets: BudgetPoolView[];
  board_ids: string[];
  recent_board_entries: BoardEntryView[];
  board_subscriptions: BoardSubscriptionView[];
  promotion_candidates: PromotionCandidateView[];
  claimed_work_nodes: ClaimedWorkNodeView[];
}

export interface OrientationSummary {
  clock: number;
  stage: ReasoningStage;
  polish: PolishStatus;
  doctrine_rev: number;
  ready_work_node_ids: string[];
  next_critical_work_node: string | null;
  active_locks: ActiveLockView[];
  recent_board_entries: BoardEntryView[];
}

export interface TopologyError {
  code: string;
  [key: string]: unknown;
}

export interface Rejection {
  code: string;
  [key: string]: unknown;
}

export interface DecisionOutput {
  facts: Array<Record<string, unknown>>;
  requests: Array<Record<string, unknown>>;
  reply: Record<string, unknown>;
}

export type ValidationEnvelope =
  | {
      status: "valid";
      name: string;
      operators: number;
      channels: number;
      work_nodes: number;
    }
  | { status: "parse_error"; message: string }
  | { status: "invalid"; errors: TopologyError[] };

export type InitEnvelope =
  | { status: "ok"; state: Record<string, unknown> }
  | { status: "parse_error"; message: string }
  | { status: "invalid"; errors: TopologyError[] };

export type StepEnvelope =
  | { status: "ok"; state: Record<string, unknown>; output: DecisionOutput }
  | { status: "parse_error"; message: string }
  | { status: "rejected"; rejection: Rejection };

export type SnapshotEnvelope =
  | {
      status: "ok";
      clock: number;
      stage: ReasoningStage;
      doctrine_rev: number;
      inflight_jobs: number;
      active_locks: number;
      ready_work_nodes: number;
      board_entries: number;
      promoted_habits: number;
      channel_depths: Record<string, number>;
      ledger: LedgerCounts;
      orientation: OrientationSummary;
      projection: StateProjection;
    }
  | { status: "parse_error"; message: string };

export type OrientationEnvelope =
  | ({ status: "ok" } & OrientationSummary)
  | { status: "parse_error"; message: string };

export type DigestEnvelope =
  | {
      status: "ok";
      state_digest: string;
      ledger: LedgerCounts;
    }
  | { status: "parse_error"; message: string };

export interface ArbiterExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  arbiter_alloc(len: number): number;
  arbiter_dealloc(ptr: number, len: number): void;
  arbiter_validate_topology(ptr: number, len: number): bigint;
  arbiter_initial_state(ptr: number, len: number): bigint;
  arbiter_decide(
    statePtr: number,
    stateLen: number,
    cmdPtr: number,
    cmdLen: number,
    envPtr: number,
    envLen: number,
  ): bigint;
  arbiter_step(
    statePtr: number,
    stateLen: number,
    cmdPtr: number,
    cmdLen: number,
    envPtr: number,
    envLen: number,
  ): bigint;
  arbiter_snapshot_summary(statePtr: number, stateLen: number): bigint;
  arbiter_orientation(statePtr: number, stateLen: number): bigint;
  arbiter_state_digest(statePtr: number, stateLen: number): bigint;
}

export interface ArbiterKernel {
  readonly exports: ArbiterExports;
  validateTopologyRaw(topologyJson: string): string;
  initialStateRaw(topologyJson: string): string;
  decideRaw(stateJson: string, commandJson: string, envJson: string): string;
  stepRaw(stateJson: string, commandJson: string, envJson: string): string;
  snapshotSummaryRaw(stateJson: string): string;
  orientationRaw(stateJson: string): string;
  stateDigestRaw(stateJson: string): string;
  validateTopology(topology: string | Record<string, unknown>): ValidationEnvelope;
  initialState(topology: string | Record<string, unknown>): InitEnvelope;
  decide(
    state: string | Record<string, unknown>,
    command: string | Record<string, unknown>,
    env: string | { now: number },
  ): StepEnvelope;
  step(
    state: string | Record<string, unknown>,
    command: string | Record<string, unknown>,
    env: string | { now: number },
  ): StepEnvelope;
  snapshotSummary(state: string | Record<string, unknown>): SnapshotEnvelope;
  orientation(state: string | Record<string, unknown>): OrientationEnvelope;
  stateDigest(state: string | Record<string, unknown>): DigestEnvelope;
}

export function instantiateArbiter(
  source: BufferSource | WebAssembly.Module | Response | Promise<Response>,
): Promise<ArbiterKernel>;
