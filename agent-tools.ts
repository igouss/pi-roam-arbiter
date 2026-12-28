import {
  agentKind,
  agentTool,
  arr,
  bool,
  described,
  int,
  nul,
  obj,
  opt,
  str,
  union,
  Workspace,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
  answered,
  defineTool,
  getThingWith,
  type KindToolsDeclaration,
  MAKER_NOTE,
  makeAsAgents,
  type SessionObjects,
  WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
  ArbiterRun,
  ArbiterRunId,
  CompactionActionInput,
  HandleCompactionResult,
  JobOutcomeSchema,
  JsonRecord,
  KernelEnv,
  LedgerCounts,
  PatchApprovalSchema,
  PatchOpSchema,
  PendingRequestRecord,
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

/** Code Mode tool suite for `igouss__arbiter__run` (`req:plugin.native_agent_tools`). */
export const AGENT_TOOLS: KindToolsDeclaration = {
  description:
    "Governed Dual-Process Arbiter topology runs backed in-process by the deterministic arbiter_wasm.wasm kernel.",
  instructions:
    "Use `snapshot`, `digest`, `decide`, and `export-replay` to inspect state without mutation. " +
    "Use `claim-work`, `complete`, `board-post`, `board-claim`, `handle-compaction`, and operational `step` commands with the `operate` tick. " +
    "Governance transitions (`set-stage`, `apply-patch`, or passing `set_stage`/`apply_patch` via `step`) require the `govern` tick (agents need Admin).",
  tools: ({ here }) => [
    makeTool(here),
    snapshotTool(),
    digestTool(),
    decideTool(),
    exportReplayTool(),
    stepTool(),
    claimWorkTool(),
    completeTool(),
    boardPostTool(),
    boardClaimTool(),
    handleCompactionTool(),
    setStageTool(),
    applyPatchTool(),
  ],
};

function makeTool(here: SessionObjects["here"]) {
  return defineTool({
    name: "make",
    description: `Creates an Arbiter run in your session or workspace (${WORKSPACE_FROM}) from canonical JSON IR (compile TOML externally via \`arbiter compile\`). ${MAKER_NOTE}`,
    parameters: obj({
      workspace: opt(WorkspaceId),
      name: str({ min: 1, max: 200 }),
      topologyJson: described(
        str({ min: 1, max: 524_288 }),
        "Canonical TopologyIr JSON string (`schema_version = 1`).",
      ),
      verifyMachine: opt(union([MachineId, nul()])),
      allowLocalVerify: opt(bool()),
      autoDispatchAgents: opt(bool()),
      doctrineText: opt(union([str(), nul()])),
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
      },
      _api,
      context,
    ) => {
      const run = await chord(
        (ctx) =>
          makeAsAgents(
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
              },
            },
            ctx,
          ),
        context,
      );
      return answered({ run });
    },
  });
}

function snapshotTool() {
  return defineTool({
    name: "snapshot",
    description: `Reads stage, doctrine rev, clock, summary snapshot, pendingRequests, and config (${RUN_FROM}; ${INSPECT_NOTE}).`,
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
            config: ref.config.value,
          };
        }, context),
      ),
  });
}

function digestTool() {
  return defineTool({
    name: "digest",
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
    name: "decide",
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
    name: "export-replay",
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
    name: "step",
    description:
      `Executes a canonical Arbiter Command atomically (${RUN_FROM}; ${OPERATE_NOTE}). ` +
      "Submitting `set_stage` or `apply_patch` requires the `govern` tick.",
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
    name: "claim-work",
    description: `Claims a ready WorkGraph node and acquires exclusive TTL-scoped ResourceLocks (${RUN_FROM}; ${OPERATE_NOTE}).`,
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

function completeTool() {
  return defineTool({
    name: "complete",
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
    name: "board-post",
    description: `Posts an entry to a shared Board with selective subscriber wakeup (${RUN_FROM}; ${OPERATE_NOTE}).`,
    parameters: obj({
      run: RunParam,
      boardId: str({ min: 1 }),
      entryId: str({ min: 1 }),
      author: str({ min: 1 }),
      topic: str({ min: 1 }),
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

function boardClaimTool() {
  return defineTool({
    name: "board-claim",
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

function handleCompactionTool() {
  return defineTool({
    name: "handle-compaction",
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

function setStageTool() {
  return defineTool({
    name: "set-stage",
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
    name: "apply-patch",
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
