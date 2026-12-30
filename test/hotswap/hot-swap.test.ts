import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { hotSwapProbe } from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../stage-plugin.ts";

it("survives live Pi Roam hot-swap reloads without retaining old facet generations", async () => {
  const staged = await stagePlugin();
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
