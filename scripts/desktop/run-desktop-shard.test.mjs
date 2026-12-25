import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { DESKTOP_SHARDS } from "./run-desktop-shard.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("DESKTOP_SHARDS covers every test:desktop:ui script, deploy/windows test, test:desktop and all reading smokes with no duplicates", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const uiScripts = pkg.scripts["test:desktop:ui"]
    .split("&&")
    .map((part) => part.trim());

  const allCommands = Object.values(DESKTOP_SHARDS).flatMap((shard) =>
    shard.commands.map(([cmd, args]) => `${cmd} ${args.join(" ")}`),
  );
  assert.equal(
    new Set(allCommands).size,
    allCommands.length,
    "shard commands must not contain duplicates",
  );
  for (const ui of uiScripts) {
    assert.ok(allCommands.includes(ui), `missing test:desktop:ui command: ${ui}`);
  }
  assert.ok(allCommands.includes("npm run test:desktop"));
  const deployCmd = allCommands.find((cmd) =>
    cmd.startsWith("node --test deploy/windows/"),
  );
  assert.ok(deployCmd, "missing deploy/windows test runner");
  for (const file of readdirSync(join(root, "deploy/windows")).filter((n) =>
    n.endsWith(".test.mjs"),
  )) {
    assert.ok(
      deployCmd.includes(`deploy/windows/${file}`),
      `missing deploy/windows test: ${file}`,
    );
  }
  for (const expected of [
    "node scripts/desktop/desktop-reading-smoke.mjs",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --docx",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --xlsx",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --pdf",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --pdf-limit --temporary",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --pdf-windows --temporary",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --archive-windows --temporary",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --remaining --pdf-windows --temporary",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --zip --temporary",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --rar --temporary",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --7z --temporary",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --reuse",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --originals",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --temporary",
    "node scripts/desktop/desktop-reading-tasks-smoke.mjs --reader-limit",
    "node scripts/desktop/desktop-account-v4-smoke.mjs",
    "node scripts/desktop/desktop-layout-drag-smoke.mjs",
  ]) {
    assert.ok(allCommands.includes(expected), `missing command: ${expected}`);
  }
});
