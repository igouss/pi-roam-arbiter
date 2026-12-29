import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, type SessionId, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
  owner as machineOwner,
  TEST_MODEL_PROVIDER,
  testHarness,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { ArbiterRun, type ArbiterRunId, type RunSummary } from "../contract.ts";
import {
  findSiblingLockConflict,
  formatLiveArbiterInstructions,
  type ObservedArbiterRun,
} from "../worker-governance.ts";
import { stagePlugin } from "./stage-plugin.ts";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const MINIMAL_TOPOLOGY_JSON = readFileSync(
  join(TEST_DIR, "fixtures", "minimal-topology.json"),
  "utf8",
);

function sampleSummary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    polish: "polished",
    inflightJobs: 0,
    activeLocks: 1,
    readyWorkNodes: 1,
    boardEntries: 0,
    promotedHabits: 0,
    channelDepths: {},
    ledger: {
      total_ingested: 1,
      in_channels: 0,
      in_operators: 0,
      delivered: 0,
      rejected_at_ingress: 0,
      quarantined: 0,
    },
    locks: [
      {
        scope: "src/auth",
        owner: "peer-alpha",
        workNodeId: "node-auth",
        expiresAt: 500,
        reason: "auth refactor",
      },
    ],
    channels: [],
    budgets: [
      {
        id: "main",
        spendLimit: 1000,
        burstReserve: 150,
        activeUsage: 900,
        reservedInflight: 0,
        breaker: "open",
        cooldownUntil: 120,
      },
    ],
    boardIds: ["main-board"],
    recentBoardEntries: [],
    boardSubscriptions: [],
    claimedWorkNodes: [],
    promotionCandidates: [],
    ...overrides,
  };
}

describe("native Pi Roam harness governance", () => {
  it("formats live system-prompt orientation and detects sibling lock conflicts accurately", () => {
    const ownSession = "01950000-0000-7000-8000-000000000001" as SessionId;
    const siblingSession = "01950000-0000-7000-8000-000000000002" as SessionId;
    const runId = "01950000-0000-7000-8000-000000000099" as ArbiterRunId;

    const observed: ObservedArbiterRun[] = [
      {
        run: runId,
        stage: "execution_space",
        clock: 42,
        summary: sampleSummary(),
        peerBindings: {
          "peer-alpha": siblingSession,
          "peer-beta": ownSession,
        },
      },
    ];

    const instructions = formatLiveArbiterInstructions(ownSession, observed);
    assert.ok(instructions !== undefined);
    assert.ok(instructions.includes(`run=${runId}`));
    assert.ok(instructions.includes("yourPeerId=peer-beta"));
    assert.ok(instructions.includes("boards=[main-board]"));
    assert.ok(instructions.includes("OPEN_BREAKERS=[main]"));
    assert.ok(instructions.includes("src/auth (by peer-alpha)"));

    // Sibling write/edit inside locked scope conflicts (relative, nested, and absolute paths).
    assert.equal(
      findSiblingLockConflict(ownSession, observed, "edit", { path: "src/auth/login.ts" })?.owner,
      "peer-alpha",
    );
    assert.equal(
      findSiblingLockConflict(ownSession, observed, "write", {
        file_path: "/workspace/repo/src/auth/session.ts",
      })?.scope,
      "src/auth",
    );

    // Unrelated path and read-only tools do not conflict.
    assert.equal(
      findSiblingLockConflict(ownSession, observed, "edit", { path: "src/ui/button.tsx" }),
      undefined,
    );
    assert.equal(
      findSiblingLockConflict(ownSession, observed, "read", { path: "src/auth/login.ts" }),
      undefined,
    );

    // Lock owner itself (via bound peerId) does NOT conflict with its own lock.
    assert.equal(
      findSiblingLockConflict(siblingSession, observed, "edit", { path: "src/auth/login.ts" }),
      undefined,
    );
  });

  it("registers ArbiterLockOverride and injects live thingHarness orientation in worker", async () => {
    const staged = await stagePlugin();
    let server: Awaited<ReturnType<typeof testServer>> | undefined;
    let harness: Awaited<ReturnType<typeof testHarness>> | undefined;
    try {
      server = await testServer({ plugins: [staged.dir, TEST_MODEL_PROVIDER] }, ctx);
      const adminUser = await machineOwner(server, ctx);
      const topologyWithNode = JSON.stringify({
        ...(JSON.parse(MINIMAL_TOPOLOGY_JSON) as Record<string, unknown>),
        stage: "execution_space",
        work_nodes: [
          {
            id: "wn:lock-1",
            depends_on: [],
            lock_scope: "src/locked.ts",
            test_obligations: ["verify"],
          },
        ],
      });
      const { pi, runId } = await server.host.root(async (rootCtx) => {
        const things = await rootCtx.get(Things, {});
        const piWorkspace = await things.pi({}, rootCtx);
        const made = await makeThing(
          things,
          ArbiterRun,
          {
            workspace: piWorkspace,
            name: "Governance Run",
            input: { topologyJson: topologyWithNode },
            by: { kind: "person", person: adminUser.person },
          },
          rootCtx,
        );
        const ref = withTicks(
          await rootCtx.get(ArbiterRun.contract, {
            workspace: piWorkspace,
            thing: made.thing,
          }),
          "govern",
        );
        assert.ok(ref !== undefined);
        await ref.claimWork(
          {
            nodeId: "wn:lock-1",
            agentId: "peer-sibling",
            ttlTicks: 50,
            reason: "lock guard test",
          },
          rootCtx,
        );
        return { pi: piWorkspace, runId: made.thing };
      }, ctx);

      harness = await testHarness(server, { plugins: [staged.dir] }, ctx);
      const workerRef = await server.host.root(async (rootCtx) => {
        const ref = withTicks(
          await rootCtx.get(ArbiterRun.contract, { workspace: pi, thing: runId }),
          "inspect",
        );
        assert.ok(ref !== undefined);
        return ref.summary.value;
      }, ctx);
      assert.equal(workerRef.locks.length, 1);
      assert.equal(workerRef.locks[0]?.scope, "src/locked.ts");
      assert.equal(
        harness.errors.length,
        0,
        `unexpected harness errors: ${JSON.stringify(harness.errors)}`,
      );
      assert.equal(
        server.errors.length,
        0,
        `unexpected server errors: ${JSON.stringify(server.errors)}`,
      );
    } finally {
      await harness?.close(ctx);
      await server?.close(ctx);
      await staged.cleanup();
    }
  });
});
