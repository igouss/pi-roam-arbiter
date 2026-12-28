import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXCLUDED = new Set(["node_modules", ".git"]);

async function main(): Promise<void> {
  const stagedDir = await mkdtemp(join(tmpdir(), "pi-roam-arbiter-page-"));
  try {
    const entries = await readdir(REPO_ROOT);
    for (const name of entries) {
      if (EXCLUDED.has(name)) {
        continue;
      }
      await cp(join(REPO_ROOT, name), join(stagedDir, name), { recursive: true });
    }

    const testFiles = (await readdir(join(stagedDir, "test")))
      .filter((name) => name.endsWith(".test.tsx"))
      .sort()
      .map((name) => join(stagedDir, "test", name));

    if (testFiles.length === 0) {
      return;
    }

    const registerUrl = pathToFileURL(
      join(
        REPO_ROOT,
        "node_modules",
        "@earendil-works",
        "pi-roam",
        "dist",
        "src",
        "api",
        "v1",
        "testing-register.js",
      ),
    ).href;

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_PATH: join(REPO_ROOT, "node_modules"),
    };
    if (!(env.ARBITER_WASM_DIR || env.ARBITER_WASM_PATH)) {
      env.ARBITER_WASM_DIR = join(REPO_ROOT, "wasm");
    }

    const result = spawnSync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        "--import",
        registerUrl,
        "--test",
        "--test-timeout=120000",
        "--test-force-exit",
        ...testFiles,
      ],
      {
        cwd: REPO_ROOT,
        stdio: "inherit",
        env,
      },
    );

    process.exitCode = result.status ?? 1;
  } finally {
    await rm(stagedDir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
