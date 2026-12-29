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
  KernelEnv,
  KernelJsonObject,
  PendingRequestRecord,
  RunConfig,
  StepMethodResult,
} from "./contract.ts";
import { arbiterPlugin } from "./plugin.ts";
import type { PendingRequestUpdate, RunRequestDispatcher } from "./run.ts";

const VERIFY_TIMEOUT_MS = 60_000;
const EXIT_CODE_TRANSIENT = 75;
const EXIT_CODE_REFUSED = 126;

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
  readonly self: Pick<Self<PiRoamPrincipal>, "get" | "registry">;
  readonly ctx: Ctx<PiRoamPrincipal>;
  readonly executeKernelStep: (
    command: KernelJsonObject,
    explicitEnv?: KernelEnv,
  ) => Promise<StepMethodResult>;
  readonly updatePendingRequest: (requestId: string, update: PendingRequestUpdate) => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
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

    wakeSubscriber({ run, boardId, entryId, subscriberId, requestId, self, ctx }) {
      return withServerRoot(self, ctx, async (rootCtx) => {
        const control = await rootCtx.get(SessionControl, {
          session: subscriberId as SessionId,
        });
        await control.send(
          {
            text: `Arbiter board wakeup on ${boardId} (entry ${entryId}) for run ${run}.`,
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
            input:
              verifyMachine === null
                ? {}
                : { location: { kind: "scratch", machine: verifyMachine } },
            by,
          },
          rootCtx,
        );
        const session = made.workspace as unknown as SessionId;
        const control = await rootCtx.get(SessionControl, { session });
        await control.send(
          {
            text: [
              `Arbiter RunAgent job ${jobId} on operator ${operatorId} (run ${run}).`,
              `Profile: ${capabilityProfile || "default"} (lineage: ${labLineage || "unspecified"}).`,
              `WorkItem: ${JSON.stringify(item)}`,
            ].join("\n"),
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
      self: args.self,
      ctx: args.ctx,
      executeKernelStep: args.executeKernelStep,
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
    const requestId = `arbiter:wake:${dctx.run}:${boardId}:${entryId}:${subscriberId}`;
    try {
      await this.#ports.wakeSubscriber({
        run: dctx.run,
        workspace: dctx.workspace,
        boardId,
        entryId,
        subscriberId,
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
    try {
      await this.#ports.spawnAgent({
        run: dctx.run,
        workspace: dctx.workspace,
        jobId: asString(record.request.job_id) || record.id,
        operatorId: asString(record.request.operator_id),
        capabilityProfile: asString(record.request.capability_profile),
        labLineage: asString(record.request.lab_lineage),
        item: asRecord(record.request.item),
        verifyMachine: dctx.config.verifyMachine,
        self: dctx.self,
        ctx: dctx.ctx,
      });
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
