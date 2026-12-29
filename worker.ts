import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
  switchedTools,
  switchesTools,
  thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ARBITER_NAMESPACE, buildArbiterTools } from "./agent-tools.ts";
import { ARBITER_TOOL_SWITCHES, ArbiterRun, ArbiterTools } from "./contract.ts";
import { arbiterPlugin } from "./plugin.ts";

export default defineFacet((host, self) => {
  thingHarness(self, ArbiterRun);
  contribute(host, arbiterPlugin.id("agent-tools"), (part) =>
    switchedTools(
      part,
      ArbiterTools,
      buildArbiterTools(part.registry(WorkerRuntime).value.session),
      ARBITER_NAMESPACE,
    ),
  );
  switchesTools(self, ArbiterTools, {
    description: `Arbiter tool switches: controls which tools of \`${ARBITER_NAMESPACE.name}\` agents receive at and below this place.`,
    names: ARBITER_TOOL_SWITCHES,
    seed: "Arbiter tools",
  });
});
