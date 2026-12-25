import test from "node:test";
import assert from "node:assert/strict";
import {
  DesktopCommandRegistry,
  DesktopCommands,
  ErrorCodes,
  OPERATION_TYPES,
  READING_STAGES,
  READING_STATES,
  RunnerErrors,
  SYNC_PROTOCOLS,
  createAttachmentReaderRegistry,
  createDesktopCommandRegistry,
  createWorkspaceViewRegistry,
  errorMessage,
} from "./index.mjs";

test("contracts expose frozen protocol constants and registries", () => {
  assert.deepEqual(OPERATION_TYPES, ["put", "delete", "restore", "purge"]);
  assert.deepEqual(SYNC_PROTOCOLS, [2, 3]);
  assert.ok(READING_STAGES.includes("block"));
  assert.ok(READING_STATES.includes("queued"));
  assert.equal(ErrorCodes.AI_CALL_LIMIT, RunnerErrors.AI_CALL_LIMIT);
  assert.equal(
    errorMessage(
      new Error(
        "Error invoking remote method 'store': Error: ACCOUNT_CHANGED",
      ),
    ),
    "账号已切换，请在当前账号重新打开此页面。",
  );
  assert.ok(DesktopCommands.store.includes("readAttachment"));
  assert.equal(DesktopCommandRegistry.get("store.readAttachment").lease, "workspace");
  assert.equal(DesktopCommandRegistry.get("board.load").lease, "boardLease");
});

test("extensible registries reject duplicate IDs and register plugins cleanly", () => {
  const commands = createDesktopCommandRegistry();
  commands.register({ channel: "custom", action: "ping", lease: "workspace" });
  assert.equal(commands.get("custom.ping").lease, "workspace");
  assert.throws(() =>
    commands.register({ channel: "custom", action: "ping" }),
  );

  const readers = createAttachmentReaderRegistry();
  readers.register({ id: "markdown", extensions: [".md"], read: async () => ({}) });
  assert.equal(readers.get("markdown").id, "markdown");

  const views = createWorkspaceViewRegistry();
  views.register({ id: "calendar", title: "日历", load: async () => ({}) });
  assert.equal(views.list().length, 1);
});
