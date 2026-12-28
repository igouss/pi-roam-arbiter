import { defineFacet } from "@earendil-works/pi-roam/v1";
import { type WasmBundleOptions, WasmKernelHost } from "./kernel.ts";
import { type RunRequestDispatcher, serveArbiterRun } from "./run.ts";
import { serveStore } from "./store.ts";

/** Options for constructing the `igouss.arbiter` server facet. */
export interface ArbiterServerOptions {
  readonly wasm?: WasmBundleOptions;
  readonly dispatcher?: RunRequestDispatcher;
}

/** Creates the `igouss.arbiter` server facet with optional injected WASM/dispatch hooks. */
export function createArbiterServerFacet(options: ArbiterServerOptions = {}) {
  return defineFacet((host) => {
    const kernelHost = new WasmKernelHost(options.wasm);
    serveStore(host);
    serveArbiterRun(host, kernelHost, options.dispatcher);
  });
}

export default createArbiterServerFacet();
