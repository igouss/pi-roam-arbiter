// Zero-dependency ESM host wrapper for `arbiter_wasm.wasm`.
// Works identically on Node 22, Pi Roam plugins, Cloudflare Workers, and browsers.

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function toJsonString(value) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function isResponseLike(source) {
  return (
    source !== null &&
    typeof source === "object" &&
    typeof source.arrayBuffer === "function" &&
    !(source instanceof ArrayBuffer) &&
    !ArrayBuffer.isView(source)
  );
}

async function resolveInstance(source) {
  if (source instanceof WebAssembly.Module) {
    return WebAssembly.instantiate(source, {});
  }
  const awaited = await source;
  if (awaited instanceof WebAssembly.Module) {
    return WebAssembly.instantiate(awaited, {});
  }
  if (isResponseLike(awaited)) {
    if (typeof WebAssembly.instantiateStreaming === "function") {
      try {
        const { instance } = await WebAssembly.instantiateStreaming(awaited, {});
        return instance;
      } catch {
        const bytes = await awaited.arrayBuffer();
        const { instance } = await WebAssembly.instantiate(bytes, {});
        return instance;
      }
    }
    const bytes = await awaited.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return instance;
  }
  const { instance } = await WebAssembly.instantiate(awaited, {});
  return instance;
}

/**
 * Instantiates the pure `arbiter-wasm` linear-memory C ABI module.
 * @param {BufferSource | WebAssembly.Module | Response | Promise<Response>} source
 */
export async function instantiateArbiter(source) {
  const instance = await resolveInstance(source);
  const exports = instance.exports;
  const {
    memory,
    arbiter_alloc,
    arbiter_dealloc,
    arbiter_validate_topology,
    arbiter_initial_state,
    arbiter_decide,
    arbiter_step,
    arbiter_snapshot_summary,
    arbiter_orientation,
    arbiter_state_digest,
  } = exports;

  function withInput(text, fn) {
    const bytes = encoder.encode(text);
    const len = bytes.byteLength;
    const ptr = arbiter_alloc(len);
    if (len > 0 && ptr === 0) {
      throw new RangeError(`arbiter_alloc(${len}) returned null`);
    }
    if (len > 0) {
      new Uint8Array(memory.buffer, ptr, len).set(bytes);
    }
    try {
      return fn(ptr, len);
    } finally {
      if (len > 0) {
        arbiter_dealloc(ptr, len);
      }
    }
  }

  function readPackedOutput(packed) {
    const unsigned = BigInt.asUintN(64, packed);
    const outPtr = Number(unsigned >> 32n);
    const outLen = Number(unsigned & 0xffff_ffffn);
    if (outLen === 0) {
      return "";
    }
    if (outPtr === 0) {
      throw new RangeError("arbiter WASM call returned null output buffer");
    }
    try {
      // Refresh Uint8Array view after the WASM call in case memory.grow detached earlier views.
      const slice = new Uint8Array(memory.buffer, outPtr, outLen);
      return decoder.decode(slice);
    } finally {
      arbiter_dealloc(outPtr, outLen);
    }
  }

  const validateTopologyRaw = (topologyJson) =>
    withInput(topologyJson, (ptr, len) =>
      readPackedOutput(arbiter_validate_topology(ptr, len)),
    );

  const initialStateRaw = (topologyJson) =>
    withInput(topologyJson, (ptr, len) =>
      readPackedOutput(arbiter_initial_state(ptr, len)),
    );

  const decideRaw = (stateJson, commandJson, envJson) =>
    withInput(stateJson, (sPtr, sLen) =>
      withInput(commandJson, (cPtr, cLen) =>
        withInput(envJson, (ePtr, eLen) =>
          readPackedOutput(arbiter_decide(sPtr, sLen, cPtr, cLen, ePtr, eLen)),
        ),
      ),
    );

  const stepRaw = (stateJson, commandJson, envJson) =>
    withInput(stateJson, (sPtr, sLen) =>
      withInput(commandJson, (cPtr, cLen) =>
        withInput(envJson, (ePtr, eLen) =>
          readPackedOutput(arbiter_step(sPtr, sLen, cPtr, cLen, ePtr, eLen)),
        ),
      ),
    );

  const snapshotSummaryRaw = (stateJson) =>
    withInput(stateJson, (ptr, len) =>
      readPackedOutput(arbiter_snapshot_summary(ptr, len)),
    );

  const orientationRaw = (stateJson) =>
    withInput(stateJson, (ptr, len) =>
      readPackedOutput(arbiter_orientation(ptr, len)),
    );

  const stateDigestRaw = (stateJson) =>
    withInput(stateJson, (ptr, len) =>
      readPackedOutput(arbiter_state_digest(ptr, len)),
    );

  return {
    exports,
    validateTopologyRaw,
    initialStateRaw,
    decideRaw,
    stepRaw,
    snapshotSummaryRaw,
    orientationRaw,
    stateDigestRaw,
    validateTopology: (topology) => JSON.parse(validateTopologyRaw(toJsonString(topology))),
    initialState: (topology) => JSON.parse(initialStateRaw(toJsonString(topology))),
    decide: (state, command, env) =>
      JSON.parse(decideRaw(toJsonString(state), toJsonString(command), toJsonString(env))),
    step: (state, command, env) =>
      JSON.parse(stepRaw(toJsonString(state), toJsonString(command), toJsonString(env))),
    snapshotSummary: (state) => JSON.parse(snapshotSummaryRaw(toJsonString(state))),
    orientation: (state) => JSON.parse(orientationRaw(toJsonString(state))),
    stateDigest: (state) => JSON.parse(stateDigestRaw(toJsonString(state))),
  };
}
