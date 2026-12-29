import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, withTicks } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { Settings, type ViewRoute } from "@earendil-works/pi-roam/v1/web";
import { ArbiterRun, ArbiterRunView } from "../contract.ts";
import { RunMake } from "../run-make.tsx";
import { ArbiterSessionChip, ArbiterSwarmSideView } from "../run-shell.tsx";

const TEST_TOPOLOGY_JSON = JSON.stringify({
  schema_version: 2,
  name: "ui-status-test",
  stage: "execution_space",
  capability_profiles: [
    {
      id: "fast-transform",
      lab_lineage: "lab-c",
      context_budget: 16000,
      reasoning_effort: "low",
      coordination_style: "fast_transform",
    },
    {
      id: "frontier-reasoner",
      lab_lineage: "lab-a",
      context_budget: 128000,
      reasoning_effort: "high",
      coordination_style: "message_board_peer",
    },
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
      max_retries: 2,
    },
  ],
  work_nodes: [
    {
      id: "wn:ui-check",
      depends_on: [],
      lock_scope: "run-page.tsx",
      test_obligations: ["req:plugin.native_status_page"],
    },
  ],
  boards: [
    {
      id: "main-board",
      rate_limit_per_window: 20,
      window_ticks: 10,
      entry_ttl_ticks: 50,
      budget_pool: "main",
      wakeup_cost: 5,
      subscriptions: { "agent-alpha": ["status"] },
    },
  ],
});

it("validates canonical JSON IR syntax in RunMake and emits ready state on minimal example", async () => {
  const page = await componentPage({ as: "owner" });
  const observed: string[] = [];
  page.render(
    <RunMake
      blocked={false}
      onState={(state) => {
        observed.push(state.kind);
      }}
      workspace={page.team}
    />,
  );

  await page.screen.findByText("Canonical topology JSON IR");
  const textarea = (await page.screen.findByLabelText(
    "Canonical topology JSON IR",
  )) as HTMLTextAreaElement;
  await page.user.type(textarea, "name = 'toml-not-allowed'");
  await page.screen.findByText("Topology input must be a valid JSON object.");
  assert.equal(observed.at(-1), "missing");

  const loadBtn = await page.screen.findByRole("button", { name: "Load minimal example" });
  await page.user.click(loadBtn);
  await page.loaded();
  assert.equal(observed.at(-1), "ready");
  assert.equal(page.errors.length, 0, `unexpected errors: ${JSON.stringify(page.errors)}`);
});

it("renders native ArbiterRun status view with zero iframes and exports replay bundle", async () => {
  const page = await componentPage({ as: "owner" });
  const runId = await page.make(ArbiterRun, {
    name: "UI Status Run",
    input: { topologyJson: TEST_TOPOLOGY_JSON },
  });

  const expectedDigest = await page.host.root(async (callCtx) => {
    const ref = withTicks(
      await callCtx.get(ArbiterRun.contract, { workspace: page.team, thing: runId }),
      "operate",
    );
    assert.ok(ref !== undefined, "expected operate tick");
    await ref.claimWork(
      { nodeId: "wn:ui-check", agentId: "agent-ui", ttlTicks: 20, reason: "ui status test" },
      callCtx,
    );
    await ref.step(
      {
        command: {
          cmd: "ingest",
          entry_id: "ingress",
          item: {
            id: "wi-ui-1",
            kind: "WorkItem",
            pattern: "pat:ui",
            payload_ref: "cas:ui:1",
            confidence_bps: 9000,
            stakes: "low",
            attempt: 0,
            provenance: "fact",
            origin: "fast_only",
            author_lineage: null,
            reviewed_by_lineage: null,
            verified_policy_version: null,
            coalesced_ids: [],
            trace: [],
          },
        },
      },
      callCtx,
    );
    await ref.boardPost(
      {
        boardId: "main-board",
        entryId: "entry-ui-1",
        author: "agent-ui",
        topic: "status",
        signalKind: "pre_verify_pitch",
        mentions: ["@agent-alpha"],
        bodyRef: "cas:board:1",
      },
      callCtx,
    );
    return ref.stateDigest.value;
  }, ctx);

  page.show(runId, ArbiterRunView);
  await page.loaded();

  await page.screen.findByText("execution_space");
  await page.screen.findByText("polished");
  await page.screen.findByText("run-page.tsx");
  await page.screen.findByText("ch:in");
  await page.screen.findByText("1 / 8");
  await page.screen.findByText("main");
  await page.screen.findByText("closed");
  await page.screen.findByText("entry-ui-1");
  await page.screen.findByText("pre_verify_pitch");
  await page.screen.findByText("Board Subscriptions");
  await page.screen.findByText("Lateral Peer Session Bindings");
  await page.screen.findByText("wake:main-board:entry-ui-1:agent-alpha");
  assert.equal(document.querySelectorAll("iframe").length, 0, "expected zero iframe elements");

  const exportBtn = await page.screen.findByRole("button", { name: "Export replay bundle" });
  await page.user.click(exportBtn);
  await page.loaded();

  const exportEl = document.querySelector("[data-replay-export]");
  assert.ok(exportEl !== null, "expected [data-replay-export] container after export");
  const exportedText = exportEl.textContent ?? "";
  assert.ok(exportedText.includes(expectedDigest), "expected exported bundle to carry stateDigest");
  assert.ok(exportedText.includes("commandLog"), "expected exported bundle to carry commandLog");
  assert.equal(page.errors.length, 0, `unexpected errors: ${JSON.stringify(page.errors)}`);
});

it("renders native ArbiterRun Settings face and persists dispatch policy updates", async () => {
  const page = await componentPage({ as: "owner" });
  const runId = await page.make(ArbiterRun, {
    name: "UI Settings Run",
    input: { topologyJson: TEST_TOPOLOGY_JSON, autoDispatchAgents: false },
  });

  page.render(<Settings target={{ kind: "thing", workspace: page.team, thing: runId }} />);
  await page.loaded();
  await page.screen.findByText("Dispatch Policy");
  await page.screen.findByText("Profile model bindings");

  const autoSwitch = await page.screen.findByRole("switch", {
    name: "Auto-dispatch RunAgent sessions (default: pull/advisory)",
  });
  await page.user.click(autoSwitch);
  const saveBtn = await page.screen.findByRole("button", { name: "Save settings" });
  await page.user.click(saveBtn);
  await page.screen.findByText("Settings saved.");

  const autoDispatch = await page.host.root(async (callCtx) => {
    const ref = withTicks(
      await callCtx.get(ArbiterRun.contract, { workspace: page.team, thing: runId }),
      "inspect",
    );
    assert.ok(ref !== undefined);
    return ref.config.value.autoDispatchAgents;
  }, ctx);
  assert.equal(autoDispatch, true);
  assert.equal(page.errors.length, 0, `unexpected errors: ${JSON.stringify(page.errors)}`);
});

it("renders native ArbiterSessionChip and ArbiterSwarmSideView with live kernel state", async () => {
  const page = await componentPage({ as: "owner" });
  const runId = await page.make(ArbiterRun, {
    name: "Session Shell Run",
    input: { topologyJson: TEST_TOPOLOGY_JSON },
  });
  await page.host.root(async (callCtx) => {
    const ref = withTicks(
      await callCtx.get(ArbiterRun.contract, { workspace: page.team, thing: runId }),
      "govern",
    );
    assert.ok(ref !== undefined);
    await ref.claimWork(
      {
        nodeId: "wn:ui-check",
        agentId: "peer-ui",
        ttlTicks: 25,
        reason: "shell lock test",
      },
      callCtx,
    );
  }, ctx);

  const fakeSession = page.team as unknown as import("@earendil-works/pi-roam/v1").SessionId;
  const rootConv = "main" as ConversationKey;
  const emptyRoute: ViewRoute<undefined> = {
    value: undefined,
    inner: [],
    go: () => undefined,
    replace: () => undefined,
  };

  page.render(
    <div>
      <ArbiterSessionChip conversation={rootConv} session={fakeSession} />
      <ArbiterSwarmSideView conversation={rootConv} route={emptyRoute} session={fakeSession} />
    </div>,
  );
  await page.loaded();
  await page.screen.findByText(/Arbiter · execution_space · 1 locks/);
  await page.screen.findByText("run-page.tsx");
  await page.screen.findByText("peer-ui");
  assert.equal(document.querySelectorAll("iframe").length, 0, "expected zero iframe elements");
  assert.equal(page.errors.length, 0, `unexpected errors: ${JSON.stringify(page.errors)}`);
});
