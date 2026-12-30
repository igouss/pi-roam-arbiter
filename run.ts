import {
  type Ctx,
  type FacetHost,
  forbidden,
  type PiRoamPrincipal,
  type Self,
  type SessionId,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerOfPrincipal, thingServer } from "@earendil-works/pi-roam/v1/server";
import {
  ArbiterRun,
  type ArbiterRunId,
  type CommandLogSchema,
  type CompactionActionInput,
  type HandleCompactionResult,
  type KernelEnv,
  type KernelJsonObject,
  type PeerBindingsMap,
  type PendingRequestRecord,
  type ProfileModelMap,
  type RunConfig,
  type RunSummary,
  type StepMethodResult,
} from "./contract.ts";
import {
  extractCompactionBootstrap,
  isGovernanceCommand,
  parseCommandInput,
  resolveNextEnv,
  updatePendingRequests,
  type WasmKernelHost,
} from "./kernel.ts";
import { messages } from "./messages.ts";
import { ArbiterStore, EMPTY_PROJECTION, type StoredProjection } from "./store.ts";

const MAX_DISPATCH_DEPTH = 4;

/** Mutation applied to a tracked `pendingRequests` entry by `RunRequestDispatcher`. */
export type PendingRequestUpdate =
  | { readonly action: "remove" }
  | {
      readonly action: "status";
      readonly dispatchStatus: "pending" | "dispatched" | "failed";
      readonly lastError: string | null;
    };

/** Optional outbound host request dispatcher plugged in by `slice:live-request-dispatch`. */
export interface RunRequestDispatcher {
  dispatchAdded(args: {
    readonly run: ArbiterRunId;
    readonly workspace: WorkspaceId;
    readonly added: readonly PendingRequestRecord[];
    readonly config: RunConfig;
    readonly summary: RunSummary;
    readonly peerBindings: PeerBindingsMap;
    readonly self: Pick<Self<PiRoamPrincipal>, "get" | "registry">;
    readonly ctx: Ctx<PiRoamPrincipal>;
    readonly executeKernelStep: (
      command: KernelJsonObject,
      explicitEnv?: KernelEnv,
    ) => Promise<StepMethodResult>;
    readonly bindPeer: (peerId: string, session: SessionId) => Promise<PeerBindingsMap>;
    readonly updatePendingRequest: (
      requestId: string,
      update: PendingRequestUpdate,
    ) => Promise<void>;
  }): Promise<void>;
}

function toStepMethodResult(
  env: KernelEnv,
  transition: Awaited<ReturnType<WasmKernelHost["step"]>>,
): StepMethodResult {
  if (transition.status === "ok" && transition.output !== undefined) {
    return {
      status: "ok",
      env,
      output: transition.output,
      stateDigest: transition.stateDigest,
      summary: transition.summary,
    };
  }
  return {
    status: "rejected",
    env,
    rejection: transition.rejection ?? { code: "rejected" },
    stateDigest: transition.stateDigest,
    summary: transition.summary,
  };
}

function makeInitialCommandLog(
  topologyName: string,
  stateDigest: string,
  ledger: StoredProjection["summary"]["ledger"],
): CommandLogSchema {
  return {
    topology_name: topologyName,
    seed: 0,
    fault_bps: 0,
    entries: [],
    final_state_digest: stateDigest,
    final_ledger: ledger,
  };
}

function normalizeConfig(input: {
  readonly verifyMachine?: RunConfig["verifyMachine"];
  readonly allowLocalVerify?: boolean;
  readonly autoDispatchAgents?: boolean;
  readonly doctrineText?: string | null;
  readonly profileModels?: ProfileModelMap;
}): RunConfig {
  return {
    verifyMachine: input.verifyMachine ?? null,
    allowLocalVerify: input.allowLocalVerify ?? false,
    autoDispatchAgents: input.autoDispatchAgents ?? false,
    doctrineText: input.doctrineText ?? null,
    profileModels: input.profileModels === undefined ? {} : structuredClone(input.profileModels),
  };
}

function toWasmCompactionAction(action: CompactionActionInput, tick: number): KernelJsonObject {
  if (action.action === "checkpoint_and_rotate") {
    return {
      action: "checkpoint_and_rotate",
      replacement_agent_id: action.replacementAgentId,
      note_ref: action.noteRef ?? `checkpoint:${tick}`,
      board_id: action.boardId ?? null,
    };
  }
  return { action: "session_compacted" };
}

function appendCheckpointRecord(
  existing: StoredProjection["checkpoints"],
  checkpoint:
    | {
        readonly agentId: string;
        readonly action: CompactionActionInput;
        readonly notes: string;
      }
    | undefined,
  transition: Awaited<ReturnType<WasmKernelHost["step"]>>,
  config: RunConfig,
  tick: number,
): StoredProjection["checkpoints"] {
  if (checkpoint === undefined || transition.status !== "ok") {
    return [...existing];
  }
  const { agentId, action, notes } = checkpoint;
  const bootstrap = extractCompactionBootstrap(
    transition.doctrineRev,
    transition.summary,
    agentId,
    action,
    config.doctrineText,
    notes.length > 0 ? [notes] : [],
  );
  const noteRef =
    action.action === "checkpoint_and_rotate"
      ? (action.noteRef ?? `checkpoint:${tick}`)
      : `compaction:${tick}`;
  const boardId = action.action === "checkpoint_and_rotate" ? (action.boardId ?? null) : null;
  return [
    ...existing,
    {
      agentId,
      replacementAgentId: bootstrap.targetAgentId,
      noteRef,
      notes,
      doctrineRev: transition.doctrineRev,
      workNodes: bootstrap.handedOffWorkNodes,
      boardId,
      recordedAtTick: tick,
    },
  ];
}

function callerAgentSession(ctx: Ctx<PiRoamPrincipal>): SessionId | undefined {
  if (ctx.principal === undefined) {
    return undefined;
  }
  const caller = callerOfPrincipal(ctx.principal);
  return caller.kind === "agent" ? caller.session : undefined;
}

/** Serves the `igouss.arbiter.run` thing kind on the server facet. */
export function serveArbiterRun(
  host: FacetHost<PiRoamPrincipal>,
  kernelHost: WasmKernelHost,
  dispatcher?: RunRequestDispatcher,
): void {
  thingServer(host, ArbiterRun, {
    policy: { restrict: {} },
    implement: ({ thing, workspace, granted, self }) => {
      const store = self.get(ArbiterStore, {});
      const projectionQuery = self.liveQuery(store.projection.of, { run: thing }, { first: 1 });
      const pendingQuery = self.liveQuery(store.pendingRequests.of, { run: thing }, { first: 1 });
      const peerBindingsQuery = self.liveQuery(
        store.peerBindings.ofRun,
        { run: thing },
        { first: 256 },
      );
      const projection = self.derive(
        [projectionQuery],
        ([{ rows }]) => rows[0] ?? EMPTY_PROJECTION,
      );

      const assertGovernIfNeeded = (command: KernelJsonObject): void => {
        if (isGovernanceCommand(command) && !granted.has("govern")) {
          throw forbidden(`arbiter: command "${String(command.cmd)}" requires the govern tick`, {
            message: messages.message("governRequired"),
          });
        }
      };

      const bindPeerSessionInternal = (
        peerId: string,
        session: SessionId | null,
        ctx: Ctx<PiRoamPrincipal>,
      ): Promise<PeerBindingsMap> =>
        kernelHost.enqueueRun(thing, () =>
          store.setPeerBinding({ run: thing, peerId, session }, ctx),
        );

      const autoBindCallerIfAgent = async (
        peerId: string,
        ctx: Ctx<PiRoamPrincipal>,
      ): Promise<void> => {
        const session = callerAgentSession(ctx);
        if (session !== undefined && peerId.length > 0) {
          await bindPeerSessionInternal(peerId, session, ctx);
        }
      };

      const executeCommittedStep = async (
        commandOrBuilder: KernelJsonObject | ((tick: number) => KernelJsonObject),
        explicitEnv: KernelEnv | undefined,
        ctx: Ctx<PiRoamPrincipal>,
        options: {
          readonly dispatchDepth?: number;
          readonly checkpoint?: {
            readonly agentId: string;
            readonly action: CompactionActionInput;
            readonly notes: string;
          };
        } = {},
      ): Promise<{
        readonly result: StepMethodResult;
        readonly doctrineRev: number;
        readonly config: RunConfig;
      }> => {
        const dispatchDepth = options.dispatchDepth ?? 0;
        const outcome = await kernelHost.enqueueRun(thing, async () => {
          const current = await store.getRun({ run: thing }, ctx);
          if (current === null) {
            throw new Error(`arbiter: run ${thing} store state is not initialized`);
          }

          const env = resolveNextEnv(current.projection.clock, current.commandLog, explicitEnv);
          const command =
            typeof commandOrBuilder === "function" ? commandOrBuilder(env.now) : commandOrBuilder;
          const transition = await kernelHost.step(current.kernelState, command, env);
          const pendingUpdate = updatePendingRequests(
            current.pendingRequests.items,
            command,
            transition.status,
            transition.output,
            env.now,
          );

          const nextLog: CommandLogSchema = {
            ...current.commandLog,
            entries: [
              ...current.commandLog.entries,
              {
                env,
                command: structuredClone(command),
                expectation: transition.status === "ok" ? "applied" : "rejected",
              },
            ],
            final_state_digest: transition.stateDigest,
            final_ledger: transition.summary.ledger,
          };

          const nextProjection: StoredProjection = {
            topologyName: current.projection.topologyName,
            schemaVersion: current.projection.schemaVersion,
            stage: transition.stage,
            doctrineRev: transition.doctrineRev,
            clock: transition.clock,
            stateDigest: transition.stateDigest,
            summary: transition.summary,
            checkpoints: appendCheckpointRecord(
              current.projection.checkpoints,
              options.checkpoint,
              transition,
              current.projection.config,
              env.now,
            ),
            config: current.projection.config,
            lastProblem: null,
          };

          await store.commitStep(
            {
              run: thing,
              kernelState: transition.stateJson,
              commandLog: nextLog,
              projection: nextProjection,
              pendingRequests: { items: pendingUpdate.items },
            },
            ctx,
          );

          return {
            result: toStepMethodResult(env, transition),
            doctrineRev: transition.doctrineRev,
            summary: transition.summary,
            peerBindings: current.peerBindings,
            added: pendingUpdate.added,
            config: current.projection.config,
          };
        });

        if (
          dispatcher !== undefined &&
          dispatchDepth < MAX_DISPATCH_DEPTH &&
          outcome.added.length > 0
        ) {
          await dispatcher.dispatchAdded({
            run: thing,
            workspace,
            added: outcome.added,
            config: outcome.config,
            summary: outcome.summary,
            peerBindings: outcome.peerBindings,
            self,
            ctx,
            executeKernelStep: async (cmd, env) => {
              const nested = await executeCommittedStep(cmd, env, ctx, {
                dispatchDepth: dispatchDepth + 1,
              });
              return nested.result;
            },
            bindPeer: (peerId, session) => bindPeerSessionInternal(peerId, session, ctx),
            updatePendingRequest: (requestId, update) =>
              kernelHost.enqueueRun(thing, async () => {
                const latest = await store.getRun({ run: thing }, ctx);
                if (latest === null) {
                  return;
                }
                const items =
                  update.action === "remove"
                    ? latest.pendingRequests.items.filter((item) => item.id !== requestId)
                    : latest.pendingRequests.items.map((item) =>
                        item.id === requestId
                          ? {
                              ...item,
                              dispatchStatus: update.dispatchStatus,
                              lastError: update.lastError,
                            }
                          : item,
                      );
                await store.setPendingRequests({ run: thing, pendingRequests: { items } }, ctx);
              }),
          });
        }

        return {
          result: outcome.result,
          doctrineRev: outcome.doctrineRev,
          config: outcome.config,
        };
      };

      const runStep = async (
        command: KernelJsonObject,
        explicitEnv: KernelEnv | undefined,
        ctx: Ctx<PiRoamPrincipal>,
      ): Promise<StepMethodResult> =>
        (await executeCommittedStep(command, explicitEnv, ctx)).result;

      return {
        topologyName: () => self.derive([projection], ([p]) => p.topologyName),
        schemaVersion: () => self.derive([projection], ([p]) => p.schemaVersion),
        stage: () => self.derive([projection], ([p]) => p.stage),
        doctrineRev: () => self.derive([projection], ([p]) => p.doctrineRev),
        clock: () => self.derive([projection], ([p]) => p.clock),
        stateDigest: () => self.derive([projection], ([p]) => p.stateDigest),
        summary: () => self.derive([projection], ([p]) => p.summary),
        pendingRequests: () => self.derive([pendingQuery], ([{ rows }]) => rows[0]?.items ?? []),
        checkpoints: () => self.derive([projection], ([p]) => p.checkpoints),
        peerBindings: () =>
          self.derive([peerBindingsQuery], ([{ rows }]) => {
            const bindings: Record<string, SessionId> = {};
            for (const row of rows) {
              bindings[row.peerId] = row.session;
            }
            return bindings;
          }),
        config: () => self.derive([projection], ([p]) => p.config),
        lastProblem: () => self.derive([projection], ([p]) => p.lastProblem),

        decide: async ({ command, env: explicitEnv }, ctx) => {
          const parsed = parseCommandInput(command);
          const current = await store.getRun({ run: thing }, ctx);
          if (current === null) {
            throw new Error(`arbiter: run ${thing} store state is not initialized`);
          }
          const env = resolveNextEnv(current.projection.clock, current.commandLog, explicitEnv);
          const transition = await kernelHost.decide(current.kernelState, parsed, env);
          return toStepMethodResult(env, transition);
        },

        step: ({ command, env: explicitEnv }, ctx) => {
          const parsed = parseCommandInput(command);
          assertGovernIfNeeded(parsed);
          return runStep(parsed, explicitEnv, ctx);
        },

        setStage: ({ stage, doctrineRev, reason, env: explicitEnv }, ctx) =>
          runStep(
            {
              cmd: "set_stage",
              to: stage,
              doctrine_rev: doctrineRev,
              reason: reason ?? null,
            },
            explicitEnv,
            ctx,
          ),

        polishWorkGraph: ({ env: explicitEnv }, ctx) =>
          runStep({ cmd: "mark_work_graph_polished" }, explicitEnv, ctx),

        claimWork: async (
          { nodeId, agentId, lockScopes, ttlTicks, reason, env: explicitEnv },
          ctx,
        ) => {
          const result = await runStep(
            {
              cmd: "claim_work",
              node_id: nodeId,
              agent_id: agentId,
              extra_scopes: lockScopes ?? [],
              ttl_ticks: ttlTicks ?? 20,
              reason: reason ?? "pi-roam claimWork",
            },
            explicitEnv,
            ctx,
          );
          if (result.status === "ok") {
            await autoBindCallerIfAgent(agentId, ctx);
          }
          return result;
        },

        completeWorkNode: async ({ nodeId, agentId, env: explicitEnv }, ctx) => {
          const result = await runStep(
            {
              cmd: "complete_work_node",
              node_id: nodeId,
              agent_id: agentId,
            },
            explicitEnv,
            ctx,
          );
          if (result.status === "ok") {
            await autoBindCallerIfAgent(agentId, ctx);
          }
          return result;
        },

        complete: ({ jobId, outcome, env: explicitEnv }, ctx) =>
          runStep(
            {
              cmd: "complete",
              job_id: jobId,
              outcome:
                outcome.status === "succeeded"
                  ? {
                      status: "succeeded",
                      output_ref: outcome.output_ref,
                      actual_cost: outcome.actual_cost,
                      modified_scopes: outcome.modified_scopes ?? [],
                    }
                  : outcome,
            },
            explicitEnv,
            ctx,
          ),

        boardPost: async (
          {
            boardId,
            entryId,
            author,
            topic,
            signalKind,
            mentions,
            ritualTag,
            bodyRef,
            env: explicitEnv,
          },
          ctx,
        ) => {
          const result = await runStep(
            {
              cmd: "board_post",
              board_id: boardId,
              entry_id: entryId,
              author,
              topic,
              ...(signalKind === undefined || signalKind === null
                ? {}
                : { signal_kind: signalKind }),
              mentions: mentions ?? [],
              ritual_tag: ritualTag ?? null,
              body_ref: bodyRef,
            },
            explicitEnv,
            ctx,
          );
          if (result.status === "ok") {
            await autoBindCallerIfAgent(author, ctx);
          }
          return result;
        },

        boardSubscribe: async ({ boardId, subscriber, topics, env: explicitEnv }, ctx) => {
          const result = await runStep(
            {
              cmd: "board_subscribe",
              board_id: boardId,
              subscriber_id: subscriber,
              topics,
            },
            explicitEnv,
            ctx,
          );
          if (result.status === "ok") {
            await autoBindCallerIfAgent(subscriber, ctx);
          }
          return result;
        },

        boardUnsubscribe: ({ boardId, subscriber, topics, env: explicitEnv }, ctx) =>
          runStep(
            {
              cmd: "board_unsubscribe",
              board_id: boardId,
              subscriber_id: subscriber,
              topics: topics ?? [],
            },
            explicitEnv,
            ctx,
          ),

        boardOpenTask: ({ boardId, taskId, env: explicitEnv }, ctx) =>
          runStep(
            {
              cmd: "board_open_task",
              board_id: boardId,
              task_id: taskId,
            },
            explicitEnv,
            ctx,
          ),

        boardClaim: async ({ boardId, taskId, claimant, env: explicitEnv }, ctx) => {
          const result = await runStep(
            {
              cmd: "board_claim",
              board_id: boardId,
              task_id: taskId,
              claimant,
            },
            explicitEnv,
            ctx,
          );
          if (result.status === "ok") {
            await autoBindCallerIfAgent(claimant, ctx);
          }
          return result;
        },

        bindPeerSession: ({ peerId, session }, ctx) =>
          bindPeerSessionInternal(peerId, session, ctx),

        confirmDoctrineReload: ({ agentId, doctrineRev, env: explicitEnv }, ctx) =>
          runStep(
            {
              cmd: "confirm_doctrine_reload",
              agent_id: agentId,
              doctrine_rev: doctrineRev,
            },
            explicitEnv,
            ctx,
          ),

        recordAdversarialReview: (
          { itemId, reviewerId, reviewerLineage, verdict, env: explicitEnv },
          ctx,
        ) =>
          runStep(
            {
              cmd: "record_adversarial_review",
              item_id: itemId,
              reviewer_id: reviewerId,
              reviewer_lineage: reviewerLineage ?? null,
              verdict,
            },
            explicitEnv,
            ctx,
          ),

        handleCompaction: async (
          { agentId, action, env: explicitEnv },
          ctx,
        ): Promise<HandleCompactionResult> => {
          const notes = action.checkpointNotes ?? "";
          const { result, doctrineRev, config } = await executeCommittedStep(
            (tick) => ({
              cmd: "handle_compaction",
              agent_id: agentId,
              action: toWasmCompactionAction(action, tick),
            }),
            explicitEnv,
            ctx,
            {
              checkpoint: { agentId, action, notes },
            },
          );
          const bootstrap = extractCompactionBootstrap(
            doctrineRev,
            result.summary,
            agentId,
            action,
            config.doctrineText,
            notes.length > 0 ? [notes] : [],
          );
          return { step: result, bootstrap };
        },

        applyPatch: ({ op, approval, env: explicitEnv }, ctx) =>
          runStep(
            {
              cmd: "apply_patch",
              op,
              approval,
            },
            explicitEnv,
            ctx,
          ),

        configure: async (changes, ctx) => {
          const current = await store.getRun({ run: thing }, ctx);
          if (current === null) {
            throw new Error(`arbiter: run ${thing} store state is not initialized`);
          }
          const nextConfig: RunConfig = {
            verifyMachine:
              changes.verifyMachine === undefined
                ? current.projection.config.verifyMachine
                : changes.verifyMachine,
            allowLocalVerify:
              changes.allowLocalVerify ?? current.projection.config.allowLocalVerify,
            autoDispatchAgents:
              changes.autoDispatchAgents ?? current.projection.config.autoDispatchAgents,
            doctrineText:
              changes.doctrineText === undefined
                ? current.projection.config.doctrineText
                : changes.doctrineText,
            profileModels:
              changes.profileModels === undefined
                ? current.projection.config.profileModels
                : structuredClone(changes.profileModels),
          };
          await store.setConfig({ run: thing, config: nextConfig }, ctx);
          return nextConfig;
        },

        reset: (_args, ctx) =>
          kernelHost.enqueueRun(thing, async () => {
            const current = await store.getRun({ run: thing }, ctx);
            if (current === null) {
              throw new Error(`arbiter: run ${thing} store state is not initialized`);
            }
            const initialized = await kernelHost.initializeTopology(current.topology.topologyJson);
            await store.commitStep(
              {
                run: thing,
                kernelState: initialized.stateJson,
                commandLog: makeInitialCommandLog(
                  initialized.topologyName,
                  initialized.stateDigest,
                  initialized.summary.ledger,
                ),
                projection: {
                  topologyName: initialized.topologyName,
                  schemaVersion: initialized.schemaVersion,
                  stage: initialized.stage,
                  doctrineRev: initialized.doctrineRev,
                  clock: initialized.clock,
                  stateDigest: initialized.stateDigest,
                  summary: initialized.summary,
                  checkpoints: [],
                  config: current.projection.config,
                  lastProblem: null,
                },
                pendingRequests: { items: [] },
                clearPeerBindings: true,
              },
              ctx,
            );
            return initialized.summary;
          }),

        exportReplay: async (_args, ctx) => {
          const current = await store.getRun({ run: thing }, ctx);
          if (current === null) {
            throw new Error(`arbiter: run ${thing} store state is not initialized`);
          }
          return {
            topology: JSON.parse(current.topology.topologyJson) as KernelJsonObject,
            commandLog: structuredClone(current.commandLog),
            stateDigest: current.projection.stateDigest,
          };
        },
      };
    },

    making: async ({ thing, input }, ctx) => {
      const initialized = await kernelHost.initializeTopology(input.topologyJson);
      const store = await ctx.get(ArbiterStore, {});
      await store.initialize(
        {
          run: thing,
          topology: {
            topologyJson: initialized.topologyJson,
            topologyName: initialized.topologyName,
            schemaVersion: initialized.schemaVersion,
          },
          kernelState: initialized.stateJson,
          commandLog: makeInitialCommandLog(
            initialized.topologyName,
            initialized.stateDigest,
            initialized.summary.ledger,
          ),
          projection: {
            topologyName: initialized.topologyName,
            schemaVersion: initialized.schemaVersion,
            stage: initialized.stage,
            doctrineRev: initialized.doctrineRev,
            clock: initialized.clock,
            stateDigest: initialized.stateDigest,
            summary: initialized.summary,
            checkpoints: [],
            config: normalizeConfig(input),
            lastProblem: null,
          },
          pendingRequests: { items: [] },
        },
        ctx,
      );
    },

    deleted: async (thing, ctx) => {
      const store = await ctx.get(ArbiterStore, {});
      await store.clear({ run: thing }, ctx);
    },
  });
}
