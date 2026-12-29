import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { agentTool, BACKGROUND_CONTEXT as ctx, until, withTicks } from "@earendil-works/pi-roam/v1";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import {
  ids,
  owner as machineOwner,
  person as makePerson,
  TEST_MODEL_PROVIDER,
  testHarness,
  testServer,
  thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { withChordHost } from "@earendil-works/pi-roam/v1/worker";
import {
  HeldThings,
  KindTools,
  ThingHarnessParts,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ARBITER_TOOL_SWITCHES, ArbiterRun, type ArbiterRunId, ArbiterTools } from "../contract.ts";
import { stagePlugin } from "./stage-plugin.ts";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const TEST_BY = { kind: "plugin" as const, plugin: ids.plugin("test.rbac") };

function topologyWithBoardJson(): string {
  const base = JSON.parse(
    readFileSync(join(TEST_DIR, "fixtures", "minimal-topology.json"), "utf8"),
  ) as Record<string, unknown>;
  base.boards = [
    {
      id: "main-board",
      rate_limit_per_window: 20,
      window_ticks: 10,
      entry_ttl_ticks: 50,
      budget_pool: "main",
      wakeup_cost: 5,
      subscriptions: {
        "agent-alpha": ["handoff", "alerts"],
        "dormant-agent": ["unrelated"],
      },
    },
  ];
  return JSON.stringify(base);
}

describe("slice:agent-tools-and-rbac", () => {
  it("enforces inspect/operate/govern RBAC separation for people and session agents including all governed raw step commands", async () => {
    const staged = await stagePlugin();
    const server = await testServer({ plugins: [staged.dir] }, ctx);
    try {
      const owner = await machineOwner(server, ctx);
      const viewerPerson = await makePerson(server, { name: "Viewer User" }, ctx);
      const store = await thingsStore(server.host, ctx);
      const topologyJson = topologyWithBoardJson();

      await store.setRole(
        {
          workspace: store.pi,
          party: { kind: "person", person: viewerPerson.person },
          role: "viewer",
          source: TEST_BY,
          by: TEST_BY,
        },
        ctx,
      );

      const runId = await server.host.root(
        (ownerCtx) =>
          store.make(
            {
              workspace: store.pi,
              kind: ArbiterRun.name,
              name: "RBAC Governed Run",
              input: { topologyJson, doctrineText: "AGENTS.md rev 1" },
              by: { kind: "person", person: owner.person },
            },
            ownerCtx,
          ),
        ctx,
        { principal: owner },
      );

      // Viewer can inspect (decide/exportReplay), never operate or govern.
      await server.host.root(
        async (viewerCtx) => {
          const baseRef = await viewerCtx.get(ArbiterRun.contract, {
            workspace: store.pi,
            thing: runId,
          });
          const inspectRef = withTicks(baseRef, "inspect");
          assert.ok(inspectRef !== undefined, "viewer must hold inspect tick");
          assert.equal(withTicks(baseRef, "operate"), undefined, "viewer must not hold operate");
          assert.equal(withTicks(baseRef, "govern"), undefined, "viewer must not hold govern");

          const preview = await inspectRef.decide({ command: { cmd: "step" } }, viewerCtx);
          assert.equal(preview.status, "ok");
          const bundle = await inspectRef.exportReplay({}, viewerCtx);
          assert.equal(bundle.commandLog.entries.length, 0);
        },
        ctx,
        { principal: viewerPerson },
      );

      // Agent with editor role holds inspect + operate, NOT govern.
      const agentSession = ids.session("arbiter-editor-agent");
      const agentPrincipal = { kind: "worker" as const, session: agentSession };
      await store.setRole(
        {
          workspace: store.pi,
          party: { kind: "agent", session: agentSession },
          role: "editor",
          source: TEST_BY,
          by: TEST_BY,
        },
        ctx,
      );

      await server.host.root(
        async (agentCtx) => {
          const baseRef = await agentCtx.get(ArbiterRun.contract, {
            workspace: store.pi,
            thing: runId,
          });
          const operateRef = withTicks(baseRef, "operate");
          assert.ok(operateRef !== undefined, "editor agent must hold operate tick");
          assert.equal(
            withTicks(baseRef, "govern"),
            undefined,
            "editor agent must not hold govern",
          );

          // Operational calls succeed and auto-bind agent-a -> agentSession.
          const claimed = await operateRef.claimWork(
            { nodeId: "wn:topology-and-channels", agentId: "agent-a", ttlTicks: 15 },
            agentCtx,
          );
          assert.equal(claimed.status, "ok");
          assert.equal(operateRef.peerBindings.value["agent-a"], agentSession);

          // Every governance command through raw step MUST be rejected with forbidden.
          await assert.rejects(
            () =>
              operateRef.step(
                {
                  command: {
                    cmd: "set_stage",
                    to: "work_graph_space",
                    doctrine_rev: 2,
                    reason: "attempt bypass",
                  },
                },
                agentCtx,
              ),
            /govern tick/,
          );

          await assert.rejects(
            () =>
              operateRef.step(
                {
                  command: {
                    cmd: "apply_patch",
                    op: {
                      patch: "update_router_threshold",
                      operator_id: "router",
                      fast_confidence_threshold_bps: 9000,
                    },
                    approval: { kind: "human", reviewer_id: "spoofed" },
                  },
                },
                agentCtx,
              ),
            /govern tick/,
          );

          await assert.rejects(
            () =>
              operateRef.step(
                {
                  command: { cmd: "mark_work_graph_polished" },
                },
                agentCtx,
              ),
            /govern tick/,
          );

          await assert.rejects(
            () =>
              operateRef.step(
                {
                  command: {
                    cmd: "record_habit_evaluation",
                    pattern: "pat:test",
                    candidate_digest: "sha256:spoofed",
                    verdict: "passed",
                    confidence_bps: 9500,
                  },
                },
                agentCtx,
              ),
            /govern tick/,
          );
        },
        ctx,
        { principal: agentPrincipal },
      );

      // Verify none of the denied governance attempts entered commandLog.
      await server.host.root(
        async (ownerCtx) => {
          const ref = withTicks(
            await ownerCtx.get(ArbiterRun.contract, { workspace: store.pi, thing: runId }),
            "inspect",
          );
          assert.ok(ref !== undefined);
          const bundle = await ref.exportReplay({}, ownerCtx);
          assert.equal(bundle.commandLog.entries.length, 1);
        },
        ctx,
        { principal: owner },
      );

      // Elevating agent to admin grants govern tick and unlocks setStage / polishWorkGraph / applyPatch.
      await store.setRole(
        {
          workspace: store.pi,
          party: { kind: "agent", session: agentSession },
          role: "admin",
          source: TEST_BY,
          by: TEST_BY,
        },
        ctx,
      );

      await server.host.root(
        async (agentCtx) => {
          const governRef = withTicks(
            await agentCtx.get(ArbiterRun.contract, { workspace: store.pi, thing: runId }),
            "govern",
          );
          assert.ok(governRef !== undefined, "admin agent must hold govern tick");

          const polished = await governRef.polishWorkGraph({}, agentCtx);
          assert.equal(polished.status, "ok");

          const stagedResult = await governRef.setStage(
            { stage: "execution_space", doctrineRev: 2, reason: "policy bump" },
            agentCtx,
          );
          assert.equal(stagedResult.status, "ok");
          assert.equal(governRef.doctrineRev.value, 2);

          const patched = await governRef.step(
            {
              command: {
                cmd: "apply_patch",
                op: {
                  patch: "update_router_threshold",
                  operator_id: "router",
                  fast_confidence_threshold_bps: 8500,
                },
                approval: { kind: "human", reviewer_id: "human-reviewer" },
              },
            },
            agentCtx,
          );
          assert.equal(patched.status, "ok");
        },
        ctx,
        { principal: agentPrincipal },
      );
    } finally {
      await server.close(ctx);
      await staged.cleanup();
    }
  });

  it("registers switched ArbiterTools on worker facet, supports V2 board subscriptions and deterministic compaction bootstrap, and enforces per-place switches", async () => {
    const staged = await stagePlugin();
    let server = await testServer({ plugins: [staged.dir, TEST_MODEL_PROVIDER] }, ctx);
    let harness: Awaited<ReturnType<typeof testHarness>> | undefined;
    try {
      harness = await testHarness(server, { plugins: [staged.dir] }, ctx);
      const topologyJson = topologyWithBoardJson();

      const kindMap = await until(
        await harness.host.registry(KindTools, ctx),
        (map) => map.has(ArbiterTools.name),
        ctx,
      );
      assert.ok(
        kindMap.has(ArbiterTools.name),
        "expected switchesTools KindTools entry for igouss.arbiter.tools",
      );

      const partsMap = await until(
        await harness.host.registry(ThingHarnessParts, ctx),
        (map) => map.has(ArbiterTools.name),
        ctx,
      );
      const switchedPart = partsMap.get(ArbiterTools.name);
      assert.ok(switchedPart !== undefined, "expected switchedTools part for igouss.arbiter.tools");

      const holding = await until(
        await harness.host.registry(HeldThings, ctx),
        (value) =>
          value !== null &&
          value !== undefined &&
          (value.things.get(ArbiterTools.name)?.length ?? 0) > 0,
        ctx,
      );
      assert.ok(holding !== null && holding !== undefined, "expected HeldThings holding on worker");
      const heldSwitches = holding.things.get(ArbiterTools.name) ?? [];
      assert.ok(heldSwitches.length > 0, "expected seeded ArbiterTools thing in workspace");

      assert.ok(switchedPart.value.part !== undefined, "expected switchedTools part function");
      const partOutput = switchedPart.value.part(heldSwitches, {
        here: holding.here,
        agent: holding.agent,
        given: () => Promise.resolve("last"),
      });
      const tools = partOutput.tools ?? [];
      const expectedToolNames = ARBITER_TOOL_SWITCHES.map((s) =>
        agentTool(ArbiterRun.name, s),
      ).sort();
      assert.deepEqual(tools.map((t) => t.name).sort(), expectedToolNames);

      const chordCtx = withChordHost(harness.host, ctx);
      const callTool = async <T>(switchName: string, args: Record<string, unknown>): Promise<T> => {
        const fullName = agentTool(ArbiterRun.name, switchName);
        const tool = tools.find((entry) => entry.name === fullName);
        assert.ok(tool !== undefined, `missing tool ${fullName}`);
        const result = await tool.execute(args, {} as never, chordCtx);
        if (result.structuredOutput !== undefined) {
          return result.structuredOutput as T;
        }
        const text = (result.output ?? [])
          .map((piece) => (piece.type === "text" ? piece.text : ""))
          .join("");
        return JSON.parse(text) as T;
      };

      const made = await callTool<{ run: ArbiterRunId }>("make", {
        name: "Agent Tool Run",
        topologyJson,
        doctrineText: "Pinned doctrine v1",
      });
      const sessionWorkspace = harness.workspace;

      const claimed = await callTool<{ status: string }>("claim-work", {
        run: made.run,
        nodeId: "wn:topology-and-channels",
        agentId: "agent-alpha",
        ttlTicks: 20,
      });
      assert.equal(claimed.status, "ok");

      const conflict = await callTool<{ status: string; rejection: { code: string } }>(
        "claim-work",
        {
          run: made.run,
          nodeId: "wn:topology-and-channels",
          agentId: "agent-beta",
          ttlTicks: 20,
        },
      );
      assert.equal(conflict.status, "rejected");
      assert.equal(conflict.rejection.code, "already_claimed");

      const afterConflict = await callTool<{ peerBindings: Record<string, string> }>("snapshot", {
        run: made.run,
      });
      assert.equal(
        afterConflict.peerBindings["agent-beta"],
        undefined,
        "rejected claimWork must not bind peerBindings",
      );

      const opened = await callTool<{ status: string }>("board-open-task", {
        run: made.run,
        boardId: "main-board",
        taskId: "task:handoff-1",
      });
      assert.equal(opened.status, "ok");

      const claimedTask = await callTool<{ status: string }>("board-claim", {
        run: made.run,
        boardId: "main-board",
        taskId: "task:handoff-1",
        claimant: "agent-alpha",
      });
      assert.equal(claimedTask.status, "ok");

      const subscribed = await callTool<{
        status: string;
        summary: { boardSubscriptions: { subscriberId: string; topics: string[] }[] };
      }>("board-subscribe", {
        run: made.run,
        boardId: "main-board",
        subscriber: "agent-beta",
        topics: ["dead_end", "handoff"],
      });
      assert.equal(subscribed.status, "ok");
      assert.ok(
        subscribed.summary.boardSubscriptions.some(
          (s) => s.subscriberId === "agent-beta" && s.topics.includes("dead_end"),
        ),
      );

      const posted = await callTool<{
        status: string;
        summary: {
          recentBoardEntries: { entryId: string; signalKind: string | null }[];
        };
      }>("board-post", {
        run: made.run,
        boardId: "main-board",
        entryId: "entry-1",
        author: "agent-alpha",
        topic: "dead_end",
        signalKind: "dead_end",
        mentions: ["@agent-beta"],
        bodyRef: "cas:note:dead-end-1",
      });
      assert.equal(posted.status, "ok");
      assert.equal(
        posted.summary.recentBoardEntries.find((e) => e.entryId === "entry-1")?.signalKind,
        "dead_end",
      );

      // Omit noteRef to verify deterministic logical-tick `checkpoint:<tick>` (no Date.now()).
      const rotated = await callTool<{
        step: { status: string; env: { now: number } };
        bootstrap: {
          doctrineRev: number;
          doctrineText: string | null;
          targetAgentId: string;
          workNode: { nodeId: string; lockScope: string; checkpointNotes: string[] } | null;
          checkpointNotes: string[];
          boardContext: { entryId: string }[];
        };
      }>("handle-compaction", {
        run: made.run,
        agentId: "agent-alpha",
        action: {
          action: "checkpoint_and_rotate",
          replacementAgentId: "agent-beta",
          checkpointNotes: "Tests green; resume budget module next.",
          boardId: "main-board",
        },
      });
      assert.equal(rotated.step.status, "ok");
      assert.equal(rotated.bootstrap.targetAgentId, "agent-beta");
      assert.equal(rotated.bootstrap.doctrineText, "Pinned doctrine v1");
      assert.equal(rotated.bootstrap.workNode?.nodeId, "wn:topology-and-channels");
      assert.equal(rotated.bootstrap.workNode?.lockScope, "crates/core/src/lib.rs");
      assert.deepEqual(rotated.bootstrap.checkpointNotes, [
        "Tests green; resume budget module next.",
      ]);
      assert.ok(rotated.bootstrap.boardContext.some((e) => e.entryId === "entry-1"));

      const completedNode = await callTool<{ status: string }>("complete-work-node", {
        run: made.run,
        nodeId: "wn:topology-and-channels",
        agentId: "agent-beta",
      });
      assert.equal(completedNode.status, "ok");

      const unsubscribed = await callTool<{ status: string }>("board-unsubscribe", {
        run: made.run,
        boardId: "main-board",
        subscriber: "agent-beta",
        topics: ["dead_end"],
      });
      assert.equal(unsubscribed.status, "ok");

      const snap = await callTool<{
        topologyName: string;
        peerBindings: Record<string, string>;
        summary: { boardEntries: number };
      }>("snapshot", { run: made.run });
      assert.equal(snap.topologyName, "minimal-dual-process");
      assert.ok(snap.summary.boardEntries >= 2);
      assert.equal(snap.peerBindings["agent-alpha"], harness.session);

      // Flipping a multi-word tool switch (`claim_work`) off on ArbiterTools drops and refuses it.
      const owner = await machineOwner(server, ctx);
      const toolsThingId = heldSwitches.at(-1)?.thing;
      assert.ok(toolsThingId !== undefined);
      await server.host.root(
        async (ownerCtx) => {
          const store = await thingsStore(server.host, ownerCtx);
          const ref = withTicks(
            await ownerCtx.get(ArbiterTools.contract, {
              workspace: store.pi,
              thing: toolsThingId,
            }),
            "edit",
          );
          assert.ok(ref !== undefined, "owner must hold edit tick on ArbiterTools");
          await ref.switchTool({ tool: "claim_work", on: false }, ownerCtx);
        },
        ctx,
        { principal: owner },
      );

      // Wait for worker reference to observe the updated disabled list.
      const nearestRef = heldSwitches.at(-1)?.ref as {
        readonly disabled?: { readonly value: readonly string[] };
      };
      if (nearestRef.disabled !== undefined) {
        await until(
          nearestRef.disabled as never,
          (disabled: readonly string[]) => disabled.includes("claim_work"),
          ctx,
        );
      }
      await assert.rejects(
        () =>
          callTool("claim_work", {
            run: made.run,
            nodeId: "wn:topology-and-channels",
            agentId: "agent-alpha",
          }),
        /switched off/,
      );
      const reEvaluated = switchedPart.value.part(heldSwitches, {
        here: holding.here,
        agent: holding.agent,
        given: () => Promise.resolve("last"),
      });
      assert.ok(
        !(reEvaluated.tools ?? []).some(
          (tool) => tool.name === agentTool(ArbiterRun.name, "claim_work"),
        ),
        "switched-off multi-word tool must be omitted from offered tools",
      );

      // Verify checkpoint records (including deterministic noteRef) survive server restart,
      // and SessionRemoved purges peerBindings referencing a deleted session.
      const boundSession = harness.session;
      await harness.close(ctx);
      harness = undefined;
      server = await server.restart(ctx);
      const restartedOwner = await machineOwner(server, ctx);
      await server.host.root(
        async (ownerCtx) => {
          const ref = withTicks(
            await ownerCtx.get(ArbiterRun.contract, {
              workspace: sessionWorkspace,
              thing: made.run,
            }),
            "inspect",
          );
          assert.ok(ref !== undefined);
          assert.equal(ref.checkpoints.value.length, 1);
          assert.equal(ref.checkpoints.value[0]?.replacementAgentId, "agent-beta");
          assert.equal(ref.checkpoints.value[0]?.noteRef, `checkpoint:${rotated.step.env.now}`);
          assert.equal(ref.checkpoints.value[0]?.notes, "Tests green; resume budget module next.");
          assert.equal(ref.peerBindings.value["agent-alpha"], boundSession);
        },
        ctx,
        { principal: restartedOwner },
      );

      // Trigger SessionRemoved cleanup hooks and verify stale peerBindings are purged atomically.
      const removalHooks = (await server.host.registry(SessionRemoved, ctx)).value;
      assert.ok(removalHooks.length > 0, "expected SessionRemoved cleanup hook");
      await server.host.root(async (rootCtx) => {
        for (const step of removalHooks) {
          await step(boundSession, rootCtx);
        }
      }, ctx);

      await server.host.root(
        async (ownerCtx) => {
          const ref = withTicks(
            await ownerCtx.get(ArbiterRun.contract, {
              workspace: sessionWorkspace,
              thing: made.run,
            }),
            "inspect",
          );
          assert.ok(ref !== undefined);
          await until(
            ref.peerBindings,
            (bindings) => bindings["agent-alpha"] === undefined,
            ownerCtx,
          );
          assert.equal(ref.peerBindings.value["agent-alpha"], undefined);
        },
        ctx,
        { principal: restartedOwner },
      );
    } finally {
      if (harness !== undefined) {
        await harness.close(ctx).catch(() => undefined);
      }
      await server.close(ctx);
      await staged.cleanup();
    }
  });
});
