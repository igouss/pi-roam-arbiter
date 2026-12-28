import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until, withTicks } from "@earendil-works/pi-roam/v1";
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
import { HeldThings, KindTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { ArbiterRun, type ArbiterRunId } from "../contract.ts";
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
      subscriptions: {
        "agent-alpha": ["handoff", "alerts"],
        "dormant-agent": ["unrelated"],
      },
    },
  ];
  return JSON.stringify(base);
}

describe("slice:agent-tools-and-rbac", () => {
  it("enforces inspect/operate/govern RBAC separation for people and session agents including raw step", async () => {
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

          // Operational calls succeed.
          const claimed = await operateRef.claimWork(
            { nodeId: "wn:topology-and-channels", agentId: "agent-a", ttlTicks: 15 },
            agentCtx,
          );
          assert.equal(claimed.status, "ok");

          // Governance commands through raw step MUST be rejected with forbidden.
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
        },
        ctx,
        { principal: agentPrincipal },
      );

      // Verify neither denied governance attempt entered commandLog.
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

      // Elevating agent to admin grants govern tick and unlocks setStage / applyPatch / raw step.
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

  it("registers native agent tools on worker facet and handles checkpoint_and_rotate bootstrap persistence", async () => {
    const staged = await stagePlugin();
    let server = await testServer({ plugins: [staged.dir, TEST_MODEL_PROVIDER] }, ctx);
    let harness: Awaited<ReturnType<typeof testHarness>> | undefined;
    try {
      harness = await testHarness(server, { plugins: [staged.dir] }, ctx);
      const topologyJson = topologyWithBoardJson();

      const kindMap = await until(
        await harness.host.registry(KindTools, ctx),
        (map) => map.has(ArbiterRun.name),
        ctx,
      );
      const kindEntry = kindMap.get(ArbiterRun.name);
      assert.ok(kindEntry !== undefined, "expected KindTools entry for igouss.arbiter.run");

      const holding = await until(
        await harness.host.registry(HeldThings, ctx),
        (value) => value !== null && value !== undefined,
        ctx,
      );
      assert.ok(holding !== null && holding !== undefined, "expected HeldThings holding on worker");
      const tools = kindEntry.value.tools({
        here: holding.here,
        agent: holding.agent,
        given: () => Promise.resolve("last"),
      });
      const names = tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        "apply-patch",
        "board-claim",
        "board-post",
        "claim-work",
        "complete",
        "decide",
        "digest",
        "export-replay",
        "handle-compaction",
        "make",
        "set-stage",
        "snapshot",
        "step",
      ]);

      const chordCtx = withChordHost(harness.host, ctx);
      const callTool = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
        const tool = tools.find((entry) => entry.name === name);
        assert.ok(tool !== undefined, `missing tool ${name}`);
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

      const posted = await callTool<{ status: string }>("board-post", {
        run: made.run,
        boardId: "main-board",
        entryId: "entry-1",
        author: "agent-alpha",
        topic: "handoff",
        mentions: ["@agent-beta"],
        bodyRef: "cas:note:1",
      });
      assert.equal(posted.status, "ok");

      const rotated = await callTool<{
        step: { status: string };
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
          noteRef: "cas:handoff:1",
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

      const snap = await callTool<{ topologyName: string; summary: { boardEntries: number } }>(
        "snapshot",
        { run: made.run },
      );
      assert.equal(snap.topologyName, "minimal-dual-process");
      assert.ok(snap.summary.boardEntries >= 2);

      // Verify checkpoint records survive server restart.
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
          assert.equal(ref.checkpoints.value[0]?.notes, "Tests green; resume budget module next.");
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
