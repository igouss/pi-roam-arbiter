import {
  type Context,
  type JsonValue,
  type RequestId,
  type SessionId,
  SessionRequestWrites,
} from "@earendil-works/pi-roam/v1";
import {
  chord,
  type HookApi,
  hook,
  RequestSettled,
  type RequestSettledValue,
  raiseAsAgents,
  ToolTask,
  withRequestInvocation,
} from "@earendil-works/pi-roam/v1/worker";
import {
  ArbiterLockOverride,
  type ArbiterRunId,
  type LockLeaseView,
  type PeerBindingsMap,
  type RunSummary,
} from "./contract.ts";
import { arbiterPlugin } from "./plugin.ts";

/** Tools guarded against writing across an active sibling `ResourceLock`. */
const GUARDED_WRITE_TOOLS = new Set(["write", "edit"]);

/** Memo key stored in a parked tool call's Durable task. */
const LOCK_ASKED_MEMO = arbiterPlugin.id("lock-asked");

const MAX_TARGET_LEN = 2000;
const WHY_OVERRIDE =
  "This edit targets a path covered by an active sibling Arbiter ResourceLock. Approve to override, or reject to keep lock isolation.";

/** Kernel-projected state of a single held `ArbiterRun` observed by the worker harness. */
export interface ObservedArbiterRun {
  readonly run: ArbiterRunId;
  readonly stage: string;
  readonly clock: number;
  readonly summary: RunSummary;
  readonly peerBindings: PeerBindingsMap;
}

/** Conflict against an active kernel `ResourceLock` owned by another peer. */
export interface SiblingLockConflict {
  readonly run: ArbiterRunId;
  readonly scope: string;
  readonly owner: string;
  readonly target: string;
}

type LockAskedMemo = {
  readonly request: RequestId;
  readonly scope: string;
  readonly target: string;
};

function normalizePath(raw: string): string {
  return raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "");
}

function pathMatchesLockScope(targetPath: string, lockScope: string): boolean {
  const target = normalizePath(targetPath);
  const scope = normalizePath(lockScope);
  if (target.length === 0 || scope.length === 0) {
    return false;
  }
  if (target === scope) {
    return true;
  }
  if (target.startsWith(`${scope}/`) || scope.startsWith(`${target}/`)) {
    return true;
  }
  if (target.endsWith(`/${scope}`)) {
    return true;
  }
  return target.includes(`/${scope}/`);
}

function boundPeerIdsForSession(peerBindings: PeerBindingsMap, session: SessionId): Set<string> {
  const ids = new Set<string>([session]);
  for (const [peerId, boundSession] of Object.entries(peerBindings)) {
    if (boundSession === session) {
      ids.add(peerId);
    }
  }
  return ids;
}

function extractTargetPath(args: Record<string, unknown>): string | undefined {
  for (const key of ["path", "file_path", "filePath", "target"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

/**
 * Formats live kernel-projected orientation text injected into the session's system prompt
 * via `thingHarness` + `againWhen` (`inv:plugin.zero_domain_logic_in_ts`).
 */
export function formatLiveArbiterInstructions(
  session: SessionId,
  runs: readonly ObservedArbiterRun[],
): string | undefined {
  if (runs.length === 0) {
    return undefined;
  }
  const lines: string[] = [
    "Active Arbiter swarm runs visible in this session (live kernel projection):",
  ];
  for (const { run, stage, clock, summary, peerBindings } of runs) {
    const ownOwners = boundPeerIdsForSession(peerBindings, session);
    const ownPeers = [...ownOwners].filter((id) => id !== session);
    const openBreakers = summary.budgets
      .filter((pool) => pool.breaker === "open")
      .map((pool) => pool.id);
    const siblingLocks = summary.locks.filter((lock) => !ownOwners.has(lock.owner));
    const summaryParts = [
      `run=${run}`,
      `stage=${stage}`,
      `workGraph=${summary.polish}`,
      `clock=${clock}`,
      ...(ownPeers.length > 0 ? [`yourPeerId=${ownPeers.join(",")}`] : []),
      ...(summary.boardIds.length > 0 ? [`boards=[${summary.boardIds.join(",")}]`] : []),
      ...(openBreakers.length > 0 ? [`OPEN_BREAKERS=[${openBreakers.join(",")}]`] : []),
    ];
    lines.push(`- ${summaryParts.join(" | ")}`);
    if (siblingLocks.length > 0) {
      const lockText = siblingLocks
        .slice(0, 12)
        .map((lock: LockLeaseView) => `${lock.scope} (by ${lock.owner})`)
        .join(", ");
      lines.push(`  Active sibling locks (do not edit without coordination/approval): ${lockText}`);
    }
  }
  return lines.join("\n");
}

/**
 * Checks whether a `write`/`edit` tool call targets a path covered by an active sibling
 * `ResourceLock` projected by any held `ArbiterRun`.
 */
export function findSiblingLockConflict(
  session: SessionId,
  runs: readonly ObservedArbiterRun[],
  toolName: string,
  toolArgs: Record<string, unknown>,
): SiblingLockConflict | undefined {
  if (!GUARDED_WRITE_TOOLS.has(toolName)) {
    return undefined;
  }
  const target = extractTargetPath(toolArgs);
  if (target === undefined) {
    return undefined;
  }
  for (const { run, summary, peerBindings } of runs) {
    const ownOwners = boundPeerIdsForSession(peerBindings, session);
    for (const lock of summary.locks) {
      if (ownOwners.has(lock.owner)) {
        continue;
      }
      if (pathMatchesLockScope(target, lock.scope)) {
        return {
          run,
          scope: lock.scope,
          owner: lock.owner,
          target: target.slice(0, MAX_TARGET_LEN),
        };
      }
    }
  }
  return undefined;
}

function isAllow(result: JsonValue | undefined): boolean {
  return (
    typeof result === "object" && result !== null && "allow" in result && result.allow === true
  );
}

function approved({ status, result }: RequestSettledValue): boolean {
  return status === "resolved" && isAllow(result);
}

function refusalReason(
  { status }: Pick<RequestSettledValue, "status">,
  scope: string,
  owner: string,
): string {
  if (status === "expired") {
    return `Lock override request for "${scope}" (held by ${owner}) expired without approval.`;
  }
  if (status === "closed") {
    return `Lock override request for "${scope}" (held by ${owner}) was closed.`;
  }
  return `Lock override for "${scope}" (held by ${owner}) was declined.`;
}

async function withdrawRequest(
  session: SessionId,
  request: RequestId,
  context: Context,
): Promise<void> {
  try {
    await chord(async (ctx) => {
      await (await ctx.get(SessionRequestWrites, { session })).withdraw({ request }, ctx);
    }, context);
  } catch {
    // Only the open card stays if withdrawal fails; the tool decision stays enforced.
  }
}

async function checkPriorLockAsk(args: {
  readonly asked: LockAskedMemo;
  readonly conflict: SiblingLockConflict;
  readonly api: HookApi;
  readonly context: Context;
}): Promise<
  | { readonly done: true; readonly result: { readonly block: string } | undefined }
  | { readonly done: false }
> {
  if (args.asked.target !== args.conflict.target || args.asked.scope !== args.conflict.scope) {
    return {
      done: true,
      result: {
        block: `Target changed after lock override approval was requested (${args.conflict.scope} held by ${args.conflict.owner}).`,
      },
    };
  }
  const settled = await args.api.readSignal(RequestSettled, args.asked.request, args.context);
  if (settled?.kind !== "value") {
    return { done: false };
  }
  return {
    done: true,
    result: approved(settled.value)
      ? undefined
      : { block: refusalReason(settled.value, args.conflict.scope, args.conflict.owner) },
  };
}

async function raiseOrWaitLockOverride(args: {
  readonly callId: string;
  readonly toolName: string;
  readonly conflict: SiblingLockConflict;
  readonly asked: LockAskedMemo | undefined;
  readonly api: HookApi;
  readonly context: Context;
}) {
  const gated = {
    conversationId: args.api.conversationId,
    callId: args.callId,
    taskId: args.api.taskId,
  };
  const input = {
    run: args.conflict.run,
    scope: args.conflict.scope,
    owner: args.conflict.owner,
    tool: args.toolName,
    target: args.conflict.target,
  };
  let receipt: Awaited<ReturnType<typeof raiseAsAgents>>;
  try {
    receipt = await raiseAsAgents(
      ArbiterLockOverride,
      { input, why: WHY_OVERRIDE },
      withRequestInvocation(gated, args.context),
    );
  } catch (error) {
    if (args.asked === undefined) {
      throw error;
    }
    return { sleep: { signals: [RequestSettled.key(args.asked.request)] } };
  }
  if (args.asked === undefined) {
    await args.api.memo<LockAskedMemo>(
      LOCK_ASKED_MEMO,
      {
        request: receipt.request,
        scope: args.conflict.scope,
        target: args.conflict.target,
      },
      args.context,
    );
  }
  if (receipt.status !== "open" && receipt.status !== "resolved") {
    return {
      block: refusalReason({ status: receipt.status }, args.conflict.scope, args.conflict.owner),
    };
  }
  return { sleep: { signals: [RequestSettled.key(receipt.request)] } };
}

/**
 * Durable `beforeTool` hook enforcing sibling `ResourceLock` isolation before disk writes,
 * raising a native `ArbiterLockOverride` Pi Roam Inbox approval request when needed.
 */
export function createLockGuardHook(session: SessionId, runs: readonly ObservedArbiterRun[]) {
  return hook(ToolTask, {
    beforeTool: async (call, api, context) => {
      const asked = await api.memo<LockAskedMemo>(LOCK_ASKED_MEMO, context);
      const conflict = findSiblingLockConflict(
        session,
        runs,
        call.name,
        call.arguments as Record<string, unknown>,
      );
      if (conflict === undefined) {
        if (asked !== undefined) {
          await withdrawRequest(session, asked.request, context);
        }
        return undefined;
      }
      if (asked !== undefined) {
        const prior = await checkPriorLockAsk({ asked, conflict, api, context });
        if (prior.done) {
          return prior.result;
        }
      }
      return raiseOrWaitLockOverride({
        callId: call.id,
        toolName: call.name,
        conflict,
        asked,
        api,
        context,
      });
    },
  });
}
