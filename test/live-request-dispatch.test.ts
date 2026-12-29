import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  type Ctx,
  BACKGROUND_CONTEXT as ctx,
  type KindName,
  type PiRoamPrincipal,
  type Reference,
  type SessionId,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { ArbiterRun, type KernelJsonObject } from "../contract.ts";
import type { HostPorts, VerifyCheckExecOutcome } from "../dispatcher.ts";
import { arbiterPlugin } from "../plugin.ts";
import { createArbiterServerFacet } from "../server.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GONDOLIN_SANDBOX_ID = "01950000-0000-7000-8000-000000000001" as MachineId;
const LOCAL_MACHINE_ID = "01950000-0000-7000-8000-000000000002" as MachineId;
const GONDOLIN_KIND = "igouss.gondolin.sandbox" as KindName;
const SPAWNED_SESSION = "01950000-0000-7000-8000-000000000099" as SessionId;

function narrowGovern(ref: Reference<typeof ArbiterRun.contract>) {
  return withTicks(ref, "govern");
}
type GovernRef = NonNullable<ReturnType<typeof narrowGovern>>;

function makeTopologyJson(maxRetries: number): string {
  return JSON.stringify({
    schema_version: 1,
    name: "live-dispatch-test",
    stage: "execution_space",
    capability_profiles: [
      { id: "fast-transform", lab_lineage: "lab-c", context_budget: 16000 },
      { id: "frontier-reasoner", lab_lineage: "lab-a", context_budget: 128000 },
    ],
    operators: [
      { id: "ingress", kind: "ingress_gate" },
      { id: "router", kind: "triage_router" },
      { id: "fast", kind: "fast_op", capability_profile: "fast-transform" },
      { id: "agent", kind: "agent_op", capability_profile: "frontier-reasoner" },
      { id: "verify", kind: "verify_gate" },
      { id: "prod", kind: "protected_sink" },
    ],
    channels: [
      { id: "ch:in", from: "ingress", to: "router", item_kind: "WorkItem", capacity: 8 },
      { id: "ch:fast", from: "router", to: "fast", item_kind: "WorkItem", capacity: 8 },
      { id: "ch:agent", from: "router", to: "agent", item_kind: "WorkItem", capacity: 6 },
      { id: "ch:fast-verify", from: "fast", to: "verify", item_kind: "Candidate", capacity: 8 },
      { id: "ch:agent-verify", from: "agent", to: "verify", item_kind: "Candidate", capacity: 6 },
      { id: "ch:verify-prod", from: "verify", to: "prod", item_kind: "Verified", capacity: 8 },
    ],
    budget_pools: [
      {
        id: "main",
        spend_limit: 1000,
        burst_reserve: 150,
        open_threshold_bps: 8000,
        close_threshold_bps: 5500,
      },
    ],
    verify_policies: [
      {
        id: "gate-main",
        required_checks: ["npm run check"],
        max_retries: maxRetries,
      },
    ],
    work_nodes: [
      {
        id: "wn:dispatch",
        depends_on: [],
        lock_scope: "src/dispatch.ts",
        test_obligations: ["req:plugin.host_request_bridge"],
      },
    ],
    boards: [
      {
        id: "main-board",
        rate_limit_per_window: 20,
        window_ticks: 10,
        entry_ttl_ticks: 50,
        subscriptions: {
          "sess-alpha": ["alerts"],
          "sess-dormant": ["other"],
        },
      },
    ],
  });
}

function makeWorkItem(
  id: string,
  options: { readonly confidenceBps?: number; readonly attempt?: number } = {},
): KernelJsonObject {
  return {
    id,
    kind: "WorkItem",
    pattern: "pat:dispatch",
    payload_ref: `cas:${id}`,
    confidence_bps: options.confidenceBps ?? 9500,
    stakes: "low",
    attempt: options.attempt ?? 0,
    provenance: "fact",
    origin: "fast_only",
    author_lineage: null,
    reviewed_by_lineage: null,
    verified_policy_version: null,
    coalesced_ids: [],
    trace: [],
  };
}

interface MockRecorder {
  readonly execCalls: { readonly machine: MachineId; readonly check: string }[];
  readonly wakeCalls: {
    readonly boardId: string;
    readonly entryId: string;
    readonly subscriberId: string;
    readonly requestId: string;
  }[];
  readonly spawnCalls: { readonly jobId: string; readonly operatorId: string }[];
  execHandler: (machine: MachineId, check: string) => Promise<VerifyCheckExecOutcome>;
  readonly ports: HostPorts;
}

function createMockPorts(): MockRecorder {
  const execCalls: { machine: MachineId; check: string }[] = [];
  const wakeCalls: {
    boardId: string;
    entryId: string;
    subscriberId: string;
    requestId: string;
  }[] = [];
  const spawnCalls: { jobId: string; operatorId: string }[] = [];
  const recorder: MockRecorder = {
    execCalls,
    wakeCalls,
    spawnCalls,
    execHandler: () => Promise.resolve({ ok: true, exitCode: 0, output: "ok" }),
    ports: {
      inspectMachine: ({ machine }) => {
        if (machine === GONDOLIN_SANDBOX_ID) {
          return Promise.resolve({ kind: GONDOLIN_KIND });
        }
        if (machine === LOCAL_MACHINE_ID) {
          return Promise.resolve({ kind: ThisDevice.name });
        }
        return Promise.resolve(undefined);
      },
      execVerifyCheck: ({ machine, check }) => {
        execCalls.push({ machine, check });
        return recorder.execHandler(machine, check);
      },
      wakeSubscriber: ({ boardId, entryId, subscriberId, requestId }) => {
        wakeCalls.push({ boardId, entryId, subscriberId, requestId });
        return Promise.resolve();
      },
      spawnAgent: ({ jobId, operatorId }) => {
        spawnCalls.push({ jobId, operatorId });
        return Promise.resolve({ session: SPAWNED_SESSION });
      },
    },
  };
  return recorder;
}

async function advanceFastItemToVerifyQueue(
  ref: GovernRef,
  callCtx: Ctx<PiRoamPrincipal>,
  itemId: string,
  options: { readonly attempt?: number } = {},
): Promise<void> {
  await ref.step(
    { command: { cmd: "ingest", entry_id: "ingress", item: makeWorkItem(itemId, options) } },
    callCtx,
  );
  await ref.step({ command: { cmd: "step" } }, callCtx);
  const fastDispatch = await ref.step({ command: { cmd: "step" } }, callCtx);
  assert.equal(fastDispatch.status, "ok");
  const req0 = fastDispatch.output.requests[0];
  const jobId = typeof req0?.job_id === "string" ? req0.job_id : "";
  assert.ok(jobId.length > 0, "expected fast job_id");
  await ref.complete(
    {
      jobId,
      outcome: {
        status: "succeeded",
        output_ref: `cas:${itemId}:cand`,
        actual_cost: 5,
        modified_scopes: [],
      },
    },
    callCtx,
  );
}

describe("slice:live-request-dispatch", () => {
  it("dispatches RunVerifyGate on gondolin sandbox and refuses ThisDevice unless allowLocalVerify is true", async () => {
    const mock = createMockPorts();
    const server = await kindServer(
      {
        name: arbiterPlugin.name,
        root: REPO_ROOT,
        server: createArbiterServerFacet({ ports: mock.ports }),
      },
      ArbiterRun,
      ctx,
    );
    try {
      const owner = await server.person("Owner");
      const sandboxRun = await server.thingIn(server.pi, "Sandbox Verify", {
        topologyJson: makeTopologyJson(2),
        verifyMachine: null,
      });

      await server.holding(owner, server.pi, sandboxRun, async (rawRef, callCtx) => {
        const ref = withTicks(rawRef, "govern");
        assert.ok(ref !== undefined, "expected govern tick");
        await advanceFastItemToVerifyQueue(ref, callCtx, "wi-sandbox", {});
        await ref.configure({ verifyMachine: GONDOLIN_SANDBOX_ID }, callCtx);
        await ref.step({ command: { cmd: "step" } }, callCtx);
        assert.deepEqual(mock.execCalls, [
          { machine: GONDOLIN_SANDBOX_ID, check: "npm run check" },
        ]);
        assert.equal(ref.pendingRequests.value.length, 0);
        await ref.step({ command: { cmd: "step" } }, callCtx);
        assert.equal(ref.summary.value.ledger.delivered, 1);
      });

      mock.execCalls.length = 0;
      const localRefusedRun = await server.thingIn(server.pi, "Local Refused", {
        topologyJson: makeTopologyJson(2),
        verifyMachine: null,
        allowLocalVerify: false,
      });

      await server.holding(owner, server.pi, localRefusedRun, async (rawRef, callCtx) => {
        const ref = withTicks(rawRef, "govern");
        assert.ok(ref !== undefined, "expected govern tick");
        await advanceFastItemToVerifyQueue(ref, callCtx, "wi-local-refused", {});
        await ref.configure({ verifyMachine: LOCAL_MACHINE_ID, allowLocalVerify: false }, callCtx);
        await ref.step({ command: { cmd: "step" } }, callCtx);
        assert.equal(mock.execCalls.length, 0, "must not execute on ThisDevice without opt-in");
        assert.equal(ref.summary.value.ledger.quarantined, 1);
        assert.equal(ref.pendingRequests.value.length, 0);
      });

      const localAllowedRun = await server.thingIn(server.pi, "Local Allowed", {
        topologyJson: makeTopologyJson(2),
        verifyMachine: null,
        allowLocalVerify: true,
      });

      await server.holding(owner, server.pi, localAllowedRun, async (rawRef, callCtx) => {
        const ref = withTicks(rawRef, "govern");
        assert.ok(ref !== undefined, "expected govern tick");
        await advanceFastItemToVerifyQueue(ref, callCtx, "wi-local-allowed", {});
        await ref.configure({ verifyMachine: LOCAL_MACHINE_ID, allowLocalVerify: true }, callCtx);
        await ref.step({ command: { cmd: "step" } }, callCtx);
        assert.deepEqual(mock.execCalls, [{ machine: LOCAL_MACHINE_ID, check: "npm run check" }]);
        await ref.step({ command: { cmd: "step" } }, callCtx);
        assert.equal(ref.summary.value.ledger.delivered, 1);
      });
    } finally {
      await server.close();
    }
  });

  it("handles transient retry, permanent quarantine, transport error retention, and lock_violation refusal", async () => {
    const mock = createMockPorts();
    const server = await kindServer(
      {
        name: arbiterPlugin.name,
        root: REPO_ROOT,
        server: createArbiterServerFacet({ ports: mock.ports }),
      },
      ArbiterRun,
      ctx,
    );
    try {
      const owner = await server.person("Owner");

      // Transient failure (exitCode 75) retries when attempts remain.
      const retryRun = await server.thingIn(server.pi, "Transient Retry", {
        topologyJson: makeTopologyJson(2),
      });
      mock.execHandler = () => Promise.resolve({ ok: true, exitCode: 75, output: "busy" });
      await server.holding(owner, server.pi, retryRun, async (rawRef, callCtx) => {
        const ref = withTicks(rawRef, "govern");
        assert.ok(ref !== undefined, "expected govern tick");
        await advanceFastItemToVerifyQueue(ref, callCtx, "wi-retry", { attempt: 0 });
        await ref.configure({ verifyMachine: GONDOLIN_SANDBOX_ID }, callCtx);
        await ref.step({ command: { cmd: "step" } }, callCtx);
        assert.equal(ref.summary.value.ledger.quarantined, 0);
        assert.equal(ref.summary.value.channelDepths["ch:fast"], 1);
      });

      // Permanent failure (exitCode 1) quarantines when max_retries is exhausted.
      const permRun = await server.thingIn(server.pi, "Permanent Quarantine", {
        topologyJson: makeTopologyJson(1),
      });
      mock.execHandler = () => Promise.resolve({ ok: true, exitCode: 1, output: "lint failed" });
      await server.holding(owner, server.pi, permRun, async (rawRef, callCtx) => {
        const ref = withTicks(rawRef, "govern");
        assert.ok(ref !== undefined, "expected govern tick");
        await advanceFastItemToVerifyQueue(ref, callCtx, "wi-perm", { attempt: 0 });
        await ref.configure({ verifyMachine: GONDOLIN_SANDBOX_ID }, callCtx);
        await ref.step({ command: { cmd: "step" } }, callCtx);
        assert.equal(ref.summary.value.ledger.quarantined, 1);
        assert.equal(ref.pendingRequests.value.length, 0);
      });

      // Thrown host transport exception keeps request pending with dispatchStatus=failed and lastError.
      const throwRun = await server.thingIn(server.pi, "Transport Error", {
        topologyJson: makeTopologyJson(2),
      });
      mock.execHandler = () => Promise.reject(new Error("sandbox connection dropped"));
      await server.holding(owner, server.pi, throwRun, async (rawRef, callCtx) => {
        const ref = withTicks(rawRef, "govern");
        assert.ok(ref !== undefined, "expected govern tick");
        await advanceFastItemToVerifyQueue(ref, callCtx, "wi-throw", {});
        await ref.configure({ verifyMachine: GONDOLIN_SANDBOX_ID }, callCtx);
        await ref.step({ command: { cmd: "step" } }, callCtx);
        const pending = ref.pendingRequests.value;
        assert.equal(pending.length, 1);
        assert.equal(pending[0]?.dispatchStatus, "failed");
        assert.match(pending[0]?.lastError ?? "", /sandbox connection dropped/);
      });

      // Unauthorized modifiedScopes triggers WASM lock_violation and settles as refused quarantine.
      const lockRun = await server.thingIn(server.pi, "Lock Violation", {
        topologyJson: makeTopologyJson(2),
      });
      mock.execHandler = () =>
        Promise.resolve({
          ok: true,
          exitCode: 0,
          output: "modified unauthorized file",
          modifiedScopes: ["unauthorized/file.ts"],
        });
      await server.holding(owner, server.pi, lockRun, async (rawRef, callCtx) => {
        const ref = withTicks(rawRef, "govern");
        assert.ok(ref !== undefined, "expected govern tick");
        await advanceFastItemToVerifyQueue(ref, callCtx, "wi-lock", {});
        await ref.configure({ verifyMachine: GONDOLIN_SANDBOX_ID }, callCtx);
        await ref.step({ command: { cmd: "step" } }, callCtx);
        assert.equal(ref.summary.value.ledger.quarantined, 1);
        assert.equal(ref.pendingRequests.value.length, 0);
      });
    } finally {
      await server.close();
    }
  });

  it("wakes only subscribed or mentioned targets and enforces pull-by-default vs opt-in RunAgent dispatch", async () => {
    const mock = createMockPorts();
    const server = await kindServer(
      {
        name: arbiterPlugin.name,
        root: REPO_ROOT,
        server: createArbiterServerFacet({ ports: mock.ports }),
      },
      ArbiterRun,
      ctx,
    );
    try {
      const owner = await server.person("Owner");
      const runId = await server.thingIn(server.pi, "Board and Agent Run", {
        topologyJson: makeTopologyJson(2),
        autoDispatchAgents: false,
      });

      await server.holding(owner, server.pi, runId, async (rawRef, callCtx) => {
        const ref = withTicks(rawRef, "govern");
        assert.ok(ref !== undefined, "expected govern tick");
        await ref.boardPost(
          {
            boardId: "main-board",
            entryId: "entry-wake-1",
            author: "sess-poster",
            topic: "alerts",
            mentions: ["@sess-beta"],
            bodyRef: "cas:board:wake",
          },
          callCtx,
        );
        const woken = mock.wakeCalls.map((c) => c.subscriberId).sort();
        assert.deepEqual(woken, ["sess-alpha", "sess-beta"]);
        assert.ok(
          !mock.wakeCalls.some((c) => c.subscriberId === "sess-dormant"),
          "dormant subscriber must incur zero wake calls",
        );
        for (const call of mock.wakeCalls) {
          assert.equal(
            call.requestId,
            `arbiter:wake:${runId}:main-board:entry-wake-1:${call.subscriberId}`,
          );
        }
        assert.equal(ref.pendingRequests.value.length, 0);

        // Default autoDispatchAgents: false keeps RunAgent pending with zero spawn calls.
        await ref.step(
          {
            command: {
              cmd: "ingest",
              entry_id: "ingress",
              item: makeWorkItem("wi-agent-pull", { confidenceBps: 3000 }),
            },
          },
          callCtx,
        );
        await ref.step({ command: { cmd: "step" } }, callCtx);
        const pullStep = await ref.step({ command: { cmd: "step" } }, callCtx);
        assert.equal(pullStep.status, "ok");
        const pullReq = pullStep.output.requests[0];
        const pullJobId = typeof pullReq?.job_id === "string" ? pullReq.job_id : "";
        assert.ok(pullJobId.length > 0, "expected pull run_agent job_id");
        assert.equal(mock.spawnCalls.length, 0);
        const pullPending = ref.pendingRequests.value.find((r) => r.id === pullJobId);
        assert.equal(pullPending?.dispatchStatus, "pending");

        // Opt-in autoDispatchAgents: true calls spawnAgent once and sets dispatchStatus=dispatched.
        await ref.configure({ autoDispatchAgents: true }, callCtx);
        await ref.step(
          {
            command: {
              cmd: "ingest",
              entry_id: "ingress",
              item: makeWorkItem("wi-agent-auto", { confidenceBps: 3000 }),
            },
          },
          callCtx,
        );
        await ref.step({ command: { cmd: "step" } }, callCtx);
        const autoStep = await ref.step({ command: { cmd: "step" } }, callCtx);
        assert.equal(autoStep.status, "ok");
        const autoReq = autoStep.output.requests[0];
        const autoJobId = typeof autoReq?.job_id === "string" ? autoReq.job_id : "";
        assert.ok(autoJobId.length > 0, "expected auto run_agent job_id");
        assert.equal(mock.spawnCalls.length, 1);
        assert.equal(mock.spawnCalls[0]?.jobId, autoJobId);
        const autoPending = ref.pendingRequests.value.find((r) => r.id === autoJobId);
        assert.equal(autoPending?.dispatchStatus, "dispatched");

        await ref.complete(
          {
            jobId: autoJobId,
            outcome: {
              status: "succeeded",
              output_ref: "cas:agent:out",
              actual_cost: 10,
              modified_scopes: [],
            },
          },
          callCtx,
        );
        assert.equal(
          ref.pendingRequests.value.find((r) => r.id === autoJobId),
          undefined,
          "completing RunAgent clears its pendingRequests entry",
        );
      });
    } finally {
      await server.close();
    }
  });
});
