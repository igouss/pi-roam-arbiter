import { contribute, defineFacet, withTicks } from "@earendil-works/pi-roam/v1";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
  againAll,
  againWhen,
  switchedTools,
  switchesTools,
  thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ARBITER_NAMESPACE, buildArbiterTools } from "./agent-tools.ts";
import { ARBITER_TOOL_SWITCHES, ArbiterRun, type ArbiterRunId, ArbiterTools } from "./contract.ts";
import { arbiterPlugin } from "./plugin.ts";
import {
  createLockGuardHook,
  formatLiveArbiterInstructions,
  type ObservedArbiterRun,
} from "./worker-governance.ts";

export default defineFacet((host, self) => {
  contribute(host, arbiterPlugin.id("run-harness"), (part) => {
    const session = part.registry(WorkerRuntime).value.session;
    thingHarness(part, ArbiterRun, (things) => {
      const readable = things.flatMap((held) => {
        const inspect = withTicks(held.ref, "inspect");
        return inspect === undefined ? [] : [{ run: held.thing as ArbiterRunId, ref: inspect }];
      });
      if (readable.length === 0) {
        return {};
      }
      const observed: ObservedArbiterRun[] = readable.map(({ run, ref }) => ({
        run,
        stage: ref.stage.value,
        clock: ref.clock.value,
        summary: ref.summary.value,
        peerBindings: ref.peerBindings.value,
      }));
      const instructions = formatLiveArbiterInstructions(session, observed);
      return {
        ...(instructions === undefined ? {} : { instructions }),
        hooks: [createLockGuardHook(session, observed)],
        again: againAll(
          ...readable.flatMap(({ ref }) => [
            againWhen([ref.stage], (stage) => stage),
            againWhen([ref.summary], (summary) =>
              JSON.stringify({
                polish: summary.polish,
                locks: summary.locks,
                boards: summary.boardIds,
                breakers: summary.budgets.map((pool) => [pool.id, pool.breaker]),
              }),
            ),
            againWhen([ref.peerBindings], (peers) => JSON.stringify(peers)),
          ]),
        ),
      };
    });
  });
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
