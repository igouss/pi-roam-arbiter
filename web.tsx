import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { StepsIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { ArbiterRun, ArbiterRunView } from "./contract.ts";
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
  self.contribute(Translations, messages.translations);
});
