import {
  Button,
  Card,
  Chip,
  CodeSnippet,
  KeyValue,
  Stack,
  Table,
  Text,
} from "@earendil-works/elanor-react";
import {
  ErrorLine,
  RowHeading,
  type ThingViewProps,
  useAction,
  useCommand,
  useMessages,
  useMessageText,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type {
  ArbiterRun,
  BoardEntryView,
  BoardSubscriptionView,
  BudgetPoolView,
  ChannelDepthView,
  LockLeaseView,
  PeerBindingsMap,
  PendingRequestRecord,
  PromotionCandidateView,
  ReplayBundle,
  RunConfig,
  RunSummary,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { ExportReplayCommand } from "./run-shell.tsx";

/** State members watched by the native `igouss.arbiter.run` status view. */
export const RUN_PAGE_READ = [
  "topologyName",
  "schemaVersion",
  "stage",
  "doctrineRev",
  "clock",
  "stateDigest",
  "summary",
  "pendingRequests",
  "peerBindings",
  "config",
  "lastProblem",
] as const;

function triggerJsonDownload(filename: string, payload: string): void {
  if (typeof URL.createObjectURL !== "function" || typeof Blob !== "function") {
    return;
  }
  const blob = new Blob([payload], { type: "application/json" });
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(href);
}

/** Native zero-iframe status view for an `igouss.arbiter.run` (`req:plugin.native_status_page`). */
export function RunPage({ held }: ThingViewProps<typeof ArbiterRun, typeof RUN_PAGE_READ>) {
  const { t } = useMessages(messages);
  const text = useMessageText();
  const {
    topologyName,
    schemaVersion,
    stage,
    doctrineRev,
    clock,
    stateDigest,
    summary,
    pendingRequests,
    peerBindings,
    config,
    lastProblem,
  } = held.data;
  const exportAction = useAction(held);
  const resetAction = useAction(held);
  const [exportedBundle, setExportedBundle] = useState<ReplayBundle>();
  const [confirmReset, setConfirmReset] = useState(false);

  const inspect = held.can.inspect;
  const govern = held.can.govern;

  const handleExport = async () => {
    if (inspect === undefined) {
      return;
    }
    const result = await exportAction.run((ctx) => inspect.exportReplay({}, ctx));
    if (result.kind === "done") {
      setExportedBundle(result.value);
      triggerJsonDownload(
        `${topologyName || "arbiter"}-replay-bundle.json`,
        JSON.stringify(result.value, null, 2),
      );
    }
  };

  useCommand(ExportReplayCommand, inspect === undefined ? undefined : handleExport);

  const handleReset = async () => {
    if (govern === undefined) {
      return;
    }
    setConfirmReset(false);
    await resetAction.run((ctx) => govern.reset({}, ctx));
  };

  return (
    <Stack align="stretch" data-arbiter-run-page gap="medium">
      <StageHeader
        clock={clock}
        doctrineRev={doctrineRev}
        polish={summary.polish}
        schemaVersion={schemaVersion}
        stage={stage}
        stateDigest={stateDigest}
        topologyName={topologyName}
      />

      {lastProblem === null ? null : <ErrorLine text={text(lastProblem.message)} />}

      <DispatchPolicyCard config={config} />
      <LedgerSection summary={summary} />
      <LocksTable locks={summary.locks} />
      <ChannelsTable channels={summary.channels} />
      <BudgetsTable budgets={summary.budgets} />
      <BoardEntriesTable entries={summary.recentBoardEntries} />
      <BoardSubscriptionsTable subscriptions={summary.boardSubscriptions} />
      <PeerBindingsTable bindings={peerBindings} />
      <PendingRequestsTable requests={pendingRequests} />
      <HabitsTable candidates={summary.promotionCandidates} />

      <RowHeading>{t("replayHeading")}</RowHeading>
      <Stack align="stretch" gap="xSmall">
        <Stack direction="row" gap="xSmall" wrap="wrap">
          <Button
            disabled={inspect === undefined}
            hierarchy="primary"
            onClick={() => {
              handleExport().catch(() => undefined);
            }}
            pending={exportAction.pending}
          >
            {t("exportReplayButton")}
          </Button>
          {govern === undefined ? null : confirmReset ? (
            <Button
              disabled={resetAction.pending}
              onClick={() => {
                handleReset().catch(() => undefined);
              }}
              semantic="negative"
            >
              {t("resetConfirm")}
            </Button>
          ) : (
            <Button disabled={resetAction.pending} onClick={() => setConfirmReset(true)}>
              {t("resetButton")}
            </Button>
          )}
        </Stack>
        {confirmReset ? <Text>{t("resetHint")}</Text> : null}
        <ErrorLine text={exportAction.error} />
        <ErrorLine text={resetAction.error} />
        {exportedBundle === undefined ? null : (
          <Stack align="stretch" data-replay-export gap="xSmall">
            <CodeSnippet languageName="JSON">{JSON.stringify(exportedBundle, null, 2)}</CodeSnippet>
          </Stack>
        )}
      </Stack>
    </Stack>
  );
}

function StageHeader({
  topologyName,
  schemaVersion,
  stage,
  polish,
  doctrineRev,
  clock,
  stateDigest,
}: {
  readonly topologyName: string;
  readonly schemaVersion: number;
  readonly stage: string;
  readonly polish: string;
  readonly doctrineRev: number;
  readonly clock: number;
  readonly stateDigest: string;
}) {
  const { t } = useMessages(messages);
  const stageSemantic = stage === "execution_space" ? "positive" : "warning";
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("stageHeading")}</RowHeading>
      <Stack align="center" direction="row" gap="xSmall" wrap="wrap">
        <Chip.Root semantic={stageSemantic} variant="soft">
          <Chip.Label>{stage}</Chip.Label>
        </Chip.Root>
        <Chip.Root semantic={polish === "polished" ? "positive" : "neutral"} variant="outline">
          <Chip.Label>{polish}</Chip.Label>
        </Chip.Root>
        <Text>{`${topologyName} (v${schemaVersion})`}</Text>
      </Stack>
      <KeyValue.Grid>
        <KeyValue.Key>{t("doctrineRevLabel")}</KeyValue.Key>
        <KeyValue.Value>{String(doctrineRev)}</KeyValue.Value>
        <KeyValue.Key>{t("clockLabel")}</KeyValue.Key>
        <KeyValue.Value>{String(clock)}</KeyValue.Value>
        <KeyValue.Key>{t("digestLabel")}</KeyValue.Key>
        <KeyValue.Value>{stateDigest}</KeyValue.Value>
      </KeyValue.Grid>
    </Stack>
  );
}

function DispatchPolicyCard({ config }: { readonly config: RunConfig }) {
  const { t } = useMessages(messages);
  const modelEntries = Object.entries(config.profileModels);
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("dispatchPolicyHeading")}</RowHeading>
      <KeyValue.Grid>
        <KeyValue.Key>{t("verifyMachineLabel")}</KeyValue.Key>
        <KeyValue.Value>{config.verifyMachine ?? t("verifyMachineNone")}</KeyValue.Value>
        <KeyValue.Key>{t("allowLocalVerifyLabel")}</KeyValue.Key>
        <KeyValue.Value>{config.allowLocalVerify ? "Enabled" : "Disabled"}</KeyValue.Value>
        <KeyValue.Key>{t("autoDispatchAgentsLabel")}</KeyValue.Key>
        <KeyValue.Value>
          {config.autoDispatchAgents ? "Auto-dispatch" : "Pull / advisory"}
        </KeyValue.Value>
        <KeyValue.Key>{t("profileModelsLabel")}</KeyValue.Key>
        <KeyValue.Value>
          {modelEntries.length > 0
            ? modelEntries
                .map(([profile, choice]) => `${profile}=${choice.model} (${choice.thinking})`)
                .join(", ")
            : "Default workspace model"}
        </KeyValue.Value>
      </KeyValue.Grid>
    </Stack>
  );
}

function LedgerSection({ summary }: { readonly summary: RunSummary }) {
  const { t } = useMessages(messages);
  const { ledger } = summary;
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("ledgerHeading")}</RowHeading>
      <Stack direction="row" gap="xSmall" wrap="wrap">
        <Card label="Ingested" value={String(ledger.total_ingested)} />
        <Card label="In channels" value={String(ledger.in_channels)} />
        <Card label="In operators" value={String(ledger.in_operators)} />
        <Card label="Delivered" value={String(ledger.delivered)} />
        <Card label="Rejected" value={String(ledger.rejected_at_ingress)} />
        <Card label="Quarantined" value={String(ledger.quarantined)} />
        <Card label="In-flight jobs" value={String(summary.inflightJobs)} />
        <Card label="Active locks" value={String(summary.activeLocks)} />
        <Card label="Ready nodes" value={String(summary.readyWorkNodes)} />
        <Card label="Promoted habits" value={String(summary.promotedHabits)} />
      </Stack>
    </Stack>
  );
}

function LocksTable({ locks }: { readonly locks: readonly LockLeaseView[] }) {
  const { t } = useMessages(messages);
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("locksHeading")}</RowHeading>
      {locks.length === 0 ? (
        <Text>{t("noLocks")}</Text>
      ) : (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Scope</Table.HeaderCell>
                <Table.HeaderCell>Owner</Table.HeaderCell>
                <Table.HeaderCell>Work node</Table.HeaderCell>
                <Table.HeaderCell>Expires at</Table.HeaderCell>
                <Table.HeaderCell>Reason</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {locks.map((lock) => (
                <Table.Row key={lock.scope}>
                  <Table.Cell>
                    <Table.CellPrimary>{lock.scope}</Table.CellPrimary>
                  </Table.Cell>
                  <Table.Cell>{lock.owner}</Table.Cell>
                  <Table.Cell>
                    <Table.CellSecondary>{lock.workNodeId ?? "—"}</Table.CellSecondary>
                  </Table.Cell>
                  <Table.Cell>{String(lock.expiresAt)}</Table.Cell>
                  <Table.Cell>
                    <Table.CellSecondary>{lock.reason}</Table.CellSecondary>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      )}
    </Stack>
  );
}

function ChannelsTable({ channels }: { readonly channels: readonly ChannelDepthView[] }) {
  const { t } = useMessages(messages);
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("channelsHeading")}</RowHeading>
      {channels.length === 0 ? (
        <Text>{t("noChannels")}</Text>
      ) : (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Channel</Table.HeaderCell>
                <Table.HeaderCell>Route</Table.HeaderCell>
                <Table.HeaderCell>Item kind</Table.HeaderCell>
                <Table.HeaderCell>Depth</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {channels.map((ch) => (
                <Table.Row key={ch.id}>
                  <Table.Cell>
                    <Table.CellPrimary>{ch.id}</Table.CellPrimary>
                  </Table.Cell>
                  <Table.Cell>
                    <Table.CellSecondary>{`${ch.from} -> ${ch.to}`}</Table.CellSecondary>
                  </Table.Cell>
                  <Table.Cell>{ch.itemKind}</Table.Cell>
                  <Table.Cell>{`${ch.depth} / ${ch.capacity}`}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      )}
    </Stack>
  );
}

function BudgetsTable({ budgets }: { readonly budgets: readonly BudgetPoolView[] }) {
  const { t } = useMessages(messages);
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("budgetsHeading")}</RowHeading>
      {budgets.length === 0 ? (
        <Text>{t("noBudgets")}</Text>
      ) : (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Pool</Table.HeaderCell>
                <Table.HeaderCell>Usage</Table.HeaderCell>
                <Table.HeaderCell>Reserved</Table.HeaderCell>
                <Table.HeaderCell>Ceiling</Table.HeaderCell>
                <Table.HeaderCell>Headroom</Table.HeaderCell>
                <Table.HeaderCell>Breaker</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {budgets.map((pool) => {
                const ceiling = pool.spendLimit + pool.burstReserve;
                const headroom = Math.max(0, ceiling - pool.activeUsage - pool.reservedInflight);
                return (
                  <Table.Row key={pool.id}>
                    <Table.Cell>
                      <Table.CellPrimary>{pool.id}</Table.CellPrimary>
                    </Table.Cell>
                    <Table.Cell>{String(pool.activeUsage)}</Table.Cell>
                    <Table.Cell>{String(pool.reservedInflight)}</Table.Cell>
                    <Table.Cell>{String(ceiling)}</Table.Cell>
                    <Table.Cell>{String(headroom)}</Table.Cell>
                    <Table.Cell>
                      <Chip.Root
                        semantic={pool.breaker === "open" ? "negative" : "positive"}
                        variant="soft"
                      >
                        <Chip.Label>
                          {pool.breaker === "open" && pool.cooldownUntil !== null
                            ? `open (until ${pool.cooldownUntil})`
                            : pool.breaker}
                        </Chip.Label>
                      </Chip.Root>
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      )}
    </Stack>
  );
}

function BoardEntriesTable({ entries }: { readonly entries: readonly BoardEntryView[] }) {
  const { t } = useMessages(messages);
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("boardHeading")}</RowHeading>
      {entries.length === 0 ? (
        <Text>{t("noBoardEntries")}</Text>
      ) : (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Board</Table.HeaderCell>
                <Table.HeaderCell>Entry</Table.HeaderCell>
                <Table.HeaderCell>Signal</Table.HeaderCell>
                <Table.HeaderCell>Author</Table.HeaderCell>
                <Table.HeaderCell>Topic</Table.HeaderCell>
                <Table.HeaderCell>Woken</Table.HeaderCell>
                <Table.HeaderCell>Shed</Table.HeaderCell>
                <Table.HeaderCell>Tick</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {entries.map((entry) => (
                <Table.Row key={`${entry.boardId}:${entry.entryId}`}>
                  <Table.Cell>
                    <Table.CellSecondary>{entry.boardId}</Table.CellSecondary>
                  </Table.Cell>
                  <Table.Cell>
                    <Table.CellPrimary>{entry.entryId}</Table.CellPrimary>
                  </Table.Cell>
                  <Table.Cell>
                    <Table.CellSecondary>{entry.signalKind ?? "note"}</Table.CellSecondary>
                  </Table.Cell>
                  <Table.Cell>{entry.author}</Table.Cell>
                  <Table.Cell>{entry.topic}</Table.Cell>
                  <Table.Cell>
                    <Table.CellSecondary>
                      {entry.wokenSubscribers.length > 0
                        ? entry.wokenSubscribers.join(", ")
                        : "none"}
                    </Table.CellSecondary>
                  </Table.Cell>
                  <Table.Cell>
                    <Table.CellSecondary>
                      {entry.shedSubscribers.length > 0 ? entry.shedSubscribers.join(", ") : "—"}
                    </Table.CellSecondary>
                  </Table.Cell>
                  <Table.Cell>{String(entry.postedAt)}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      )}
    </Stack>
  );
}

function BoardSubscriptionsTable({
  subscriptions,
}: {
  readonly subscriptions: readonly BoardSubscriptionView[];
}) {
  const { t } = useMessages(messages);
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("boardSubscriptionsHeading")}</RowHeading>
      {subscriptions.length === 0 ? (
        <Text>{t("noBoardSubscriptions")}</Text>
      ) : (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Board</Table.HeaderCell>
                <Table.HeaderCell>Subscriber</Table.HeaderCell>
                <Table.HeaderCell>Topics</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {subscriptions.map((sub) => (
                <Table.Row key={`${sub.boardId}:${sub.subscriberId}`}>
                  <Table.Cell>
                    <Table.CellSecondary>{sub.boardId}</Table.CellSecondary>
                  </Table.Cell>
                  <Table.Cell>
                    <Table.CellPrimary>{sub.subscriberId}</Table.CellPrimary>
                  </Table.Cell>
                  <Table.Cell>{sub.topics.join(", ")}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      )}
    </Stack>
  );
}

function PeerBindingsTable({ bindings }: { readonly bindings: PeerBindingsMap }) {
  const { t } = useMessages(messages);
  const rows = Object.entries(bindings).sort(([a], [b]) => a.localeCompare(b));
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("peerBindingsHeading")}</RowHeading>
      {rows.length === 0 ? (
        <Text>{t("noPeerBindings")}</Text>
      ) : (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Peer ID</Table.HeaderCell>
                <Table.HeaderCell>Session ID</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {rows.map(([peerId, session]) => (
                <Table.Row key={peerId}>
                  <Table.Cell>
                    <Table.CellPrimary>{peerId}</Table.CellPrimary>
                  </Table.Cell>
                  <Table.Cell>
                    <Table.CellSecondary>{session}</Table.CellSecondary>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      )}
    </Stack>
  );
}

function PendingRequestsTable({
  requests,
}: {
  readonly requests: readonly PendingRequestRecord[];
}) {
  const { t } = useMessages(messages);
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("pendingRequestsHeading")}</RowHeading>
      {requests.length === 0 ? (
        <Text>{t("noPendingRequests")}</Text>
      ) : (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Request ID</Table.HeaderCell>
                <Table.HeaderCell>Kind</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
                <Table.HeaderCell>Tick</Table.HeaderCell>
                <Table.HeaderCell>Last error</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {requests.map((req) => (
                <Table.Row key={req.id}>
                  <Table.Cell>
                    <Table.CellPrimary>{req.id}</Table.CellPrimary>
                  </Table.Cell>
                  <Table.Cell>{req.requestKind}</Table.Cell>
                  <Table.Cell>
                    <Chip.Root
                      semantic={req.dispatchStatus === "failed" ? "negative" : "neutral"}
                      variant="outline"
                    >
                      <Chip.Label>{req.dispatchStatus}</Chip.Label>
                    </Chip.Root>
                  </Table.Cell>
                  <Table.Cell>{String(req.emittedAtTick)}</Table.Cell>
                  <Table.Cell>
                    <Table.CellSecondary>{req.lastError ?? "—"}</Table.CellSecondary>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      )}
    </Stack>
  );
}

function HabitsTable({ candidates }: { readonly candidates: readonly PromotionCandidateView[] }) {
  const { t } = useMessages(messages);
  return (
    <Stack align="stretch" gap="xSmall">
      <RowHeading>{t("habitsHeading")}</RowHeading>
      {candidates.length === 0 ? (
        <Text>{t("noHabits")}</Text>
      ) : (
        <Table.Container>
          <Table.Root>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>Pattern</Table.HeaderCell>
                <Table.HeaderCell>Traces</Table.HeaderCell>
                <Table.HeaderCell>Ritual hits</Table.HeaderCell>
                <Table.HeaderCell>Lifecycle</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {candidates.map((cand) => (
                <Table.Row key={cand.pattern}>
                  <Table.Cell>
                    <Table.CellPrimary>{cand.pattern}</Table.CellPrimary>
                  </Table.Cell>
                  <Table.Cell>{String(cand.verifiedTraces)}</Table.Cell>
                  <Table.Cell>{String(cand.ritualHits)}</Table.Cell>
                  <Table.Cell>{cand.lifecycleState}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.Container>
      )}
    </Stack>
  );
}
