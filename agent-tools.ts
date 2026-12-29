import {
  agentKind,
  agentTool,
  arr,
  bool,
  described,
  int,
  nul,
  obj,
  oneOf,
  opt,
  SessionId,
  str,
  union,
  Workspace,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
  answered,
  type CodeModeTool,
  defineTool,
  getThingWith,
  MAKER_NOTE,
  makeAsAgents,
  type SwitchedNamespace,
  WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
  ArbiterRun,
  ArbiterRunId,
  BoardSignalKind,
  CompactionActionInput,
  HandleCompactionResult,
  JobOutcomeSchema,
  JsonRecord,
  KernelEnv,
  LedgerCounts,
  PatchApprovalSchema,
  PatchOpSchema,
  PeerBindingsMap,
  PendingRequestRecord,
  ProfileModelMap,
  ReasoningStage,
  ReplayBundle,
  RunConfig,
  RunSummary,
  StepMethodResult,
} from "./contract.ts";

const RUN_FROM =
  `\`run\` from ${agentTool(Workspace.name, "things")}({ kind: "${agentKind(ArbiterRun.name)}" }) ` +
  "or a make answer";

const RunParam = described(ArbiterRunId, `The Arbiter run: ${RUN_FROM}.`);
const INSPECT_NOTE = "Needs inspect (Viewer+ where the run lives)";
const OPERATE_NOTE = "Needs operate (Editor+ where the run lives)";
const GOVERN_NOTE = "Needs govern (people: Editor+, agents: Admin where the run lives)";

/** Namespace metadata for `igouss__arbiter__run` switched Code Mode tools. */
export const ARBITER_NAMESPACE: SwitchedNamespace = {
  name: agentKind(ArbiterRun.name),
  description:
    "Governed Dual-Process Arbiter topology runs and message-board swarm coordination backed in-process by arbiter_wasm.wasm.",
  instructions:
    "Use `snapshot`, `digest`, `decide`, and `export-replay` to inspect state without mutation. " +
    "Use `claim-work`, `complete-work-node`, `complete`, `board-post`, `board-subscribe`, `board-unsubscribe`, " +
    "`board-open-task`, `board-claim`, `bind-peer-session`, `confirm-doctrine-reload`, `record-adversarial-review`, " +
    "`handle-compaction`, and operational `step` commands with the `operate` tick. " +
    "Governance transitions (`set-stage`, `polish-work-graph`, `apply-patch`, or passing governed commands via `step`) require the `govern` tick (agents need Admin).",
};

/** Builds the complete switched tool list for `igouss__arbiter__run` in `session`. */
export function buildArbiterTools(session: SessionId): readonly CodeModeTool[] {
  return [
    makeTool(session),
    snapshotTool(),
    digestTool(),
    decideTool(),
    exportReplayTool(),
    stepTool(),
    claimWorkTool(),
    completeWorkNodeTool(),
    completeTool(),
    boardPostTool(),
    boardSubscribeTool(),
    boardUnsubscribeTool(),
    boardOpenTaskTool(),
    boardClaimTool(),
    bindPeerSessionTool(),
    confirmDoctrineReloadTool(),
    recordAdversarialReviewTool(),
    handleCompactionTool(),
    polishWorkGraphTool(),
    setStageTool(),
    applyPatchTool(),
  ];
}

function makeTool(session: SessionId) {
  return defineTool({
    name: agentTool(ArbiterRun.name, "make"),
    description: `Creates an Arbiter run in your session or workspace (${WORKSPACE_FROM}) from canonical JSON IR (compile TOML externally via \`arbiter compile\`). ${MAKER_NOTE}`,
    parameters: obj({
      workspace: opt(WorkspaceId),
      name: str({ min: 1, max: 200 }),
      topologyJson: described(
        str({ min: 1, max: 524_288 }),
        "Canonical TopologyIr JSON string (`schema_version = 2`).",
      ),
      verifyMachine: opt(union([MachineId, nul()])),
      allowLocalVerify: opt(bool()),
      autoDispatchAgents: opt(bool()),
      doctrineText: opt(union([str(), nul()])),
      profileModels: opt(ProfileModelMap),
    }),
    structuredOutputSchema: obj({ run: ArbiterRunId }),
    execute: async (
      {
        workspace,
        name,
        topologyJson,
        verifyMachine,
        allowLocalVerify,
        autoDispatchAgents,
        doctrineText,
        profileModels,
      },
      _api,
      context,
    ) => {
      const run = await chord(async (ctx) => {
        const here = await ctx.get(Workspace, { workspace: session as unknown as WorkspaceId });
        return makeAsAgents(
          here,
          workspace,
          ArbiterRun,
          {
            name,
            input: {
              topologyJson,
              ...(verifyMachine === undefined ? {} : { verifyMachine }),
              ...(allowLocalVerify === undefined ? {} : { allowLocalVerify }),
              ...(autoDispatchAgents === undefined ? {} : { autoDispatchAgents }),
              ...(doctrineText === undefined ? {} : { doctrineText }),
              ...(profileModels === undefined ? {} : { profileModels }),
            },
          },
          ctx,
        );
      }, context);
      return answered({ run });
    },
  });
}

function snapshotTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "snapshot"),
    description: `Reads stage, doctrine rev, clock, summary snapshot, peerBindings, pendingRequests, and config (${RUN_FROM}; ${INSPECT_NOTE}).`,
    parameters: obj({ run: RunParam }),
    structuredOutputSchema: obj({
      topologyName: str(),
      schemaVersion: int({ min: 1 }),
      stage: ReasoningStage,
      doctrineRev: int({ min: 0 }),
      clock: int({ min: 0 }),
      stateDigest: str(),
      summary: RunSummary,
      pendingRequests: arr(PendingRequestRecord),
      peerBindings: PeerBindingsMap,
      config: RunConfig,
    }),
    replay: "safe",
    execute: async ({ run }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "inspect", ctx);
          return {
            topologyName: ref.topologyName.value,
            schemaVersion: ref.schemaVersion.value,
            stage: ref.stage.value,
            doctrineRev: ref.doctrineRev.value,
            clock: ref.clock.value,
            stateDigest: ref.stateDigest.value,
            summary: ref.summary.value,
            pendingRequests: ref.pendingRequests.value,
            peerBindings: ref.peerBindings.value,
            config: ref.config.value,
          };
        }, context),
      ),
  });
}

function digestTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "digest"),
    description: `Reads the deterministic state_digest and conservation LedgerCounts (${RUN_FROM}; ${INSPECT_NOTE}).`,
    parameters: obj({ run: RunParam }),
    structuredOutputSchema: obj({
      stateDigest: str(),
      ledger: LedgerCounts,
      clock: int({ min: 0 }),
      stage: ReasoningStage,
    }),
    replay: "safe",
    execute: async ({ run }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "inspect", ctx);
          return {
            stateDigest: ref.stateDigest.value,
            ledger: ref.summary.value.ledger,
            clock: ref.clock.value,
            stage: ref.stage.value,
          };
        }, context),
      ),
  });
}

function decideTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "decide"),
    description: `Pure preview of a canonical Arbiter Command with zero state mutation (${RUN_FROM}; ${INSPECT_NOTE}).`,
    parameters: obj({
      run: RunParam,
      command: union([JsonRecord, str()]),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    replay: "safe",
    execute: async ({ run, command, env }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "inspect", ctx);
          return ref.decide(env === undefined ? { command } : { command, env }, ctx);
        }, context),
      ),
  });
}

function exportReplayTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "export-replay"),
    description: `Exports a ReplayBundle compatible verbatim with \`arbiter replay --json\` (${RUN_FROM}; ${INSPECT_NOTE}).`,
    parameters: obj({ run: RunParam }),
    structuredOutputSchema: ReplayBundle,
    replay: "safe",
    execute: async ({ run }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "inspect", ctx);
          return ref.exportReplay({}, ctx);
        }, context),
      ),
  });
}

function stepTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "step"),
    description:
      `Executes a canonical Arbiter Command atomically (${RUN_FROM}; ${OPERATE_NOTE}). ` +
      "Submitting `set_stage`, `apply_patch`, `mark_work_graph_polished`, or `record_habit_evaluation` requires the `govern` tick.",
    parameters: obj({
      run: RunParam,
      command: union([JsonRecord, str()]),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, command, env }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.step(env === undefined ? { command } : { command, env }, ctx);
        }, context),
      ),
  });
}

function claimWorkTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "claim-work"),
    description: `Claims a ready WorkGraph node, acquires exclusive TTL-scoped ResourceLocks, and binds your session (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      nodeId: str({ min: 1 }),
      agentId: str({ min: 1 }),
      lockScopes: opt(arr(str())),
      ttlTicks: opt(int({ min: 1 })),
      reason: opt(str()),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.claimWork(args, ctx);
        }, context),
      ),
  });
}

function completeWorkNodeTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "complete-work-node"),
    description: `Marks a claimed WorkGraph node done and releases its exclusive ResourceLocks (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      nodeId: str({ min: 1 }),
      agentId: str({ min: 1 }),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.completeWorkNode(args, ctx);
        }, context),
      ),
  });
}

function completeTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "complete"),
    description: `Completes an in-flight kernel job with a typed JobOutcome (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      jobId: str({ min: 1 }),
      outcome: JobOutcomeSchema,
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.complete(args, ctx);
        }, context),
      ),
  });
}

function boardPostTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "board-post"),
    description:
      "Posts an entry (with optional structured signalKind: note | dead_end | interface_hazard | pre_verify_pitch | handoff | ritual_feedback) " +
      `to a shared Board with budget-accounted selective wakeup (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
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
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.boardPost(args, ctx);
        }, context),
      ),
  });
}

function boardSubscribeTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "board-subscribe"),
    description: `Dynamically subscribes a peer/operator to topics on a shared Board and binds your session (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      boardId: str({ min: 1 }),
      subscriber: str({ min: 1 }),
      topics: arr(str({ min: 1 })),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.boardSubscribe(args, ctx);
        }, context),
      ),
  });
}

function boardUnsubscribeTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "board-unsubscribe"),
    description: `Unsubscribes a peer/operator from specific topics (or all topics when empty) on a shared Board (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      boardId: str({ min: 1 }),
      subscriber: str({ min: 1 }),
      topics: opt(arr(str({ min: 1 }))),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.boardUnsubscribe(args, ctx);
        }, context),
      ),
  });
}

function boardOpenTaskTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "board-open-task"),
    description: `Opens a new claimable task on a shared Board (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      boardId: str({ min: 1 }),
      taskId: str({ min: 1 }),
      title: str({ min: 1 }),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.boardOpenTask(args, ctx);
        }, context),
      ),
  });
}

function boardClaimTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "board-claim"),
    description: `Atomically claims an open task on a shared Board (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      boardId: str({ min: 1 }),
      taskId: str({ min: 1 }),
      claimant: str({ min: 1 }),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.boardClaim(args, ctx);
        }, context),
      ),
  });
}

function bindPeerSessionTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "bind-peer-session"),
    description: `Binds (or clears with null) a logical Arbiter peer/operator ID to a live Pi Roam SessionId for lateral board wakeups (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      peerId: str({ min: 1 }),
      session: union([SessionId, nul()]),
    }),
    structuredOutputSchema: obj({ peerBindings: PeerBindingsMap }),
    execute: async ({ run, peerId, session }, _api, context) =>
      answered({
        peerBindings: await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.bindPeerSession({ peerId, session }, ctx);
        }, context),
      }),
  });
}

function confirmDoctrineReloadTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "confirm-doctrine-reload"),
    description: `Confirms an agent has reloaded the pinned operating doctrine revision after compaction (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      agentId: str({ min: 1 }),
      doctrineRev: int({ min: 0 }),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.confirmDoctrineReload(args, ctx);
        }, context),
      ),
  });
}

function recordAdversarialReviewTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "record-adversarial-review"),
    description: `Records an isolated cross-lab adversarial review verdict for an item (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      itemId: str({ min: 1 }),
      reviewerId: str({ min: 1 }),
      reviewerLineage: str({ min: 1 }),
      verdict: oneOf("approved", "rejected"),
      notes: opt(str()),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.recordAdversarialReview(args, ctx);
        }, context),
      ),
  });
}

function handleCompactionTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "handle-compaction"),
    description:
      `Handles proactive checkpoint-and-rotate handoff or reactive doctrine reload (${RUN_FROM}; ${OPERATE_NOTE}). ` +
      "Returns both the kernel step result and a clean-window bootstrap payload.",
    parameters: obj({
      run: RunParam,
      agentId: str({ min: 1 }),
      action: CompactionActionInput,
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: HandleCompactionResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "operate", ctx);
          return ref.handleCompaction(args, ctx);
        }, context),
      ),
  });
}

function polishWorkGraphTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "polish-work-graph"),
    description: `Marks the WorkGraph polished so the StageGate can advance into execution_space (${RUN_FROM}; ${GOVERN_NOTE}).`,
    parameters: obj({
      run: RunParam,
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "govern", ctx);
          return ref.polishWorkGraph(args, ctx);
        }, context),
      ),
  });
}

function setStageTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "set-stage"),
    description: `Advances or rolls back the StageGate (${RUN_FROM}; ${GOVERN_NOTE}).`,
    parameters: obj({
      run: RunParam,
      stage: ReasoningStage,
      doctrineRev: int({ min: 0 }),
      reason: opt(union([str(), nul()])),
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "govern", ctx);
          return ref.setStage(args, ctx);
        }, context),
      ),
  });
}

function applyPatchTool() {
  return defineTool({
    name: agentTool(ArbiterRun.name, "apply-patch"),
    description: `Applies a governed runtime patch such as policy updates or habit promotion (${RUN_FROM}; ${GOVERN_NOTE}).`,
    parameters: obj({
      run: RunParam,
      op: PatchOpSchema,
      approval: PatchApprovalSchema,
      env: opt(KernelEnv),
    }),
    structuredOutputSchema: StepMethodResult,
    execute: async ({ run, ...args }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(ArbiterRun, run, "govern", ctx);
          return ref.applyPatch(args, ctx);
        }, context),
      ),
  });
}
