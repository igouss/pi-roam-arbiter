import {
  Button,
  Field,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  TextArea,
} from "@earendil-works/elanor-react";
import {
  ErrorLine,
  type MakeProps,
  RowHeading,
  useMakeState,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { useState } from "react";
import type { ArbiterRunInput } from "./contract.ts";
import { messages } from "./messages.ts";

const MINIMAL_EXAMPLE_JSON = JSON.stringify(
  {
    schema_version: 2,
    name: "minimal-dual-process",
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
        required_checks: ["npm run check", "npm test"],
        max_retries: 2,
      },
    ],
    work_nodes: [
      {
        id: "wn:initial",
        depends_on: [],
        lock_scope: "src/index.ts",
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
        subscriptions: {
          agent: ["dead_end", "interface_hazard", "pre_verify_pitch"],
        },
      },
    ],
  },
  null,
  2,
);

/** Syntax-only check; all static topology validation executes inside `arbiter_wasm.wasm`. */
function isJsonObjectSyntax(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/** Native Make form for creating an `igouss.arbiter.run` from canonical JSON IR. */
export function RunMake({ onState, blocked, prefill, workspace }: MakeProps<ArbiterRunInput>) {
  const { t } = useMessages(messages);
  const machines = useMachines(workspace);
  const [topologyJson, setTopologyJson] = useState(prefill?.topologyJson ?? "");
  const [verifyMachine, setVerifyMachine] = useState<string>(prefill?.verifyMachine ?? "");
  const [allowLocalVerify, setAllowLocalVerify] = useState<boolean>(
    prefill?.allowLocalVerify ?? false,
  );
  const [autoDispatchAgents, setAutoDispatchAgents] = useState<boolean>(
    prefill?.autoDispatchAgents ?? false,
  );
  const [doctrineText, setDoctrineText] = useState<string>(prefill?.doctrineText ?? "");

  const trimmed = topologyJson.trim();
  const hasSyntaxError = trimmed.length > 0 && !isJsonObjectSyntax(trimmed);

  useMakeState(onState, () => {
    if (trimmed.length === 0) {
      return { kind: "missing", line: t("missingTopology") };
    }
    if (!isJsonObjectSyntax(trimmed)) {
      return { kind: "missing", line: t("invalidJsonSyntax") };
    }
    const input: ArbiterRunInput = {
      topologyJson: trimmed,
      verifyMachine:
        verifyMachine.length > 0 ? (verifyMachine as ArbiterRunInput["verifyMachine"]) : null,
      allowLocalVerify,
      autoDispatchAgents,
      doctrineText: doctrineText.trim().length > 0 ? doctrineText.trim() : null,
    };
    return { kind: "ready", input };
  }, [trimmed, verifyMachine, allowLocalVerify, autoDispatchAgents, doctrineText, t]);

  const machineRows = machines.kind === "ready" ? machines.rows : [];

  return (
    <Stack align="stretch" data-arbiter-make gap="small">
      <RowHeading>{t("topologyHeading")}</RowHeading>
      <Text>{t("topologyJsonHint")}</Text>
      <Field.Root>
        <Field.Label>{t("topologyJsonLabel")}</Field.Label>
        <TextArea
          disabled={blocked}
          onValueChange={setTopologyJson}
          placeholder='{"schema_version": 2, "name": "...", ...}'
          rows={12}
          value={topologyJson}
        />
      </Field.Root>
      {hasSyntaxError ? <ErrorLine text={t("invalidJsonSyntax")} /> : null}
      <Stack align="start">
        <Button
          disabled={blocked}
          hierarchy="tertiary"
          onClick={() => setTopologyJson(MINIMAL_EXAMPLE_JSON)}
        >
          {t("loadMinimalExample")}
        </Button>
      </Stack>

      <RowHeading>{t("dispatchPolicyHeading")}</RowHeading>
      <Field.Root>
        <Field.Label>{t("verifyMachineLabel")}</Field.Label>
        <SegmentedControl.Root
          disabled={blocked}
          onValueChange={(values) => {
            setVerifyMachine(values[0] ?? "");
          }}
          value={[verifyMachine]}
        >
          <SegmentedControl.Item value="">{t("verifyMachineNone")}</SegmentedControl.Item>
          {machineRows.map((row) => (
            <SegmentedControl.Item key={row.machine} value={row.machine}>
              {row.name}
            </SegmentedControl.Item>
          ))}
        </SegmentedControl.Root>
      </Field.Root>
      <Stack align="center" direction="row" gap="small">
        <Switch.Root
          aria-label={t("allowLocalVerifyLabel")}
          checked={allowLocalVerify}
          disabled={blocked}
          onCheckedChange={setAllowLocalVerify}
        >
          <Switch.Thumb />
        </Switch.Root>
        <Text>{t("allowLocalVerifyLabel")}</Text>
      </Stack>
      <Stack align="center" direction="row" gap="small">
        <Switch.Root
          aria-label={t("autoDispatchAgentsLabel")}
          checked={autoDispatchAgents}
          disabled={blocked}
          onCheckedChange={setAutoDispatchAgents}
        >
          <Switch.Thumb />
        </Switch.Root>
        <Text>{t("autoDispatchAgentsLabel")}</Text>
      </Stack>
      <Field.Root>
        <Field.Label>{t("doctrineTextLabel")}</Field.Label>
        <TextArea
          disabled={blocked}
          onValueChange={setDoctrineText}
          placeholder="Optional pinned AGENTS.md revision notes"
          rows={3}
          value={doctrineText}
        />
      </Field.Root>
    </Stack>
  );
}
