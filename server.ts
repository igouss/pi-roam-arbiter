import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { ARBITER_TOOL_SWITCHES, ArbiterTools, ArbiterToolsSwitches } from "./contract.ts";
import { AdapterDispatcher, createPiRoamHostPorts, type HostPorts } from "./dispatcher.ts";
import { type WasmBundleOptions, WasmKernelHost } from "./kernel.ts";
import { arbiterPlugin } from "./plugin.ts";
import { type RunRequestDispatcher, serveArbiterRun } from "./run.ts";
import { ArbiterStore, serveStore } from "./store.ts";

/** Options for constructing the `igouss.arbiter` server facet. */
export interface ArbiterServerOptions {
  readonly wasm?: WasmBundleOptions;
  readonly dispatcher?: RunRequestDispatcher;
  readonly ports?: Partial<HostPorts>;
}

/** Creates the `igouss.arbiter` server facet with optional injected WASM/dispatch hooks. */
export function createArbiterServerFacet(options: ArbiterServerOptions = {}) {
  return defineFacet((host) => {
    const kernelHost = new WasmKernelHost(options.wasm);
    const dispatcher =
      options.dispatcher ??
      new AdapterDispatcher({
        ...createPiRoamHostPorts(),
        ...options.ports,
      });
    serveStore(host);
    serveArbiterRun(host, kernelHost, dispatcher);
    serveToolSwitches(host, ArbiterTools, ARBITER_TOOL_SWITCHES, ArbiterToolsSwitches);
    contribute(host, arbiterPlugin.id("forget-session"), (self) => {
      const store = self.get(ArbiterStore, {});
      self.contribute(SessionRemoved, async (session, ctx) => {
        await store.forgetSession({ session }, ctx);
      });
    });
  });
}

export default createArbiterServerFacet();
