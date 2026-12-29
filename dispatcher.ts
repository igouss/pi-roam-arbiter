import {
  type Ctx,
  callerKeyOf,
  type KindName,
  type PiRoamPrincipal,
  type Self,
  type SessionId,
  type Source,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import {
  callerOfPrincipal,
  makeWorkspace,
  ServerRuntime,
  Things,
} from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type {
  ArbiterRunId,
  BoardSignalKind,
  KernelEnv,
  KernelJsonObject,
  LockLeaseView,
  PeerBindingsMap,
  PendingRequestRecord,
  ProfileModelMap,
  RunConfig,
  RunSummary,
  StepMethodResult,
} from "./contract.ts";
import { arbiterPlugin } from "./plugin.ts";
import type { PendingRequestUpdate, RunRequestDispatcher } from "./run.ts";

const VERIFY_TIMEOUT_MS = 60_000;
const EXIT_CODE_TRANSIENT = 75;
const EXIT_CODE_REFUSED = 126;
const FAIL_FAST_TOPICS = ["dead_end", "interface_hazard", "pre_verify_pitch"] as const;
const VALID_THINKING_LEVELS = new Set<ThinkingLevel>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/** Outcome returned by running a single deterministic check command on a verification machine. */
export type VerifyCheckExecOutcome =
  | {
      readonly ok: true;
      readonly exitCode: number;
      readonly output: string;
      readonly modifiedScopes?: readonly string[];
      readonly actualCost?: number;
    }
  | {
      readonly ok: false;
      readonly failureClass: "transient" | "permanent" | "refused";
      readonly reason: string;
    };

/** Host-side capability ports wrapped by `AdapterDispatcher` (`req:plugin.host_request_bridge`). */
export interface HostPorts {
  inspectMachine(args: {
    readonly workspace: WorkspaceId;
    readonly machine: MachineId;
    readonly self: Pick<Self<PiRoamPrincipal>, "get" | "registry">;
    readonly ctx: Ctx<PiRoamPrincipal>;
  }): Promise<{ readonly kind: KindName } | undefined>;

  execVerifyCheck(args: {
    readonly workspace: WorkspaceId;
    readonly machine: MachineId;
    readonly check: string;
    readonly self: Pick<Self<PiRoamPrincipal>, "get" | "registry">;
    readonly ctx: Ctx<PiRoamPrincipal>;
  }): Promise<VerifyCheckExecOutcome>;

  wakeSubscriber(args: {
    readonly run: ArbiterRunId;
    readonly workspace: WorkspaceId;
    readonly boardId: string;
    readonly entryId: string;
    readonly subscriberId: string;
    readonly resolvedSession: SessionId;
    readonly author: string;
    readonly topic: string;
    readonly signalKind: BoardSignalKind | null;
    readonly bodyRef: string;
    readonly directMention: boolean;
    readonly requestId: string;
    readonly self: Pick<Self<PiRoamPrincipal>, "get" | "registry">;
    readonly ctx: Ctx<PiRoamPrincipal>;
  }): Promise<void>;

  spawnAgent(args: {
    readonly run: ArbiterRunId;
    readonly workspace: WorkspaceId;
    readonly jobId: string;
    readonly operatorId: string;
    readonly capabilityProfile: string;
    readonly labLineage: string;
    readonly reasoningEffort: string | null;
    readonly coordinationStyle: string | null;
    readonly modelChoice: ModelChoice | undefined;
    readonly activeLocks: readonly LockLeaseView[];
    readonly boardIds: readonly string[];
    readonly item: KernelJsonObject;
    readonly verifyMachine: MachineId | null;
    readonly self: Pick<Self<PiRoamPrincipal>, "get" | "registry">;
    readonly ctx: Ctx<PiRoamPrincipal>;
  }): Promise<{ readonly session: SessionId }>;
}

interface DispatchItemContext {
  readonly run: ArbiterRunId;
  readonly workspace: WorkspaceId;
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
  readonly updatePendingRequest: (requestId: string, update: PendingRequestUpdate) => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asSignalKind(value: unknown): BoardSignalKind | null {
  switch (value) {
    case "note":
    case "dead_end":
    case "interface_hazard":
    case "pre_verify_pitch":
    case "handoff":
    case "ritual_feedback":
      return value;
    default:
      return null;
  }
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      out.push(item);
    }
  }
  return out;
}

function asRecord(value: unknown): KernelJsonObject {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as KernelJsonObject;
  }
  return {};
}

function failureClassForExitCode(exitCode: number): "transient" | "permanent" | "refused" {
  if (exitCode === EXIT_CODE_TRANSIENT) {
    return "transient";
  }
  if (exitCode === EXIT_CODE_REFUSED) {
    return "refused";
  }
  return "permanent";
}

function withServerRoot<T>(
  self: Pick<Self<PiRoamPrincipal>, "registry">,
  ctx: Ctx<PiRoamPrincipal>,
  fn: (rootCtx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
  try {
    const runtime = self.registry(ServerRuntime);
    return runtime.value.host.root(fn, ctx);
  } catch {
    return fn(ctx);
  }
}

function checksForRequest(record: PendingRequestRecord): string[] {
  if (record.requestKind === "run_verify_gate") {
    return asStringArray(record.request.required_checks);
  }
  const item = asRecord(record.request.item);
  const payloadRef = asString(item.payload_ref).trim();
  return payloadRef.length > 0 ? [payloadRef] : [];
}

function resolveModelChoice(
  profileModels: ProfileModelMap,
  capabilityProfile: string,
  reasoningEffort: string | null,
): ModelChoice | undefined {
  const configured = profileModels[capabilityProfile];
  if (configured === undefined) {
    return undefined;
  }
  if (reasoningEffort !== null && VALID_THINKING_LEVELS.has(reasoningEffort as ThinkingLevel)) {
    return {
      ...configured,
      thinking: reasoningEffort as ThinkingLevel,
    };
  }
  return configured;
}

function boardIdsFromSummary(summary: RunSummary): string[] {
  const ids = new Set<string>();
  for (const sub of summary.boardSubscriptions) {
    ids.add(sub.boardId);
  }
  for (const entry of summary.recentBoardEntries) {
    ids.add(entry.boardId);
  }
  return [...ids].sort();
}

function formatSpawnPrompt(args: {
  readonly run: ArbiterRunId;
  readonly jobId: string;
  readonly operatorId: string;
  readonly capabilityProfile: string;
  readonly labLineage: string;
  readonly reasoningEffort: string | null;
  readonly coordinationStyle: string | null;
  readonly activeLocks: readonly LockLeaseView[];
  readonly boardIds: readonly string[];
  readonly item: KernelJsonObject;
}): string {
  const lines = [
    `Arbiter RunAgent job ${args.jobId} on operator ${args.operatorId} (run ${args.run}).`,
    `Profile: ${args.capabilityProfile || "default"} (lineage: ${args.labLineage || "unspecified"}, effort: ${args.reasoningEffort ?? "default"}, style: ${args.coordinationStyle ?? "default"}).`,
    `WorkItem: ${JSON.stringify(args.item)}`,
  ];
  if (args.activeLocks.length > 0) {
    const roster = args.activeLocks
      .map((lock) => `${lock.scope} -> ${lock.owner} (expires@${lock.expiresAt})`)
      .join("; ");
    lines.push(`Active sibling ResourceLocks: ${roster}`);
  }
  if (args.boardIds.length > 0) {
    lines.push(
      `Boards (${args.boardIds.join(", ")}): post fail-fast signals (dead_end, interface_hazard, pre_verify_pitch) and @mention sibling owners before touching shared interfaces.`,
    );
  }
  return lines.join("\n");
}

function formatWakePrompt(args: {
  readonly run: ArbiterRunId;
  readonly boardId: string;
  readonly entryId: string;
  readonly author: string;
  readonly topic: string;
  readonly signalKind: BoardSignalKind | null;
  readonly bodyRef: string;
  readonly directMention: boolean;
}): string {
  const header = `[Arbiter board:${args.boardId}] ${args.signalKind ?? "note"} on topic "${args.topic}" from ${args.author || "peer"}${args.directMention ? " (direct @mention)" : ""}`;
  return [
    header,
    `Entry: ${args.entryId}`,
    ...(args.bodyRef.length > 0 ? [`Payload: ${args.bodyRef}`] : []),
    `Run: ${args.run}`,
  ].join("\n");
}

/** Default Pi Roam host-port implementation using `reachMachine`, `makeWorkspace`, and `SessionControl`. */
export function createPiRoamHostPorts(): HostPorts {
  return {
    async inspectMachine({ workspace, machine, self, ctx }) {
      const things = self.get(Things, {});
      const answer = await things.answerOf(
        {
          workspace,
          thing: machine,
          callerKey: callerKeyOf({ kind: "server" }),
        },
        ctx,
      );
      return answer === null ? undefined : { kind: answer.kind };
    },

    async execVerifyCheck({ workspace, machine, check, self, ctx }) {
      const things = self.get(Things, {});
      const keep = self.registry(MachineConnections).value;
      const host = await reachMachine(things, keep, workspace, machine, ctx);
      if (host === undefined) {
        return {
          ok: false,
          failureClass: "transient",
          reason: `verifyMachine ${machine} is unreachable`,
        };
      }
      const chunks: string[] = [];
      const result = await host.env.exec(
        check,
        {
          timeout: VERIFY_TIMEOUT_MS,
          onOutput: (text) => {
            chunks.push(text);
          },
        },
        ctx,
      );
      if (!result.ok) {
        return {
          ok: false,
          failureClass: "transient",
          reason: `${result.error.code}: ${result.error.message}`,
        };
      }
      return {
        ok: true,
        exitCode: result.value.exitCode,
        output: chunks.join(""),
      };
    },

    wakeSubscriber({
      run,
      boardId,
      entryId,
      resolvedSession,
      author,
      topic,
      signalKind,
      bodyRef,
      directMention,
      requestId,
      self,
      ctx,
    }) {
      return withServerRoot(self, ctx, async (rootCtx) => {
        const control = await rootCtx.get(SessionControl, {
          session: resolvedSession,
        });
        await control.send(
          {
            text: formatWakePrompt({
              run,
              boardId,
              entryId,
              author,
              topic,
              signalKind,
              bodyRef,
              directMention,
            }),
            author: { kind: "plugin", plugin: arbiterPlugin.name, name: "Arbiter" },
            requestId,
            whenBusy: "followUp",
          },
          rootCtx,
        );
      });
    },

    spawnAgent({
      run,
      workspace,
      jobId,
      operatorId,
      capabilityProfile,
      labLineage,
      reasoningEffort,
      coordinationStyle,
      modelChoice,
      activeLocks,
      boardIds,
      item,
      verifyMachine,
      self,
      ctx,
    }) {
      return withServerRoot(self, ctx, async (rootCtx) => {
        const things = self.get(Things, {});
        const caller = ctx.principal === undefined ? undefined : callerOfPrincipal(ctx.principal);
        const by: Source =
          caller?.kind === "person"
            ? caller
            : { kind: "person", person: await things.owner({}, rootCtx) };
        const made = await makeWorkspace(
          things,
          SessionWorkspace,
          {
            workspace,
            name: `Arbiter ${operatorId} (${jobId})`,
            input: {
              ...(verifyMachine === null
                ? {}
                : { location: { kind: "scratch" as const, machine: verifyMachine } }),
              ...(modelChoice === undefined ? {} : { model: modelChoice }),
            },
            by,
          },
          rootCtx,
        );
        const session = made.workspace as unknown as SessionId;
        const control = await rootCtx.get(SessionControl, { session });
        await control.send(
          {
            text: formatSpawnPrompt({
              run,
              jobId,
              operatorId,
              capabilityProfile,
              labLineage,
              reasoningEffort,
              coordinationStyle,
              activeLocks,
              boardIds,
              item,
            }),
            author: { kind: "plugin", plugin: arbiterPlugin.name, name: "Arbiter" },
            requestId: `arbiter:agent:${run}:${jobId}`,
            whenBusy: "followUp",
          },
          rootCtx,
        );
        return { session };
      });
    },
  };
}

/**
 * Host-side bridge dispatching outbound `arbiter-core` requests into Pi Roam host ports
 * without moving domain logic out of `arbiter_wasm.wasm` (`req:plugin.host_request_bridge`).
 */
export class AdapterDispatcher implements RunRequestDispatcher {
  readonly #ports: HostPorts;

  constructor(ports: HostPorts) {
    this.#ports = ports;
  }

  async dispatchAdded(args: Parameters<RunRequestDispatcher["dispatchAdded"]>[0]): Promise<void> {
    const itemCtx: DispatchItemContext = {
      run: args.run,
      workspace: args.workspace,
      config: args.config,
      summary: args.summary,
      peerBindings: args.peerBindings,
      self: args.self,
      ctx: args.ctx,
      executeKernelStep: args.executeKernelStep,
      bindPeer: args.bindPeer,
      updatePendingRequest: args.updatePendingRequest,
    };

    for (const record of args.added) {
      await this.#dispatchOne(record, itemCtx);
    }
  }

  #dispatchOne(record: PendingRequestRecord, dctx: DispatchItemContext): Promise<void> {
    switch (record.requestKind) {
      case "run_verify_gate":
      case "run_fast":
        return this.#dispatchVerification(record, dctx);
      case "wake_subscriber":
        return this.#dispatchWake(record, dctx);
      case "run_agent":
        return this.#dispatchAgent(record, dctx);
      default:
        // `reload_doctrine`, `mine_rituals`, and `synthesize_fast_op` remain pending for explicit review.
        return Promise.resolve();
    }
  }

  async #completeFailure(
    jobId: string,
    failureClass: "transient" | "permanent" | "refused",
    reason: string,
    dctx: DispatchItemContext,
  ): Promise<void> {
    await dctx.executeKernelStep({
      cmd: "complete",
      job_id: jobId,
      outcome: { status: "failed", class: failureClass, reason },
    });
  }

  async #runChecks(
    checks: readonly string[],
    machine: MachineId,
    dctx: DispatchItemContext,
  ): Promise<
    | { readonly ok: true; readonly totalCost: number; readonly modifiedScopes: string[] }
    | {
        readonly ok: false;
        readonly failureClass: "transient" | "permanent" | "refused";
        readonly reason: string;
      }
  > {
    let totalCost = 0;
    const modifiedScopes: string[] = [];
    for (const check of checks) {
      const outcome = await this.#ports.execVerifyCheck({
        workspace: dctx.workspace,
        machine,
        check,
        self: dctx.self,
        ctx: dctx.ctx,
      });
      if (!outcome.ok) {
        return {
          ok: false,
          failureClass: outcome.failureClass,
          reason: outcome.reason,
        };
      }
      if (outcome.exitCode !== 0) {
        return {
          ok: false,
          failureClass: failureClassForExitCode(outcome.exitCode),
          reason: `Check "${check}" exited with code ${outcome.exitCode}${
            outcome.output.length > 0 ? `: ${outcome.output.trim()}` : ""
          }`,
        };
      }
      totalCost += outcome.actualCost ?? 0;
      if (outcome.modifiedScopes !== undefined) {
        for (const scope of outcome.modifiedScopes) {
          modifiedScopes.push(scope);
        }
      }
    }
    return { ok: true, totalCost, modifiedScopes };
  }

  async #dispatchVerification(
    record: PendingRequestRecord,
    dctx: DispatchItemContext,
  ): Promise<void> {
    const machine = dctx.config.verifyMachine;
    if (machine === null) {
      return;
    }
    const jobId = asString(record.request.job_id) || record.id;
    try {
      const machineInfo = await this.#ports.inspectMachine({
        workspace: dctx.workspace,
        machine,
        self: dctx.self,
        ctx: dctx.ctx,
      });
      if (machineInfo === undefined) {
        await this.#completeFailure(jobId, "transient", `verifyMachine ${machine} not found`, dctx);
        return;
      }
      if (machineInfo.kind === ThisDevice.name && !dctx.config.allowLocalVerify) {
        await this.#completeFailure(
          jobId,
          "refused",
          "Local verification on This device refused (allowLocalVerify is false)",
          dctx,
        );
        return;
      }

      const checkOutcome = await this.#runChecks(checksForRequest(record), machine, dctx);
      if (!checkOutcome.ok) {
        await this.#completeFailure(jobId, checkOutcome.failureClass, checkOutcome.reason, dctx);
        return;
      }

      const stepRes = await dctx.executeKernelStep({
        cmd: "complete",
        job_id: jobId,
        outcome: {
          status: "succeeded",
          output_ref: `verified:${jobId}`,
          actual_cost: checkOutcome.totalCost,
          modified_scopes: checkOutcome.modifiedScopes,
        },
      });
      if (stepRes.status === "rejected" && stepRes.rejection.code === "lock_violation") {
        await this.#completeFailure(
          jobId,
          "refused",
          `lock_violation: ${String(stepRes.rejection.scope ?? "unauthorized scope")}`,
          dctx,
        );
      }
    } catch (error) {
      await dctx.updatePendingRequest(record.id, {
        action: "status",
        dispatchStatus: "failed",
        lastError: errorMessage(error),
      });
    }
  }

  async #dispatchWake(record: PendingRequestRecord, dctx: DispatchItemContext): Promise<void> {
    const boardId = asString(record.request.board_id);
    const entryId = asString(record.request.entry_id);
    const subscriberId = asString(record.request.subscriber_id);
    const resolvedSession = dctx.peerBindings[subscriberId] ?? (subscriberId as SessionId);
    const requestId = `arbiter:wake:${dctx.run}:${boardId}:${entryId}:${subscriberId}`;
    try {
      await this.#ports.wakeSubscriber({
        run: dctx.run,
        workspace: dctx.workspace,
        boardId,
        entryId,
        subscriberId,
        resolvedSession,
        author: asString(record.request.author),
        topic: asString(record.request.topic),
        signalKind: asSignalKind(record.request.signal_kind),
        bodyRef: asString(record.request.body_ref),
        directMention: record.request.direct_mention === true,
        requestId,
        self: dctx.self,
        ctx: dctx.ctx,
      });
      await dctx.updatePendingRequest(record.id, { action: "remove" });
    } catch (error) {
      await dctx.updatePendingRequest(record.id, {
        action: "status",
        dispatchStatus: "failed",
        lastError: errorMessage(error),
      });
    }
  }

  async #dispatchAgent(record: PendingRequestRecord, dctx: DispatchItemContext): Promise<void> {
    if (!dctx.config.autoDispatchAgents) {
      return;
    }
    const operatorId = asString(record.request.operator_id);
    const capabilityProfile = asString(record.request.capability_profile);
    const reasoningEffort = asNullableString(record.request.reasoning_effort);
    const coordinationStyle = asNullableString(record.request.coordination_style);
    const modelChoice = resolveModelChoice(
      dctx.config.profileModels,
      capabilityProfile,
      reasoningEffort,
    );
    const boardIds = boardIdsFromSummary(dctx.summary);
    try {
      const spawned = await this.#ports.spawnAgent({
        run: dctx.run,
        workspace: dctx.workspace,
        jobId: asString(record.request.job_id) || record.id,
        operatorId,
        capabilityProfile,
        labLineage: asString(record.request.lab_lineage),
        reasoningEffort,
        coordinationStyle,
        modelChoice,
        activeLocks: dctx.summary.locks,
        boardIds,
        item: asRecord(record.request.item),
        verifyMachine: dctx.config.verifyMachine,
        self: dctx.self,
        ctx: dctx.ctx,
      });
      if (operatorId.length > 0) {
        await dctx.bindPeer(operatorId, spawned.session);
        const primaryBoard = boardIds[0];
        if (primaryBoard !== undefined && coordinationStyle === "message_board_peer") {
          await dctx.executeKernelStep({
            cmd: "board_subscribe",
            board_id: primaryBoard,
            subscriber_id: operatorId,
            topics: [...FAIL_FAST_TOPICS],
          });
        }
      }
      await dctx.updatePendingRequest(record.id, {
        action: "status",
        dispatchStatus: "dispatched",
        lastError: null,
      });
    } catch (error) {
      await dctx.updatePendingRequest(record.id, {
        action: "status",
        dispatchStatus: "failed",
        lastError: errorMessage(error),
      });
    }
  }
}
