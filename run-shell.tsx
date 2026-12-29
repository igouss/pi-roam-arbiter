import { Button, Chip, KeyValue, Stack, Table, Text } from "@earendil-works/elanor-react";
import { agentTool, type FacetSelf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
  type Command,
  ErrorLine,
  RowHeading,
  StepsIcon,
  useCommand,
  useMessages,
  useThing,
  useThings,
  plugin as webPlugin,
} from "@earendil-works/pi-roam/v1/web";
import {
  type CodingRailSection,
  type RailModel,
  RailRowView,
} from "@earendil-works/pi-roam/v1/web/coding";
import {
  type SessionPartProps,
  type SideCommandsProps,
  type SidePartProps,
  sidePart,
  toolCard,
  useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { ArbiterRun, type ArbiterRunId } from "./contract.ts";
import { messages } from "./messages.ts";
import { arbiterPlugin } from "./plugin.ts";

/** Web plugin handle for `igouss.arbiter` (`sidePart` tokens and page slots). */
export const arbiterWeb = webPlugin(arbiterPlugin.name);

/** Side pane token opening the live Arbiter Swarm view beside a session transcript. */
export const ArbiterSwarmPane = arbiterWeb.sidePart<undefined>("swarm");

/** Command palette action opening the Arbiter Swarm side pane for the focused session. */
export const OpenSwarmCommand: Command = {
  id: arbiterPlugin.id("open-swarm"),
  title: messages.message("commandOpenSwarm"),
  searchTerms: [messages.message("commandOpenSwarmSearch")],
  icon: StepsIcon,
};

/** Command palette action exporting the deterministic replay bundle on a focused `ArbiterRun`. */
export const ExportReplayCommand: Command = {
  id: arbiterPlugin.id("export-replay"),
  title: messages.message("commandExportReplay"),
  searchTerms: [messages.message("commandExportReplaySearch")],
  icon: StepsIcon,
};

const CHIP_READ = ["stage", "summary"] as const;
const SIDE_PANE_READ = [
  "topologyName",
  "stage",
  "clock",
  "summary",
  "peerBindings",
  "pendingRequests",
] as const;

function strArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** Registers native Pi Roam transcript `toolCard` renderers for Arbiter agent tools. */
export function registerArbiterToolCards(self: FacetSelf): void {
  const name = (verb: string) => agentTool(ArbiterRun.name, verb);
  toolCard(self, name("board_post"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardBoardPost"),
      object: strArg(call.args, "topic") ?? strArg(call.args, "boardId"),
    }),
    summary: (count) => ({ message: messages.message("cardBoardPostCount", count), count }),
  });
  toolCard(self, name("board_subscribe"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardBoardSubscribe"),
      object: strArg(call.args, "boardId"),
    }),
  });
  toolCard(self, name("board_unsubscribe"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardBoardUnsubscribe"),
      object: strArg(call.args, "boardId"),
    }),
  });
  toolCard(self, name("board_open_task"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardBoardOpenTask"),
      object: strArg(call.args, "taskId"),
    }),
  });
  toolCard(self, name("board_claim"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardBoardClaim"),
      object: strArg(call.args, "taskId"),
    }),
  });
  toolCard(self, name("claim_work"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardClaimWork"),
      object: strArg(call.args, "nodeId"),
    }),
    summary: (count) => ({ message: messages.message("cardClaimWorkCount", count), count }),
  });
  toolCard(self, name("complete_work_node"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardCompleteWorkNode"),
      object: strArg(call.args, "nodeId"),
    }),
  });
  toolCard(self, name("complete"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardComplete"),
      object: strArg(call.args, "jobId"),
    }),
  });
  toolCard(self, name("bind_peer_session"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardBindPeer"),
      object: strArg(call.args, "peerId"),
    }),
  });
  toolCard(self, name("confirm_doctrine_reload"), {
    describe: (call) => ({
      kind: "read",
      verb: messages.message("cardDoctrineReload"),
      object: strArg(call.args, "agentId"),
    }),
  });
  toolCard(self, name("record_adversarial_review"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardAdversarialReview"),
      object: strArg(call.args, "targetId"),
    }),
  });
  toolCard(self, name("handle_compaction"), {
    describe: () => ({
      kind: "agent",
      verb: messages.message("cardCompaction"),
    }),
  });
  toolCard(self, name("polish_work_graph"), {
    describe: () => ({
      kind: "edit",
      verb: messages.message("cardPolishWorkGraph"),
    }),
  });
  toolCard(self, name("set_stage"), {
    describe: (call) => ({
      kind: "edit",
      verb: messages.message("cardSetStage"),
      object: strArg(call.args, "stage"),
    }),
  });
  toolCard(self, name("apply_patch"), {
    describe: () => ({
      kind: "edit",
      verb: messages.message("cardApplyPatch"),
    }),
  });
  toolCard(self, name("snapshot"), {
    describe: () => ({
      kind: "read",
      verb: messages.message("cardSnapshot"),
    }),
  });
  toolCard(self, name("step"), {
    describe: () => ({
      kind: "tool",
      verb: messages.message("cardStep"),
    }),
  });
}

function SessionRunBadge({
  workspace,
  thing,
}: {
  readonly workspace: WorkspaceId;
  readonly thing: ArbiterRunId;
}) {
  const hold = useThing(ArbiterRun, workspace, thing, CHIP_READ);
  const side = useSessionSide();
  if (hold.kind !== "ready") {
    return null;
  }
  const { stage, summary } = hold.held.data;
  const openBreakers = summary.budgets.filter((pool) => pool.breaker === "open").length;
  const lockCount = summary.locks.length;
  const label =
    openBreakers > 0
      ? `Arbiter · ${stage} · ${openBreakers} breaker open`
      : `Arbiter · ${stage} · ${lockCount} locks`;
  return (
    <Button
      data-arbiter-session-chip={thing}
      hierarchy="tertiary"
      onClick={() => side?.open(ArbiterSwarmPane, undefined)}
    >
      {label}
    </Button>
  );
}

/** Header chip in every session that has an `ArbiterRun` in scope (`SessionParts` `header`). */
export function ArbiterSessionChip({ session }: SessionPartProps) {
  const runs = useThings(session, { kind: ArbiterRun });
  if (runs.kind !== "ready" || runs.rows.length === 0) {
    return null;
  }
  const primary = runs.rows[0];
  if (primary === undefined) {
    return null;
  }
  return <SessionRunBadge thing={primary.thing as ArbiterRunId} workspace={session} />;
}

function SwarmSideRunBody({
  workspace,
  thing,
}: {
  readonly workspace: WorkspaceId;
  readonly thing: ArbiterRunId;
}) {
  const { t } = useMessages(messages);
  const hold = useThing(ArbiterRun, workspace, thing, SIDE_PANE_READ);
  const side = useSessionSide();
  if (hold.kind === "loading") {
    return null;
  }
  if (hold.kind === "failed") {
    return <ErrorLine text={hold.error} />;
  }
  if (hold.kind === "unavailable") {
    return hold.why === undefined ? null : <ErrorLine text={hold.why} />;
  }
  const { topologyName, stage, clock, summary, peerBindings, pendingRequests } = hold.held.data;
  const peerRows = Object.entries(peerBindings);
  const openBreakers = summary.budgets.filter((pool) => pool.breaker === "open");

  return (
    <Stack align="stretch" data-arbiter-swarm-pane={thing} gap="medium">
      <Stack align="stretch" gap="xSmall">
        <Stack align="center" direction="row" gap="small" wrap="wrap">
          <RowHeading>{topologyName || thing}</RowHeading>
          {side === undefined ? null : (
            <Button hierarchy="secondary" onClick={() => side.open(thing)}>
              {t("swarmPaneOpenFull")}
            </Button>
          )}
        </Stack>
        <Stack align="center" direction="row" gap="xSmall" wrap="wrap">
          <Chip.Root semantic={stage === "execution_space" ? "positive" : "warning"} variant="soft">
            <Chip.Label>{stage}</Chip.Label>
          </Chip.Root>
          <Chip.Root
            semantic={summary.polish === "polished" ? "positive" : "neutral"}
            variant="outline"
          >
            <Chip.Label>{summary.polish}</Chip.Label>
          </Chip.Root>
          <Chip.Root semantic="neutral" variant="outline">
            <Chip.Label>{`clock ${clock}`}</Chip.Label>
          </Chip.Root>
          {openBreakers.length > 0 ? (
            <Chip.Root semantic="negative" variant="soft">
              <Chip.Label>{`${openBreakers.length} breaker open`}</Chip.Label>
            </Chip.Root>
          ) : null}
        </Stack>
        <KeyValue.Grid>
          <KeyValue.Key>{t("pendingRequestsHeading")}</KeyValue.Key>
          <KeyValue.Value>{String(pendingRequests.length)}</KeyValue.Value>
          <KeyValue.Key>{t("locksHeading")}</KeyValue.Key>
          <KeyValue.Value>{String(summary.locks.length)}</KeyValue.Value>
          <KeyValue.Key>{t("peerBindingsHeading")}</KeyValue.Key>
          <KeyValue.Value>{String(peerRows.length)}</KeyValue.Value>
        </KeyValue.Grid>
      </Stack>

      {summary.locks.length > 0 ? (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Lock scope</Table.HeaderCell>
                <Table.HeaderCell>Owner</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {summary.locks.map((lock) => (
                <Table.Row key={`${lock.scope}:${lock.owner}`}>
                  <Table.Cell>{lock.scope}</Table.Cell>
                  <Table.Cell>{lock.owner}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      ) : null}

      {summary.recentBoardEntries.length > 0 ? (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Topic</Table.HeaderCell>
                <Table.HeaderCell>Signal</Table.HeaderCell>
                <Table.HeaderCell>Author</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {summary.recentBoardEntries.slice(0, 10).map((entry) => (
                <Table.Row key={entry.entryId}>
                  <Table.Cell>{entry.topic}</Table.Cell>
                  <Table.Cell>{entry.signalKind ?? "note"}</Table.Cell>
                  <Table.Cell>{entry.author}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      ) : null}

      {peerRows.length > 0 ? (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Peer ID</Table.HeaderCell>
                <Table.HeaderCell>Session</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {peerRows.map(([peerId, boundSession]) => (
                <Table.Row key={peerId}>
                  <Table.Cell>{peerId}</Table.Cell>
                  <Table.Cell>{boundSession}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      ) : null}
    </Stack>
  );
}

/** Live Arbiter Swarm side pane rendered beside a session transcript (`SessionParts` `side`). */
export function ArbiterSwarmSideView({ session }: SidePartProps<undefined>) {
  const { t } = useMessages(messages);
  const runs = useThings(session, { kind: ArbiterRun });
  if (runs.kind === "loading") {
    return null;
  }
  if (runs.kind === "failed") {
    return <ErrorLine text={runs.error} />;
  }
  if (runs.kind === "unavailable") {
    return runs.why === undefined ? null : <ErrorLine text={runs.why} />;
  }
  const primary = runs.rows[0];
  if (primary === undefined) {
    return (
      <Stack align="stretch" data-arbiter-swarm-pane-empty gap="small">
        <Text>{t("swarmPaneEmpty")}</Text>
      </Stack>
    );
  }
  return <SwarmSideRunBody thing={primary.thing as ArbiterRunId} workspace={session} />;
}

/** Command palette handler mounted alongside a session's side area to open the Swarm pane. */
function ArbiterSwarmCommands({ open }: SideCommandsProps<undefined>) {
  useCommand(OpenSwarmCommand, () => {
    open(undefined);
  });
  return null;
}

/** `SessionParts` side entry for the live Arbiter Swarm pane. */
export const ARBITER_SWARM_SIDE_PART = sidePart({
  token: ArbiterSwarmPane,
  title: messages.message("swarmPaneTitle"),
  icon: StepsIcon,
  component: ArbiterSwarmSideView,
  placement: "beside",
  opens: "menu",
  tabs: "one",
  commands: ArbiterSwarmCommands,
});

function ActiveSwarmsSection({
  root,
  model,
}: {
  readonly root: WorkspaceId;
  readonly model: RailModel;
}) {
  const listed = model.source.useThings(root);
  const grouping = model.source.useGrouping();
  const levelThings = model.things(root, model.rootPath, listed, grouping);
  if (levelThings.kind !== "ready") {
    return null;
  }
  const swarmRows = levelThings.content.filter((row) => row.thingKind === ArbiterRun.name);
  if (swarmRows.length === 0) {
    return null;
  }
  return (
    <>
      {swarmRows.map((row) => (
        <RailRowView key={row.thing} model={model} row={row} />
      ))}
    </>
  );
}

/** Coding rail body section surfacing active `ArbiterRun` swarms at the rail root. */
export const ARBITER_RAIL_SECTION: CodingRailSection = {
  slot: "body",
  part: arbiterPlugin.id("swarms"),
  title: messages.message("swarmRailSection"),
  order: 35,
  component: ActiveSwarmsSection,
};
