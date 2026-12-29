import {
  arr,
  bool,
  eq,
  type FacetHost,
  int,
  json,
  map,
  method,
  nul,
  obj,
  oneOf,
  opt,
  type PiRoamPrincipal,
  Problem,
  queries,
  query,
  SessionId,
  type Static,
  str,
  union,
  unknown,
  unsafe,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
  ArbiterRunId,
  CheckpointRecord,
  CommandLogSchema,
  type KernelJsonObject,
  PeerBindingsMap,
  PendingRequestRecord,
  ProblemOrNull,
  ReasoningStage,
  RunConfig,
  RunSummary,
} from "./contract.ts";
import { arbiterPlugin } from "./plugin.ts";

/**
 * Unbounded stored column schemas (per Pi Roam `docs/data.md`: stored schemas carry no wire
 * min/max bounds so wire-rule tweaks never alter Chord's stored schema fingerprint).
 */
const StoredJsonRecord = unsafe<KernelJsonObject>(map(unknown()));

const StoredTopologyColumn = obj({
  topologyJson: str(),
  topologyName: str(),
  schemaVersion: int(),
});

const StoredLedgerColumn = obj({
  total_ingested: int(),
  in_channels: int(),
  in_operators: int(),
  delivered: int(),
  rejected_at_ingress: int(),
  quarantined: int(),
});

const StoredCommandLogColumn = obj({
  topology_name: str(),
  seed: int(),
  fault_bps: int(),
  entries: arr(
    obj({
      env: obj({ now: int() }),
      command: StoredJsonRecord,
      expectation: oneOf("applied", "rejected"),
    }),
  ),
  final_state_digest: str(),
  final_ledger: StoredLedgerColumn,
});

const StoredModelChoiceColumn = unsafe<ModelChoice>(
  obj({
    provider: str(),
    model: str(),
    thinking: oneOf("off", "minimal", "low", "medium", "high", "xhigh", "max"),
  }),
);

const StoredConfigColumn = obj({
  verifyMachine: union([str<MachineId>(), nul()]),
  allowLocalVerify: bool(),
  autoDispatchAgents: bool(),
  doctrineText: union([str(), nul()]),
  profileModels: map(StoredModelChoiceColumn),
});

const StoredBoardEntryColumn = obj({
  boardId: str(),
  entryId: str(),
  author: str(),
  topic: str(),
  signalKind: union([
    oneOf("note", "dead_end", "interface_hazard", "pre_verify_pitch", "handoff", "ritual_feedback"),
    nul(),
  ]),
  mentions: arr(str()),
  ritualTag: union([str(), nul()]),
  bodyRef: str(),
  postedAt: int(),
  wokenSubscribers: arr(str()),
  shedSubscribers: arr(str()),
});

const StoredSummaryColumn = obj({
  inflightJobs: int(),
  activeLocks: int(),
  readyWorkNodes: int(),
  boardEntries: int(),
  promotedHabits: int(),
  channelDepths: map(int()),
  ledger: StoredLedgerColumn,
  polish: oneOf("draft", "polished"),
  locks: arr(
    obj({
      scope: str(),
      owner: str(),
      workNodeId: union([str(), nul()]),
      expiresAt: int(),
      reason: str(),
    }),
  ),
  channels: arr(
    obj({
      id: str(),
      from: str(),
      to: str(),
      itemKind: str(),
      depth: int(),
      capacity: int(),
    }),
  ),
  budgets: arr(
    obj({
      id: str(),
      spendLimit: int(),
      burstReserve: int(),
      activeUsage: int(),
      reservedInflight: int(),
      breaker: oneOf("closed", "open"),
      cooldownUntil: union([int(), nul()]),
    }),
  ),
  boardIds: arr(str()),
  recentBoardEntries: arr(StoredBoardEntryColumn),
  boardSubscriptions: arr(
    obj({
      boardId: str(),
      subscriberId: str(),
      topics: arr(str()),
    }),
  ),
  claimedWorkNodes: arr(
    obj({
      nodeId: str(),
      agentId: str(),
      lockScope: str(),
      testObligations: arr(str()),
      contextDigest: str(),
      checkpointNotes: arr(str()),
    }),
  ),
  promotionCandidates: arr(
    obj({
      pattern: str(),
      verifiedTraces: int(),
      ritualHits: int(),
      lifecycleState: str(),
    }),
  ),
});

const StoredCheckpointColumn = obj({
  agentId: str(),
  replacementAgentId: str(),
  noteRef: str(),
  notes: str(),
  doctrineRev: int(),
  workNodes: arr(str()),
  boardId: union([str(), nul()]),
  recordedAtTick: int(),
});

const StoredProjectionColumn = obj({
  topologyName: str(),
  schemaVersion: int(),
  stage: oneOf("plan_space", "work_graph_space", "execution_space"),
  doctrineRev: int(),
  clock: int(),
  stateDigest: str(),
  summary: StoredSummaryColumn,
  checkpoints: arr(StoredCheckpointColumn),
  config: StoredConfigColumn,
  lastProblem: union([Problem, nul()]),
});

const StoredPendingRequestsColumn = obj({
  items: arr(
    obj({
      id: str(),
      requestKind: str(),
      emittedAtTick: int(),
      request: StoredJsonRecord,
      dispatchStatus: oneOf("pending", "dispatched", "failed"),
      lastError: union([str(), nul()]),
    }),
  ),
});

/** Persisted canonical topology document backing an `ArbiterRun`. */
export const StoredTopology = obj({
  topologyJson: str(),
  topologyName: str(),
  schemaVersion: int({ min: 1 }),
});
export type StoredTopology = Static<typeof StoredTopology>;

/** Persisted projected summary and metadata backing `ArbiterRun` reactive state. */
export const StoredProjection = obj({
  topologyName: str(),
  schemaVersion: int({ min: 1 }),
  stage: ReasoningStage,
  doctrineRev: int({ min: 0 }),
  clock: int({ min: 0 }),
  stateDigest: str(),
  summary: RunSummary,
  checkpoints: arr(CheckpointRecord),
  config: RunConfig,
  lastProblem: ProblemOrNull,
});
export type StoredProjection = Static<typeof StoredProjection>;

/** Persisted outbound kernel request queue backing an `ArbiterRun`. */
export const StoredPendingRequests = obj({
  items: arr(PendingRequestRecord),
});
export type StoredPendingRequests = Static<typeof StoredPendingRequests>;

/** Single peer-binding row returned by `ArbiterStore.peerBindings.ofRun`. */
export const PeerBindingRow = obj({
  peerId: str(),
  session: SessionId,
});
export type PeerBindingRow = Static<typeof PeerBindingRow>;

/** Full run snapshot returned atomically by `ArbiterStore.getRun`. */
export const StoredRunRecord = obj({
  topology: StoredTopology,
  kernelState: str(),
  commandLog: CommandLogSchema,
  projection: StoredProjection,
  pendingRequests: StoredPendingRequests,
  peerBindings: PeerBindingsMap,
});
export type StoredRunRecord = Static<typeof StoredRunRecord>;

export const EMPTY_SUMMARY: RunSummary = {
  inflightJobs: 0,
  activeLocks: 0,
  readyWorkNodes: 0,
  boardEntries: 0,
  promotedHabits: 0,
  channelDepths: {},
  ledger: {
    total_ingested: 0,
    in_channels: 0,
    in_operators: 0,
    delivered: 0,
    rejected_at_ingress: 0,
    quarantined: 0,
  },
  polish: "draft",
  locks: [],
  channels: [],
  budgets: [],
  boardIds: [],
  recentBoardEntries: [],
  boardSubscriptions: [],
  claimedWorkNodes: [],
  promotionCandidates: [],
};

export const EMPTY_CONFIG: RunConfig = {
  verifyMachine: null,
  allowLocalVerify: false,
  autoDispatchAgents: false,
  doctrineText: null,
  profileModels: {},
};

export const EMPTY_PROJECTION: StoredProjection = {
  topologyName: "",
  schemaVersion: 2,
  stage: "plan_space",
  doctrineRev: 1,
  clock: 0,
  stateDigest: "",
  summary: EMPTY_SUMMARY,
  checkpoints: [],
  config: EMPTY_CONFIG,
  lastProblem: null,
};

/** Atomic Chord table holding every durable field of an `ArbiterRun` in one row (`inv:plugin.no_sidecar_storage`). */
const RunsTable = arbiterPlugin.table("runs", {
  version: 1,
  columns: {
    run: str<ArbiterRunId>(),
    topology: json(StoredTopologyColumn, { version: 1 }),
    kernelState: str(),
    commandLog: json(StoredCommandLogColumn, { version: 1 }),
    projection: json(StoredProjectionColumn, { version: 1 }),
    pendingRequests: json(StoredPendingRequestsColumn, { version: 1 }),
  },
  key: ["run"],
});

/** Indexed Chord table mapping `(run, peerId) -> session` with `by_session` index for `SessionRemoved` cleanup. */
const PeerBindingsTable = arbiterPlugin.table("peer-bindings", {
  version: 1,
  columns: {
    run: str<ArbiterRunId>(),
    peerId: str(),
    session: str<SessionId>(),
  },
  key: ["run", "peerId"],
  indexes: {
    by_session: ["session", "run", "peerId"],
  },
});

/** Server-side atomic Chord store holding all durable state for `ArbiterRun` things (`inv:plugin.no_sidecar_storage`). */
export const ArbiterStore = arbiterPlugin.local("store", {
  version: 1,
  params: {},
  members: {
    projection: queries(StoredProjection, { of: obj({ run: ArbiterRunId }) }),
    pendingRequests: queries(StoredPendingRequests, { of: obj({ run: ArbiterRunId }) }),
    peerBindings: queries(PeerBindingRow, { ofRun: obj({ run: ArbiterRunId }) }),
    getRun: method(obj({ run: ArbiterRunId }), union([StoredRunRecord, nul()])),
    initialize: method(
      obj({
        run: ArbiterRunId,
        topology: StoredTopology,
        kernelState: str(),
        commandLog: CommandLogSchema,
        projection: StoredProjection,
        pendingRequests: StoredPendingRequests,
      }),
      nul(),
    ),
    commitStep: method(
      obj({
        run: ArbiterRunId,
        kernelState: str(),
        commandLog: CommandLogSchema,
        projection: StoredProjection,
        pendingRequests: StoredPendingRequests,
        clearPeerBindings: opt(bool()),
      }),
      nul(),
    ),
    setConfig: method(
      obj({
        run: ArbiterRunId,
        config: RunConfig,
      }),
      nul(),
    ),
    setPeerBinding: method(
      obj({
        run: ArbiterRunId,
        peerId: str({ min: 1 }),
        session: union([SessionId, nul()]),
      }),
      PeerBindingsMap,
    ),
    forgetSession: method(
      obj({
        session: SessionId,
      }),
      nul(),
    ),
    setPendingRequests: method(
      obj({
        run: ArbiterRunId,
        pendingRequests: StoredPendingRequests,
      }),
      nul(),
    ),
    setProblem: method(
      obj({
        run: ArbiterRunId,
        problem: ProblemOrNull,
      }),
      nul(),
    ),
    clear: method(obj({ run: ArbiterRunId }), nul()),
  },
});

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
  host.serve(ArbiterStore, (_params, self) => {
    const runs = self.table(RunsTable);
    const peerBindings = self.table(PeerBindingsTable);

    return {
      projection: self.queries(
        runs,
        { map: ({ projection }) => projection as StoredProjection, reads: ["projection"] },
        {
          // Key lookup on `run`.
          of: ({ run }: { readonly run: ArbiterRunId }) =>
            query(RunsTable).where((row) => eq(row.run, run)),
        },
      ),
      pendingRequests: self.queries(
        runs,
        {
          map: ({ pendingRequests }) => pendingRequests as StoredPendingRequests,
          reads: ["pendingRequests"],
        },
        {
          // Key lookup on `run`.
          of: ({ run }: { readonly run: ArbiterRunId }) =>
            query(RunsTable).where((row) => eq(row.run, run)),
        },
      ),
      peerBindings: self.queries(
        peerBindings,
        { map: ({ peerId, session }) => ({ peerId, session }), reads: ["peerId", "session"] },
        {
          // Key prefix on `run`.
          ofRun: ({ run }: { readonly run: ArbiterRunId }) =>
            query(PeerBindingsTable).where((row) => eq(row.run, run)),
        },
      ),
      getRun: ({ run }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(runs, { run });
          if (row === undefined) {
            return null;
          }
          const bindingsMap: Record<string, SessionId> = {};
          for await (const entry of tx.rows(
            peerBindings,
            query(PeerBindingsTable).where((r) => eq(r.run, run)),
          )) {
            bindingsMap[entry.peerId] = entry.session;
          }
          return {
            topology: structuredClone(row.topology) as StoredTopology,
            kernelState: row.kernelState,
            commandLog: structuredClone(row.commandLog) as CommandLogSchema,
            projection: structuredClone(row.projection) as StoredProjection,
            pendingRequests: structuredClone(row.pendingRequests) as StoredPendingRequests,
            peerBindings: bindingsMap,
          };
        }, ctx),
      initialize: ({ run, topology, kernelState, commandLog, projection, pendingRequests }, ctx) =>
        self.tx((tx) => {
          tx.put(runs, {
            run,
            topology: structuredClone(topology),
            kernelState,
            commandLog: structuredClone(commandLog),
            projection: structuredClone(projection),
            pendingRequests: structuredClone(pendingRequests),
          });
          tx.deleteWhere(peerBindings, (row) => eq(row.run, run));
          return Promise.resolve(null);
        }, ctx),
      commitStep: (
        { run, kernelState, commandLog, projection, pendingRequests, clearPeerBindings },
        ctx,
      ) =>
        self.tx((tx) => {
          tx.update(
            runs,
            { run },
            {
              kernelState,
              commandLog: structuredClone(commandLog),
              projection: structuredClone(projection),
              pendingRequests: structuredClone(pendingRequests),
            },
          );
          if (clearPeerBindings === true) {
            tx.deleteWhere(peerBindings, (row) => eq(row.run, run));
          }
          return Promise.resolve(null);
        }, ctx),
      setConfig: ({ run, config }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(runs, { run });
          if (row !== undefined) {
            tx.update(
              runs,
              { run },
              {
                projection: {
                  ...structuredClone(row.projection),
                  config: structuredClone(config),
                },
              },
            );
          }
          return null;
        }, ctx),
      setPeerBinding: ({ run, peerId, session }, ctx) =>
        self.tx(async (tx) => {
          if (session === null) {
            tx.delete(peerBindings, { run, peerId });
          } else {
            tx.put(peerBindings, { run, peerId, session });
          }
          const updated: Record<string, SessionId> = {};
          for await (const entry of tx.rows(
            peerBindings,
            query(PeerBindingsTable).where((r) => eq(r.run, run)),
          )) {
            updated[entry.peerId] = entry.session;
          }
          return updated;
        }, ctx),
      forgetSession: ({ session }, ctx) =>
        self.tx((tx) => {
          // Uses index `by_session` to purge bindings across all runs when a session is deleted.
          tx.deleteWhere(peerBindings, (row) => eq(row.session, session));
          return Promise.resolve(null);
        }, ctx),
      setPendingRequests: ({ run, pendingRequests }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(runs, { run });
          if (row !== undefined) {
            tx.update(runs, { run }, { pendingRequests: structuredClone(pendingRequests) });
          }
          return null;
        }, ctx),
      setProblem: ({ run, problem }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(runs, { run });
          if (row !== undefined) {
            tx.update(
              runs,
              { run },
              {
                projection: {
                  ...structuredClone(row.projection),
                  lastProblem: problem === null ? null : structuredClone(problem),
                },
              },
            );
          }
          return null;
        }, ctx),
      clear: ({ run }, ctx) =>
        self.tx((tx) => {
          tx.delete(runs, { run });
          tx.deleteWhere(peerBindings, (row) => eq(row.run, run));
          return Promise.resolve(null);
        }, ctx),
    };
  });
}
