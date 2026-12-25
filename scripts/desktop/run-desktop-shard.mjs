import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, resolve } from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
const windowsDeployTests = readdirSync(join(root, "deploy/windows"))
  .filter((name) => name.endsWith(".test.mjs"))
  .sort()
  .map((name) => `deploy/windows/${name}`);

export const DESKTOP_SHARDS = Object.freeze({
  "ui-core": Object.freeze({
    needsReadingBuild: false,
    commands: Object.freeze([
      ["node", ["--test", ...windowsDeployTests]],
      ["node", ["scripts/desktop/desktop-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-management-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-ingest-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-recovery-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-upgrade-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-performance-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-preview-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-chat-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-polish-smoke.mjs"]],
    ]),
  }),
  "ui-visual": Object.freeze({
    needsReadingBuild: false,
    commands: Object.freeze([
      ["node", ["scripts/desktop/desktop-motion-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-spatial-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-skins-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-cloud-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-ddl-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-ddl-time-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-completion-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-sticker-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-board-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-layout-drag-smoke.mjs"]],
    ]),
  }),
  "reading-formats": Object.freeze({
    needsReadingBuild: true,
    commands: Object.freeze([
      ["node", ["scripts/desktop/desktop-reading-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-reading-tasks-smoke.mjs"]],
      ["node", ["scripts/desktop/desktop-reading-tasks-smoke.mjs", "--docx"]],
      ["node", ["scripts/desktop/desktop-reading-tasks-smoke.mjs", "--xlsx"]],
      ["node", ["scripts/desktop/desktop-reading-tasks-smoke.mjs", "--pdf"]],
      [
        "node",
        [
          "scripts/desktop/desktop-reading-tasks-smoke.mjs",
          "--pdf-limit",
          "--temporary",
        ],
      ],
      [
        "node",
        [
          "scripts/desktop/desktop-reading-tasks-smoke.mjs",
          "--pdf-windows",
          "--temporary",
        ],
      ],
      [
        "node",
        [
          "scripts/desktop/desktop-reading-tasks-smoke.mjs",
          "--archive-windows",
          "--temporary",
        ],
      ],
      [
        "node",
        [
          "scripts/desktop/desktop-reading-tasks-smoke.mjs",
          "--remaining",
          "--pdf-windows",
          "--temporary",
        ],
      ],
    ]),
  }),
  "reading-tasks": Object.freeze({
    needsReadingBuild: true,
    commands: Object.freeze([
      ["npm", ["run", "test:desktop"]],
      [
        "node",
        ["scripts/desktop/desktop-reading-tasks-smoke.mjs", "--zip", "--temporary"],
      ],
      [
        "node",
        ["scripts/desktop/desktop-reading-tasks-smoke.mjs", "--rar", "--temporary"],
      ],
      [
        "node",
        ["scripts/desktop/desktop-reading-tasks-smoke.mjs", "--7z", "--temporary"],
      ],
      ["node", ["scripts/desktop/desktop-reading-tasks-smoke.mjs", "--reuse"]],
      ["node", ["scripts/desktop/desktop-reading-tasks-smoke.mjs", "--originals"]],
      ["node", ["scripts/desktop/desktop-reading-tasks-smoke.mjs", "--temporary"]],
      ["node", ["scripts/desktop/desktop-reading-tasks-smoke.mjs", "--reader-limit"]],
      ["node", ["scripts/desktop/desktop-account-v4-smoke.mjs"]],
    ]),
  }),
});

function runStep(cmd, args) {
  const isWinNpm = process.platform === "win32" && cmd === "npm";
  const actual = isWinNpm ? process.env.ComSpec || "cmd.exe" : cmd;
  const actualArgs = isWinNpm ? ["/d", "/s", "/c", npmBin, ...args] : args;
  const label = `${cmd === "npm" ? npmBin : cmd} ${args.join(" ")}`;
  console.log(`\n==> ${label}`);
  const started = performance.now();
  const result = spawnSync(actual, actualArgs, {
    cwd: root,
    stdio: "inherit",
    shell: false,
  });
  const elapsed = ((performance.now() - started) / 1000).toFixed(1);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(`FAILED (${elapsed}s): ${label}`);
    process.exit(result.status || 1);
  }
  console.log(`OK (${elapsed}s): ${label}`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const shardName = process.argv[2];
  const shard = DESKTOP_SHARDS[shardName];
  if (!shard) {
    console.error(
      `Unknown shard "${shardName}". Valid shards: ${Object.keys(DESKTOP_SHARDS).join(", ")}`,
    );
    process.exit(2);
  }
  if (shard.needsReadingBuild) {
    runStep("npm", ["run", "reading:archive:build"]);
    runStep("npm", ["run", "reading:webp:build"]);
    runStep("npm", ["run", "reading:pdf:visual:build"]);
  }
  runStep("npm", ["run", "desktop:build"]);
  for (const [cmd, args] of shard.commands) runStep(cmd, args);
}
