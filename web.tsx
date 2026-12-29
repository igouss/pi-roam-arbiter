import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  command,
  Recommended,
  requestForm,
  StepsIcon,
  thingPage,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import {
  ARBITER_TOOL_SWITCHES,
  ArbiterLockOverride,
  ArbiterRun,
  ArbiterRunView,
  ArbiterTools,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { arbiterPlugin } from "./plugin.ts";
import { RunMake } from "./run-make.tsx";
import { RUN_PAGE_READ, RunPage } from "./run-page.tsx";
import { RUN_SETTINGS_READ, RunSettingsPart } from "./run-settings.tsx";
import {
  ARBITER_RAIL_SECTION,
  ARBITER_SWARM_SIDE_PART,
  ArbiterSessionChip,
  ExportReplayCommand,
  OpenSwarmCommand,
  registerArbiterToolCards,
} from "./run-shell.tsx";

export default defineFacet((_host, self) => {
  thingPage(self, ArbiterRun, {
    title: messages.message("kindTitle"),
    icon: StepsIcon,
    views: [
      {
        id: ArbiterRunView,
        title: messages.message("statusViewTitle"),
        area: "main",
        component: RunPage,
        read: RUN_PAGE_READ,
      },
    ],
    make: { component: RunMake },
    settings: { component: RunSettingsPart, read: RUN_SETTINGS_READ },
  });
  requestForm(self, ArbiterLockOverride);
  thingMention(self, ArbiterRun, {
    title: messages.message("kindTitle"),
    icon: StepsIcon,
  });
  registerArbiterToolCards(self);
  command(self, OpenSwarmCommand);
  command(self, ExportReplayCommand);
  self.contribute(SessionParts, [
    {
      slot: "header",
      part: arbiterPlugin.id("session-chip"),
      component: ArbiterSessionChip,
    },
    ARBITER_SWARM_SIDE_PART,
  ]);
  self.contribute(CodingRailSections, [ARBITER_RAIL_SECTION]);
  self.contribute(Recommended, [
    { place: Project, kinds: [ArbiterRun] },
    { place: SessionWorkspace, kinds: [ArbiterRun] },
  ]);
  switchesPage(self, ArbiterTools, {
    title: messages.message("toolsKindTitle"),
    icon: StepsIcon,
    note: messages.message("toolsNote"),
    hiddenLine: messages.message("toolsHiddenLine"),
    switches: ARBITER_TOOL_SWITCHES,
    labels: {
      make: {
        heading: messages.message("switchGroupInspect"),
        label: messages.message("switchMake"),
      },
      snapshot: { label: messages.message("switchSnapshot") },
      digest: { label: messages.message("switchDigest") },
      decide: { label: messages.message("switchDecide") },
      export_replay: { label: messages.message("switchExportReplay") },
      step: {
        heading: messages.message("switchGroupOperate"),
        label: messages.message("switchStep"),
      },
      claim_work: { label: messages.message("switchClaimWork") },
      complete_work_node: { label: messages.message("switchCompleteWorkNode") },
      complete: { label: messages.message("switchComplete") },
      board_post: { label: messages.message("switchBoardPost") },
      board_subscribe: { label: messages.message("switchBoardSubscribe") },
      board_unsubscribe: { label: messages.message("switchBoardUnsubscribe") },
      board_open_task: { label: messages.message("switchBoardOpenTask") },
      board_claim: { label: messages.message("switchBoardClaim") },
      bind_peer_session: { label: messages.message("switchBindPeerSession") },
      confirm_doctrine_reload: { label: messages.message("switchConfirmDoctrineReload") },
      record_adversarial_review: { label: messages.message("switchRecordAdversarialReview") },
      handle_compaction: { label: messages.message("switchHandleCompaction") },
      polish_work_graph: {
        heading: messages.message("switchGroupGovern"),
        label: messages.message("switchPolishWorkGraph"),
      },
      set_stage: { label: messages.message("switchSetStage") },
      apply_patch: { label: messages.message("switchApplyPatch") },
    },
  });
  self.contribute(Translations, messages.translations);
});
