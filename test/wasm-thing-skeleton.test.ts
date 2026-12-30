import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, withTicks } from "@earendil-works/pi-roam/v1";
import { owner as machineOwner, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "@igouss/pi-roam-kit/testing";
import {
  ArbiterRun,
  type CommandLogSchema,
  type KernelJsonObject,
  type StepMethodResult,
} from "../contract.ts";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, "..");

function loadFixtureText(name: string): Promise<string> {
  const candidates = [
    process.env.ARBITER_REPO_DIR ? join(process.env.ARBITER_REPO_DIR, "examples", name) : "",
    resolve(REPO_ROOT, "..", "arbiter", "examples", name),
    join(TEST_DIR, "fixtures", name),
  ].filter((p) => p.length > 0);
  for (const path of candidates) {
    if (existsSync(path)) {
      return readFile(path, "utf8");
    }
  }
  return Promise.reject(new Error(`Missing fixture ${name}; checked ${candidates.join(", ")}`));
}

function verifyCliReplayParity(
  topoPath: string,
  logPath: string,
  expectedDigest: string,
  expectedLedger: unknown,
  expectedCount: number,
): void {
  const siblingCli = resolve(REPO_ROOT, "..", "arbiter", "target", "debug", "arbiter");
  const arbiterBin = process.env.ARBITER_BIN ?? (existsSync(siblingCli) ? siblingCli : "arbiter");
  try {
    const cliOut = execFileSync(arbiterBin, ["replay", "--json", topoPath, logPath], {
      encoding: "utf8",
    });
    const report = JSON.parse(cliOut) as {
      state_digest: string;
      ledger: unknown;
      commands_replayed: number;
    };
    assert.equal(report.state_digest, expectedDigest);
    assert.deepEqual(report.ledger, expectedLedger);
    assert.equal(report.commands_replayed, expectedCount);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" || process.env.ARBITER_BIN !== undefined) {
      throw err;
    }
  }
}

describe("slice:wasm-thing-skeleton", () => {
  it("validates canonical JSON IR, serializes concurrent steps, matches minimal-replay-log digest, round-trips with arbiter CLI, and survives restart", async () => {
    const topologyJson = await loadFixtureText("minimal-topology.json");
    const replayRaw = await loadFixtureText("minimal-replay-log.json");
    const replayLog = JSON.parse(replayRaw) as CommandLogSchema;

    const staged = await stagePlugin({
      root: REPO_ROOT,
      prefix: "pi-roam-arbiter-",
      extraDirs: ["wasm"],
    });
    let server = await testServer({ plugins: [staged.dir] }, ctx);
    const tempDir = await mkdtemp(join(tmpdir(), "arbiter-replay-verify-"));
    try {
      const owner = await machineOwner(server, ctx);
      const store = await thingsStore(server.host, ctx);

      await assert.rejects(
        () =>
          server.host.root(
            (ownerCtx) =>
              store.make(
                {
                  workspace: store.pi,
                  kind: ArbiterRun.name,
                  name: "Bad JSON",
                  input: { topologyJson: "{not valid json" },
                  by: { kind: "person", person: owner.person },
                },
                ownerCtx,
              ),
            ctx,
            { principal: owner },
          ),
        /parse_error/,
      );

      const invalidTopo = JSON.parse(topologyJson) as { channels: { capacity: number }[] };
      const firstChannel = invalidTopo.channels[0];
      assert.ok(firstChannel !== undefined);
      firstChannel.capacity = 0;
      await assert.rejects(
        () =>
          server.host.root(
            (ownerCtx) =>
              store.make(
                {
                  workspace: store.pi,
                  kind: ArbiterRun.name,
                  name: "Zero Cap",
                  input: { topologyJson: JSON.stringify(invalidTopo) },
                  by: { kind: "person", person: owner.person },
                },
                ownerCtx,
              ),
            ctx,
            { principal: owner },
          ),
        /zero_capacity_channel/,
      );

      const concurrentRunId = await server.host.root(
        (ownerCtx) =>
          store.make(
            {
              workspace: store.pi,
              kind: ArbiterRun.name,
              name: "Concurrent Run",
              input: { topologyJson },
              by: { kind: "person", person: owner.person },
            },
            ownerCtx,
          ),
        ctx,
        { principal: owner },
      );

      const concurrentTicks = await server.host.root(
        async (ownerCtx) => {
          const ref = withTicks(
            await ownerCtx.get(ArbiterRun.contract, {
              workspace: store.pi,
              thing: concurrentRunId,
            }),
            "operate",
          );
          assert.ok(ref !== undefined, "expected operate tick for owner");
          const calls = Array.from({ length: 6 }, () =>
            ref.step({ command: { cmd: "step" } }, ownerCtx),
          );
          const results = await Promise.all(calls);
          return results.map((res) => res.env.now);
        },
        ctx,
        { principal: owner },
      );
      assert.deepEqual(concurrentTicks, [1, 2, 3, 4, 5, 6]);

      const runId = await server.host.root(
        (ownerCtx) =>
          store.make(
            {
              workspace: store.pi,
              kind: ArbiterRun.name,
              name: "Minimal Replay Run",
              input: { topologyJson },
              by: { kind: "person", person: owner.person },
            },
            ownerCtx,
          ),
        ctx,
        { principal: owner },
      );

      const expectedDigest = "842977cb87d7f8da1350b5efc3de75c4";
      const expectedLedger = {
        total_ingested: 16,
        in_channels: 0,
        in_operators: 0,
        delivered: 15,
        rejected_at_ingress: 0,
        quarantined: 1,
      };

      await server.host.root(
        async (ownerCtx) => {
          const ref = withTicks(
            await ownerCtx.get(ArbiterRun.contract, { workspace: store.pi, thing: runId }),
            "operate",
          );
          assert.ok(ref !== undefined, "expected operate tick for owner");

          const initialDigest = ref.stateDigest.value;
          const firstEntry = replayLog.entries[0];
          assert.ok(firstEntry !== undefined);
          const preview = await ref.decide(
            { command: firstEntry.command as KernelJsonObject, env: firstEntry.env },
            ownerCtx,
          );
          assert.equal(preview.status, "ok");
          assert.equal(preview.stateDigest, initialDigest);
          assert.equal(ref.stateDigest.value, initialDigest);
          assert.equal(ref.clock.value, 0);

          for (let i = 0; i < replayLog.entries.length; i += 1) {
            const entry = replayLog.entries[i];
            assert.ok(entry !== undefined);
            const stepped: StepMethodResult = await ref.step(
              { command: entry.command as KernelJsonObject, env: entry.env },
              ownerCtx,
            );
            const actual: "applied" | "rejected" = stepped.status === "ok" ? "applied" : "rejected";
            assert.equal(
              actual,
              entry.expectation,
              `entry #${i} mismatch: expected ${entry.expectation}, got ${actual}`,
            );
          }

          assert.equal(ref.stateDigest.value, expectedDigest);
          assert.deepEqual(ref.summary.value.ledger, expectedLedger);

          const bundle = await ref.exportReplay({}, ownerCtx);
          assert.equal(bundle.stateDigest, expectedDigest);
          assert.equal(bundle.commandLog.final_state_digest, expectedDigest);
          assert.deepEqual(bundle.commandLog.final_ledger, expectedLedger);

          const topoPath = join(tempDir, "topology.json");
          const logPath = join(tempDir, "command-log.json");
          await writeFile(topoPath, JSON.stringify(bundle.topology, null, 2));
          await writeFile(logPath, JSON.stringify(bundle.commandLog, null, 2));

          verifyCliReplayParity(
            topoPath,
            logPath,
            expectedDigest,
            expectedLedger,
            replayLog.entries.length,
          );
        },
        ctx,
        { principal: owner },
      );

      server = await server.restart(ctx);
      const restartedOwner = await machineOwner(server, ctx);
      const restartedStore = await thingsStore(server.host, ctx);
      await server.host.root(
        async (ownerCtx) => {
          const ref = withTicks(
            await ownerCtx.get(ArbiterRun.contract, {
              workspace: restartedStore.pi,
              thing: runId,
            }),
            "inspect",
          );
          assert.ok(ref !== undefined, "expected inspect tick after restart");
          assert.equal(ref.stateDigest.value, expectedDigest);
          assert.deepEqual(ref.summary.value.ledger, expectedLedger);
          assert.equal(ref.clock.value, 22);
          const bundle = await ref.exportReplay({}, ownerCtx);
          assert.equal(bundle.stateDigest, expectedDigest);
          assert.equal(bundle.commandLog.entries.length, replayLog.entries.length);
        },
        ctx,
        { principal: restartedOwner },
      );
    } finally {
      await server.close(ctx);
      await staged.cleanup();
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
