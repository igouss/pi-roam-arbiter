import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingHarness, thingTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { AGENT_TOOLS } from "./agent-tools.ts";
import { ArbiterRun } from "./contract.ts";

export default defineFacet((_host, self) => {
  thingHarness(self, ArbiterRun);
  thingTools(self, ArbiterRun, AGENT_TOOLS);
});
