import {
  arr,
  type FacetHost,
  int,
  keyed,
  method,
  nul,
  obj,
  type PiRoamPrincipal,
  SessionId,
  type Static,
  str,
  union,
} from "@earendil-works/pi-roam/v1";
import {
  ArbiterRunId,
  CheckpointRecord,
  CommandLogSchema,
  PeerBindingsMap,
  PendingRequestRecord,
  ProblemOrNull,
  ReasoningStage,
  RunConfig,
  RunSummary,
} from "./contract.ts";
import { arbiterPlugin } from "./plugin.ts";

/** Persisted canonical topology document backing an `ArbiterRun`. */
export const StoredTopology = obj({
  topologyJson: str(),
  topologyName: str(),
  schemaVersion: int({ min: 1 }),
});
export type StoredTopology = Static<typeof StoredTopology>;

/** Persisted raw JSON snapshot of `arbiter_wasm.wasm`'s `TopologyState`. */
export const StoredKernelState = obj({
  stateJson: str(),
});
export type StoredKernelState = Static<typeof StoredKernelState>;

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
  peerBindings: PeerBindingsMap,
  config: RunConfig,
  lastProblem: ProblemOrNull,
});
export type StoredProjection = Static<typeof StoredProjection>;

/** Persisted outbound kernel request queue backing an `ArbiterRun`. */
export const StoredPendingRequests = obj({
  items: arr(PendingRequestRecord),
});
export type StoredPendingRequests = Static<typeof StoredPendingRequests>;

const EMPTY_SUMMARY: RunSummary = {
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

const EMPTY_CONFIG: RunConfig = {
  verifyMachine: null,
  allowLocalVerify: false,
  autoDispatchAgents: false,
  doctrineText: null,
  profileModels: {},
};

const TopologyDocument = arbiterPlugin.document("topology", {
  schema: StoredTopology,
  version: 1,
  keyed: true,
  persist: true,
  initial: (): StoredTopology => ({
    topologyJson: "{}",
    topologyName: "",
    schemaVersion: 2,
  }),
  checkpointWhen: () => true,
});

const KernelStateDocument = arbiterPlugin.document("kernel-state", {
  schema: StoredKernelState,
  version: 1,
  keyed: true,
  persist: true,
  initial: (): StoredKernelState => ({ stateJson: "{}" }),
  checkpointWhen: () => true,
});

const CommandLogDocument = arbiterPlugin.document("command-log", {
  schema: CommandLogSchema,
  version: 1,
  keyed: true,
  persist: true,
  initial: () => ({
    topology_name: "",
    seed: 0,
    fault_bps: 0,
    entries: [],
    final_state_digest: "",
    final_ledger: {
      total_ingested: 0,
      in_channels: 0,
      in_operators: 0,
      delivered: 0,
      rejected_at_ingress: 0,
      quarantined: 0,
    },
  }),
  checkpointWhen: () => true,
});

const ProjectionDocument = arbiterPlugin.document("summary", {
  schema: StoredProjection,
  version: 1,
  keyed: true,
  persist: true,
  initial: (): StoredProjection => ({
    topologyName: "",
    schemaVersion: 2,
    stage: "plan_space",
    doctrineRev: 1,
    clock: 0,
    stateDigest: "",
    summary: structuredClone(EMPTY_SUMMARY),
    checkpoints: [],
    peerBindings: {},
    config: structuredClone(EMPTY_CONFIG),
    lastProblem: null,
  }),
  checkpointWhen: () => true,
});

const PendingRequestsDocument = arbiterPlugin.document("pending-requests", {
  schema: StoredPendingRequests,
  version: 1,
  keyed: true,
  persist: true,
  initial: (): StoredPendingRequests => ({ items: [] }),
  checkpointWhen: () => true,
});

/** Server-side Chord store holding all durable state for `ArbiterRun` things (`inv:plugin.no_sidecar_storage`). */
export const ArbiterStore = arbiterPlugin.local("store", {
  version: 1,
  params: {},
  members: {
    topology: keyed(StoredTopology),
    kernelState: keyed(StoredKernelState),
    commandLog: keyed(CommandLogSchema),
    projection: keyed(StoredProjection),
    pendingRequests: keyed(StoredPendingRequests),
    initialize: method(
      obj({
        run: ArbiterRunId,
        topology: StoredTopology,
        kernelState: StoredKernelState,
        commandLog: CommandLogSchema,
        projection: StoredProjection,
        pendingRequests: StoredPendingRequests,
      }),
      nul(),
    ),
    commitStep: method(
      obj({
        run: ArbiterRunId,
        kernelState: StoredKernelState,
        commandLog: CommandLogSchema,
        projection: StoredProjection,
        pendingRequests: StoredPendingRequests,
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
    const topology = self.document(TopologyDocument);
    const kernelState = self.document(KernelStateDocument);
    const commandLog = self.document(CommandLogDocument);
    const projection = self.document(ProjectionDocument);
    const pendingRequests = self.document(PendingRequestsDocument);

    return {
      topology,
      kernelState,
      commandLog,
      projection,
      pendingRequests,
      initialize: async (
        {
          run,
          topology: nextTopology,
          kernelState: nextKernelState,
          commandLog: nextLog,
          projection: nextProjection,
          pendingRequests: nextPending,
        },
        ctx,
      ) => {
        await topology.change(
          run,
          (draft) => Object.assign(draft, structuredClone(nextTopology)),
          ctx,
        );
        await kernelState.change(
          run,
          (draft) => Object.assign(draft, structuredClone(nextKernelState)),
          ctx,
        );
        await commandLog.change(
          run,
          (draft) => Object.assign(draft, structuredClone(nextLog)),
          ctx,
        );
        await projection.change(
          run,
          (draft) => Object.assign(draft, structuredClone(nextProjection)),
          ctx,
        );
        await pendingRequests.change(
          run,
          (draft) => Object.assign(draft, structuredClone(nextPending)),
          ctx,
        );
        return null;
      },
      commitStep: async (
        {
          run,
          kernelState: nextKernelState,
          commandLog: nextLog,
          projection: nextProjection,
          pendingRequests: nextPending,
        },
        ctx,
      ) => {
        await kernelState.change(
          run,
          (draft) => Object.assign(draft, structuredClone(nextKernelState)),
          ctx,
        );
        await commandLog.change(
          run,
          (draft) => Object.assign(draft, structuredClone(nextLog)),
          ctx,
        );
        await projection.change(
          run,
          (draft) => Object.assign(draft, structuredClone(nextProjection)),
          ctx,
        );
        await pendingRequests.change(
          run,
          (draft) => Object.assign(draft, structuredClone(nextPending)),
          ctx,
        );
        return null;
      },
      setConfig: async ({ run, config }, ctx) => {
        await projection.change(
          run,
          (draft) => {
            draft.config = structuredClone(config);
          },
          ctx,
        );
        return null;
      },
      setPeerBinding: async ({ run, peerId, session }, ctx) => {
        let updated: Record<string, SessionId> = {};
        await projection.change(
          run,
          (draft) => {
            const next: Record<string, SessionId> = {};
            for (const [key, value] of Object.entries(draft.peerBindings)) {
              if (key !== peerId) {
                next[key] = value;
              }
            }
            if (session !== null) {
              next[peerId] = session;
            }
            draft.peerBindings = next;
            updated = structuredClone(next);
          },
          ctx,
        );
        return updated;
      },
      setPendingRequests: async ({ run, pendingRequests: nextPending }, ctx) => {
        await pendingRequests.change(
          run,
          (draft) => Object.assign(draft, structuredClone(nextPending)),
          ctx,
        );
        return null;
      },
      setProblem: async ({ run, problem }, ctx) => {
        await projection.change(
          run,
          (draft) => {
            draft.lastProblem = problem === null ? null : structuredClone(problem);
          },
          ctx,
        );
        return null;
      },
      clear: async ({ run }, ctx) => {
        await topology.retire(run, ctx);
        await kernelState.retire(run, ctx);
        await commandLog.retire(run, ctx);
        await projection.retire(run, ctx);
        await pendingRequests.retire(run, ctx);
        return null;
      },
    };
  });
}
