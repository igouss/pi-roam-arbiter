import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { hotSwapProbe } from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "@igouss/pi-roam-kit/testing";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

it("survives live Pi Roam hot-swap reloads without retaining old facet generations", async () => {
  const staged = await stagePlugin({
    root: REPO_ROOT,
    prefix: "pi-roam-arbiter-",
    extraDirs: ["wasm"],
  });
  try {
    const report = await hotSwapProbe(
      {
        lane: "idle",
        plugins: [staged.dir],
        applies: 2,
      },
      ctx,
    );
    assert.deepEqual([...report.retained, ...report.applyFailures], [], report.text);
  } finally {
    await staged.cleanup();
  }
});
