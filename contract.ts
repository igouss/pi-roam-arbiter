import {
  admin,
  arr,
  bool,
  editor,
  type IdOf,
  int,
  type JsonValue,
  lit,
  map,
  method,
  nul,
  obj,
  oneOf,
  opt,
  Problem,
  participant,
  SessionId,
  type Static,
  str,
  union,
  unknown,
  unsafe,
  viewer,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ModelChoice, switchesValue, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { arbiterPlugin } from "./plugin.ts";

/** Strict-JSON object payload used for opaque kernel IR, commands, facts, requests, and rejections. */
export type KernelJsonObject = { [key: string]: JsonValue };
export const JsonRecord = unsafe<KernelJsonObject>(map(unknown()));

/** Status view token for `igouss.arbiter.run`. */
export const ArbiterRunView = arbiterPlugin.view("status");

/** Three Reasoning Spaces stage names emitted by `arbiter_wasm.wasm`. */
export const ReasoningStage = oneOf("plan_space", "work_graph_space", "execution_space");
export type ReasoningStage = Static<typeof ReasoningStage>;

/** Work graph polish status projected from `StateProjection.polish`. */
export const PolishStatus = oneOf("draft", "polished");
export type PolishStatus = Static<typeof PolishStatus>;

/** Structured fail-fast signal kind attached to a `Board` entry. */
export const BoardSignalKind = oneOf(
  "note",
  "dead_end",
  "interface_hazard",
  "pre_verify_pitch",
  "handoff",
  "ritual_feedback",
);
export type BoardSignalKind = Static<typeof BoardSignalKind>;

/** Typed failure classification returned to `Command::Complete`. */
export const FailureClass = oneOf("transient", "permanent", "refused");
export type FailureClass = Static<typeof FailureClass>;

/** Explicit logical clock environment passed to `decide` and `step`. */
export const KernelEnv = obj({
  now: int({ min: 0 }),
});
export type KernelEnv = Static<typeof KernelEnv>;

/** Conservation ledger counts returned by `arbiter_wasm.wasm`. */
export const LedgerCounts = obj({
  total_ingested: int({ min: 0 }),
  in_channels: int({ min: 0 }),
  in_operators: int({ min: 0 }),
  delivered: int({ min: 0 }),
  rejected_at_ingress: int({ min: 0 }),
  quarantined: int({ min: 0 }),
});
export type LedgerCounts = Static<typeof LedgerCounts>;

/** Active exclusive TTL-scoped write lease projected from `StateProjection.locks`. */
export const LockLeaseView = obj({
  scope: str(),
  owner: str(),
  workNodeId: union([str(), nul()]),
  expiresAt: int({ min: 0 }),
  reason: str(),
});
export type LockLeaseView = Static<typeof LockLeaseView>;

/** Bounded channel depth projected from `StateProjection.channels`. */
export const ChannelDepthView = obj({
  id: str(),
  from: str(),
  to: str(),
  itemKind: str(),
  depth: int({ min: 0 }),
  capacity: int({ min: 1 }),
});
export type ChannelDepthView = Static<typeof ChannelDepthView>;

/** Budget pool utilization and hysteresis breaker state projected from `StateProjection.budgets`. */
export const BudgetPoolView = obj({
  id: str(),
  spendLimit: int({ min: 0 }),
  burstReserve: int({ min: 0 }),
  activeUsage: int({ min: 0 }),
  reservedInflight: int({ min: 0 }),
  breaker: oneOf("closed", "open"),
  cooldownUntil: union([int({ min: 0 }), nul()]),
});
export type BudgetPoolView = Static<typeof BudgetPoolView>;

/** Append-only board entry projected from `StateProjection.recent_board_entries`. */
export const BoardEntryView = obj({
  boardId: str(),
  entryId: str(),
  author: str(),
  topic: str(),
  signalKind: union([BoardSignalKind, nul()]),
  mentions: arr(str()),
  ritualTag: union([str(), nul()]),
  bodyRef: str(),
  postedAt: int({ min: 0 }),
  wokenSubscribers: arr(str()),
  shedSubscribers: arr(str()),
});
export type BoardEntryView = Static<typeof BoardEntryView>;

/** Active topic subscription projected from `StateProjection.board_subscriptions`. */
export const BoardSubscriptionView = obj({
  boardId: str(),
  subscriberId: str(),
  topics: arr(str()),
});
export type BoardSubscriptionView = Static<typeof BoardSubscriptionView>;

/** Claimed WorkGraph node projected from `StateProjection.claimed_work_nodes`. */
export const ClaimedWorkNodeView = obj({
  nodeId: str(),
  agentId: str(),
  lockScope: str(),
  testObligations: arr(str()),
  contextDigest: str(),
  checkpointNotes: arr(str()),
});
export type ClaimedWorkNodeView = Static<typeof ClaimedWorkNodeView>;

/** Habit distillation candidate projected from `StateProjection.promotion_candidates`. */
export const PromotionCandidateView = obj({
  pattern: str(),
  verifiedTraces: int({ min: 0 }),
  ritualHits: int({ min: 0 }),
  lifecycleState: str(),
});
export type PromotionCandidateView = Static<typeof PromotionCandidateView>;

/** Read-only summary snapshot projected from `arbiter_wasm.wasm`. */
export const RunSummary = obj({
  inflightJobs: int({ min: 0 }),
  activeLocks: int({ min: 0 }),
  readyWorkNodes: int({ min: 0 }),
  boardEntries: int({ min: 0 }),
  promotedHabits: int({ min: 0 }),
  channelDepths: map(int({ min: 0 })),
  ledger: LedgerCounts,
  polish: PolishStatus,
  locks: arr(LockLeaseView),
  channels: arr(ChannelDepthView),
  budgets: arr(BudgetPoolView),
  boardIds: arr(str()),
  recentBoardEntries: arr(BoardEntryView),
  boardSubscriptions: arr(BoardSubscriptionView),
  claimedWorkNodes: arr(ClaimedWorkNodeView),
  promotionCandidates: arr(PromotionCandidateView),
});
export type RunSummary = Static<typeof RunSummary>;

/** Dispatch state of an outbound kernel `Request`. */
export const PendingDispatchStatus = oneOf("pending", "dispatched", "failed");
export type PendingDispatchStatus = Static<typeof PendingDispatchStatus>;

/** Tracked outbound kernel `Request` awaiting host dispatch or `complete`. */
export const PendingRequestRecord = obj({
  id: str(),
  requestKind: str(),
  emittedAtTick: int({ min: 0 }),
  request: JsonRecord,
  dispatchStatus: PendingDispatchStatus,
  lastError: union([str(), nul()]),
});
export type PendingRequestRecord = Static<typeof PendingRequestRecord>;

/** Externalized clean-window handoff record stored by `handleCompaction`. */
export const CheckpointRecord = obj({
  agentId: str(),
  replacementAgentId: str(),
  noteRef: str(),
  notes: str(),
  doctrineRev: int({ min: 0 }),
  workNodes: arr(str()),
  boardId: union([str(), nul()]),
  recordedAtTick: int({ min: 0 }),
});
export type CheckpointRecord = Static<typeof CheckpointRecord>;

/** Mapping from abstract `CapabilityProfile` IDs to concrete Pi Roam `ModelChoice` bindings. */
export const ProfileModelMap = map(ModelChoice);
export type ProfileModelMap = Static<typeof ProfileModelMap>;

/** Mapping from Arbiter logical peer/operator IDs to live Pi Roam `SessionId`s. */
export const PeerBindingsMap = map(SessionId);
export type PeerBindingsMap = Static<typeof PeerBindingsMap>;

/** Per-run host dispatch configuration. */
export const RunConfig = obj({
  verifyMachine: union([MachineId, nul()]),
  allowLocalVerify: bool(),
  autoDispatchAgents: bool(),
  doctrineText: union([str(), nul()]),
  profileModels: ProfileModelMap,
});
export type RunConfig = Static<typeof RunConfig>;

/** Creation input for an `ArbiterRun` thing (canonical JSON IR only). */
export const ArbiterRunInput = obj({
  topologyJson: str({ min: 1, max: 524_288 }),
  verifyMachine: opt(union([MachineId, nul()])),
  allowLocalVerify: opt(bool()),
  autoDispatchAgents: opt(bool()),
  doctrineText: opt(union([str(), nul()])),
  profileModels: opt(ProfileModelMap),
});
export type ArbiterRunInput = Static<typeof ArbiterRunInput>;

/** Pure decision output returned by `arbiter_wasm.wasm`. */
export const DecisionOutputSchema = obj({
  facts: arr(JsonRecord),
  requests: arr(JsonRecord),
  reply: JsonRecord,
});
export type DecisionOutputSchema = Static<typeof DecisionOutputSchema>;

/** Uniform return shape for `decide`, `step`, and command wrappers. */
export const StepMethodResult = union([
  obj({
    status: lit("ok"),
    env: KernelEnv,
    output: DecisionOutputSchema,
    stateDigest: str(),
    summary: RunSummary,
  }),
  obj({
    status: lit("rejected"),
    env: KernelEnv,
    rejection: JsonRecord,
    stateDigest: str(),
    summary: RunSummary,
  }),
]);
export type StepMethodResult = Static<typeof StepMethodResult>;

/** Typed completion outcome passed to `Command::Complete`. */
export const JobOutcomeSchema = union([
  obj({
    status: lit("succeeded"),
    output_ref: str(),
    actual_cost: int({ min: 0 }),
    modified_scopes: opt(arr(str())),
  }),
  obj({
    status: lit("failed"),
    class: FailureClass,
    reason: str(),
  }),
]);
export type JobOutcomeSchema = Static<typeof JobOutcomeSchema>;

/** Compaction action submitted to `handleCompaction`. */
export const CompactionActionInput = union([
  obj({
    action: lit("checkpoint_and_rotate"),
    replacementAgentId: str({ min: 1 }),
    noteRef: opt(str()),
    checkpointNotes: opt(str()),
    boardId: opt(union([str(), nul()])),
  }),
  obj({
    action: lit("session_compacted"),
    checkpointNotes: opt(str()),
  }),
]);
export type CompactionActionInput = Static<typeof CompactionActionInput>;

/** Clean-window bootstrap payload returned by `handleCompaction`. */
export const CompactionBootstrap = obj({
  doctrineRev: int({ min: 0 }),
  doctrineText: union([str(), nul()]),
  targetAgentId: str(),
  workNode: union([
    obj({
      nodeId: str(),
      lockScope: str(),
      testObligations: arr(str()),
      contextDigest: str(),
      checkpointNotes: arr(str()),
    }),
    nul(),
  ]),
  handedOffWorkNodes: arr(str()),
  checkpointNotes: arr(str()),
  boardContext: arr(BoardEntryView),
});
export type CompactionBootstrap = Static<typeof CompactionBootstrap>;

/** Combined transition result and handoff bootstrap returned by `handleCompaction`. */
export const HandleCompactionResult = obj({
  step: StepMethodResult,
  bootstrap: CompactionBootstrap,
});
export type HandleCompactionResult = Static<typeof HandleCompactionResult>;

/** Explicit versioned runtime patch accepted by `Command::ApplyPatch`. */
export const PatchOpSchema = union([
  obj({
    patch: lit("update_router_threshold"),
    operator_id: str({ min: 1 }),
    fast_confidence_threshold_bps: int({ min: 0, max: 10_000 }),
  }),
  obj({
    patch: lit("set_breaker_override"),
    pool_id: str({ min: 1 }),
    action: oneOf("force_open", "force_close"),
  }),
  obj({
    patch: lit("update_verify_policy"),
    gate_id: str({ min: 1 }),
    required_checks: arr(str()),
    max_retries: int({ min: 0, max: 255 }),
    author_lineage: opt(union([str(), nul()])),
  }),
  obj({
    patch: lit("promote_habit"),
    pattern: str({ min: 1 }),
  }),
]);
export type PatchOpSchema = Static<typeof PatchOpSchema>;

/** Approval provenance supplied to `Command::ApplyPatch`. */
export const PatchApprovalSchema = union([
  obj({ kind: lit("unreviewed") }),
  obj({ kind: lit("human"), reviewer_id: str({ min: 1 }) }),
  obj({
    kind: lit("cross_lab_agent"),
    reviewer_id: str({ min: 1 }),
    reviewer_lineage: str({ min: 1 }),
  }),
]);
export type PatchApprovalSchema = Static<typeof PatchApprovalSchema>;

/** Single recorded command entry in `arbiter-cli` replay-log format. */
export const RecordedCommandSchema = obj({
  env: KernelEnv,
  command: JsonRecord,
  expectation: oneOf("applied", "rejected"),
});
export type RecordedCommandSchema = Static<typeof RecordedCommandSchema>;

/** Replayable command log compatible verbatim with `arbiter replay --json`. */
export const CommandLogSchema = obj({
  topology_name: str(),
  seed: int({ min: 0 }),
  fault_bps: int({ min: 0 }),
  entries: arr(RecordedCommandSchema),
  final_state_digest: str(),
  final_ledger: LedgerCounts,
});
export type CommandLogSchema = Static<typeof CommandLogSchema>;

/** Exportable `{ topology, commandLog, stateDigest }` bundle. */
export const ReplayBundle = obj({
  topology: JsonRecord,
  commandLog: CommandLogSchema,
  stateDigest: str(),
});
export type ReplayBundle = Static<typeof ReplayBundle>;

/** Nullable problem state surface. */
export const ProblemOrNull = union([Problem, nul()]);
export type ProblemOrNull = Static<typeof ProblemOrNull>;

/** Governed `igouss.arbiter.run` Thing kind (version 1). */
export const ArbiterRun = arbiterPlugin.thing("run", {
  version: 1,
  make: { atLeast: editor },
  state: {
    topologyName: str(),
    schemaVersion: int({ min: 1 }),
    stage: ReasoningStage,
    doctrineRev: int({ min: 0 }),
    clock: int({ min: 0 }),
    stateDigest: str(),
    summary: RunSummary,
    pendingRequests: arr(PendingRequestRecord),
    checkpoints: arr(CheckpointRecord),
    peerBindings: PeerBindingsMap,
    config: RunConfig,
    lastProblem: ProblemOrNull,
  },
  methods: {
    decide: method(
      obj({
        command: union([JsonRecord, str()]),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    step: method(
      obj({
        command: union([JsonRecord, str()]),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    setStage: method(
      obj({
        stage: ReasoningStage,
        doctrineRev: int({ min: 0 }),
        reason: opt(union([str(), nul()])),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    polishWorkGraph: method(
      obj({
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    claimWork: method(
      obj({
        nodeId: str({ min: 1 }),
        agentId: str({ min: 1 }),
        lockScopes: opt(arr(str())),
        ttlTicks: opt(int({ min: 1 })),
        reason: opt(str()),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    completeWorkNode: method(
      obj({
        nodeId: str({ min: 1 }),
        agentId: str({ min: 1 }),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    complete: method(
      obj({
        jobId: str({ min: 1 }),
        outcome: JobOutcomeSchema,
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    boardPost: method(
      obj({
        boardId: str({ min: 1 }),
        entryId: str({ min: 1 }),
        author: str({ min: 1 }),
        topic: str({ min: 1 }),
        signalKind: opt(union([BoardSignalKind, nul()])),
        mentions: opt(arr(str())),
        ritualTag: opt(union([str(), nul()])),
        bodyRef: str({ min: 1 }),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    boardSubscribe: method(
      obj({
        boardId: str({ min: 1 }),
        subscriber: str({ min: 1 }),
        topics: arr(str({ min: 1 })),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    boardUnsubscribe: method(
      obj({
        boardId: str({ min: 1 }),
        subscriber: str({ min: 1 }),
        topics: opt(arr(str({ min: 1 }))),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    boardOpenTask: method(
      obj({
        boardId: str({ min: 1 }),
        taskId: str({ min: 1 }),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    boardClaim: method(
      obj({
        boardId: str({ min: 1 }),
        taskId: str({ min: 1 }),
        claimant: str({ min: 1 }),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    bindPeerSession: method(
      obj({
        peerId: str({ min: 1 }),
        session: union([SessionId, nul()]),
      }),
      PeerBindingsMap,
    ),
    confirmDoctrineReload: method(
      obj({
        agentId: str({ min: 1 }),
        doctrineRev: int({ min: 0 }),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    recordAdversarialReview: method(
      obj({
        itemId: str({ min: 1 }),
        reviewerId: str({ min: 1 }),
        reviewerLineage: opt(union([str({ min: 1 }), nul()])),
        verdict: oneOf("approved", "rejected"),
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    handleCompaction: method(
      obj({
        agentId: str({ min: 1 }),
        action: CompactionActionInput,
        env: opt(KernelEnv),
      }),
      HandleCompactionResult,
    ),
    applyPatch: method(
      obj({
        op: PatchOpSchema,
        approval: PatchApprovalSchema,
        env: opt(KernelEnv),
      }),
      StepMethodResult,
    ),
    configure: method(
      obj({
        verifyMachine: opt(union([MachineId, nul()])),
        allowLocalVerify: opt(bool()),
        autoDispatchAgents: opt(bool()),
        doctrineText: opt(union([str(), nul()])),
        profileModels: opt(ProfileModelMap),
      }),
      RunConfig,
    ),
    reset: method(obj({}), RunSummary),
    exportReplay: method(obj({}), ReplayBundle),
  },
  ticks: {
    inspect: {
      label: messages.message("tickInspect"),
      gives: [
        "topologyName",
        "schemaVersion",
        "stage",
        "doctrineRev",
        "clock",
        "stateDigest",
        "summary",
        "pendingRequests",
        "checkpoints",
        "peerBindings",
        "config",
        "lastProblem",
        "decide",
        "exportReplay",
      ],
      atLeast: viewer,
    },
    operate: {
      label: messages.message("tickOperate"),
      gives: [
        "inspect",
        "step",
        "claimWork",
        "completeWorkNode",
        "complete",
        "boardPost",
        "boardSubscribe",
        "boardUnsubscribe",
        "boardOpenTask",
        "boardClaim",
        "bindPeerSession",
        "confirmDoctrineReload",
        "recordAdversarialReview",
        "handleCompaction",
      ],
      atLeast: editor,
    },
    govern: {
      label: messages.message("tickGovern"),
      gives: ["operate", "setStage", "polishWorkGraph", "applyPatch", "configure", "reset"],
      atLeast: { people: editor, agents: admin },
    },
  },
  input: ArbiterRunInput,
});

export type ArbiterRunId = IdOf<typeof ArbiterRun>;
export const ArbiterRunId = str<ArbiterRunId>({ min: 1, max: 200 });

/** Ordered switch names for `ArbiterTools`, matching `switchOf(agentTool(ArbiterRun.name, ...))`. */
export const ARBITER_TOOL_SWITCHES = [
  "make",
  "snapshot",
  "digest",
  "decide",
  "export_replay",
  "step",
  "claim_work",
  "complete_work_node",
  "complete",
  "board_post",
  "board_subscribe",
  "board_unsubscribe",
  "board_open_task",
  "board_claim",
  "bind_peer_session",
  "confirm_doctrine_reload",
  "record_adversarial_review",
  "handle_compaction",
  "polish_work_graph",
  "set_stage",
  "apply_patch",
] as const;

export type ArbiterToolSwitch = (typeof ARBITER_TOOL_SWITCHES)[number];

/** Per-place tool switches controlling which `igouss__arbiter__run` tools agents receive. */
export const ArbiterTools = arbiterPlugin.thing(
  "tools",
  toolSwitches(ARBITER_TOOL_SWITCHES, "Arbiter tools"),
);

/** Persisted per-thing value holding the disabled switches of an `ArbiterTools` thing. */
export const ArbiterToolsSwitches = arbiterPlugin.thingValue(
  ArbiterTools,
  "switches",
  switchesValue(ARBITER_TOOL_SWITCHES),
);

/**
 * Native Pi Roam approval request raised by the `beforeTool` lock guard when an agent
 * attempts to write/edit a path currently covered by an active sibling `ResourceLock`.
 */
export const ArbiterLockOverride = arbiterPlugin.request("lock-override", {
  version: 1,
  input: obj({
    run: ArbiterRunId,
    scope: str({ min: 1, max: 512 }),
    owner: str({ min: 1, max: 160 }),
    tool: str({ min: 1, max: 120 }),
    target: str({ min: 1, max: 2000 }),
  }),
  answer: obj({ allow: bool() }),
  answeredBy: { atLeast: participant },
  raisedBy: "agents",
  workerRaise: true,
  notice: false,
  title: messages.message("lockOverrideTitle"),
  describe: ({ scope, owner, tool }) =>
    `Override Arbiter lock on ${scope} (held by ${owner}) for ${tool}`,
  waiting: "Waiting for a person to approve overriding an active sibling Arbiter lock",
});
