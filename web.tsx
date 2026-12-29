import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { StepsIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { ARBITER_TOOL_SWITCHES, ArbiterRun, ArbiterRunView, ArbiterTools } from "./contract.ts";
import { messages } from "./messages.ts";
import { RunMake } from "./run-make.tsx";
import { RUN_PAGE_READ, RunPage } from "./run-page.tsx";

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
  });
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
      "export-replay": { label: messages.message("switchExportReplay") },
      step: {
        heading: messages.message("switchGroupOperate"),
        label: messages.message("switchStep"),
      },
      "claim-work": { label: messages.message("switchClaimWork") },
      "complete-work-node": { label: messages.message("switchCompleteWorkNode") },
      complete: { label: messages.message("switchComplete") },
      "board-post": { label: messages.message("switchBoardPost") },
      "board-subscribe": { label: messages.message("switchBoardSubscribe") },
      "board-unsubscribe": { label: messages.message("switchBoardUnsubscribe") },
      "board-open-task": { label: messages.message("switchBoardOpenTask") },
      "board-claim": { label: messages.message("switchBoardClaim") },
      "bind-peer-session": { label: messages.message("switchBindPeerSession") },
      "confirm-doctrine-reload": { label: messages.message("switchConfirmDoctrineReload") },
      "record-adversarial-review": { label: messages.message("switchRecordAdversarialReview") },
      "handle-compaction": { label: messages.message("switchHandleCompaction") },
      "polish-work-graph": {
        heading: messages.message("switchGroupGovern"),
        label: messages.message("switchPolishWorkGraph"),
      },
      "set-stage": { label: messages.message("switchSetStage") },
      "apply-patch": { label: messages.message("switchApplyPatch") },
    },
  });
  self.contribute(Translations, messages.translations);
});
