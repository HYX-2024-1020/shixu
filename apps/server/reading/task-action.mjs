import {
  TASK_ACTIVE_STATES as active,
  validTaskId as validId,
  taskError as error,
} from "./task-validation.mjs";

export function applyTaskAction(
  engine,
  id,
  {
    operationId,
    expectedGeneration,
    expectedRevision,
    expectedMaintenanceOperation = null,
  },
  action,
  deviceId,
  hostAuthorized = false,
) {
  if (engine.finalSnapshots) throw error("SERVICE_CLOSING");
  const target = engine.get(id);
  if (!target) throw error("TASK_NOT_FOUND");
  if (!hostAuthorized) engine.authorize(deviceId || target.device);
  if (
    !validId(operationId) ||
    !["stop", "pause", "continue", "purge", "accept-partial"].includes(
      action,
    ) ||
    (expectedMaintenanceOperation !== null &&
      (typeof expectedMaintenanceOperation !== "string" ||
        !/^[\w:-]{1,160}$/.test(expectedMaintenanceOperation)))
  )
    throw error("INVALID_ACTION");
  const value = engine.transaction(() => {
    const previous = engine.db
      .prepare("SELECT * FROM reading_actions WHERE operation=?")
      .get(operationId);
    if (previous) {
      if (
        previous.task !== id ||
        previous.action !== action ||
        previous.generation !== expectedGeneration ||
        JSON.parse(previous.response).input_revision !== expectedRevision ||
        (engine.db
          .prepare(
            "SELECT maintenance_operation FROM reading_action_audits WHERE operation=?",
          )
          .get(operationId)?.maintenance_operation || null) !==
          expectedMaintenanceOperation
      )
        throw error("IDEMPOTENCY_CONFLICT");
      return target.state === "purged" ? target : JSON.parse(previous.response);
    }
    const task = engine.get(id);
    if (!task) throw error("TASK_NOT_FOUND");
    if (
      ["continue", "accept-partial"].includes(action) &&
      engine.store.record(task.packet)?.data?.defaultCardDisposition
    )
      throw error("MATERIAL_DECIDED");
    if (task.state === "purged") throw error("INVALID_TASK_TRANSITION");
    if (
      task.generation !== expectedGeneration ||
      task.input_revision !== expectedRevision
    )
      throw error("STALE_TASK");
    if (action === "continue" && task.reason === "ASSOCIATION_INPUT_CHANGED")
      throw error("ASSOCIATION_INPUT_CHANGED");
    if (action === "accept-partial") {
      if (engine.roots.stats(id).reason === "WINDOW_STATE_RECONCILIATION")
        throw error("WINDOW_STATE_RECONCILIATION");
      if (engine.chat.isChat(id)) throw error("INVALID_TASK_TRANSITION");
      if (
        !["paused", "interrupted", "error", "conflict"].includes(task.state)
      )
        throw error("INVALID_TASK_TRANSITION");
      if (engine.controllers.has(id)) throw error("TASK_STILL_DRAINING");
      if (engine.revision(task) !== task.input_revision)
        throw error("INPUT_CHANGED");
      if (
        !engine.db.prepare("SELECT 1 FROM reading_blocks WHERE task=?").get(id)
      )
        throw error("NO_COMPLETED_BLOCKS");
      // Publication must share the store transaction; defer it until below.
      return {
        ...task,
        acceptPartial: true,
        actingDevice: deviceId || task.device,
      };
    } else if (action === "purge") {
      engine.reuse.purge(id);
      engine.windows.purge(id);
      engine.chat.purge(id);
      engine.merge.purge(id);
      engine.association.purge(id);
      engine.visual.purge(id);
      engine.db.prepare("DELETE FROM reading_blocks WHERE task=?").run(id);
      engine.db
        .prepare("DELETE FROM reading_block_ranges WHERE task=?")
        .run(id);
      engine.ledger.db
        .prepare(
          "DELETE FROM reading_envelopes WHERE call IN (SELECT id FROM reading_calls WHERE account=? AND task=?)",
        )
        .run(engine.account, id);
      engine.db
        .prepare(
          "UPDATE reading_tasks SET generation=generation+1,state='purged',reason='',coverage='[]' WHERE id=?",
        )
        .run(id);
    } else if (action === "pause") {
      if (!active.includes(task.state))
        throw error("INVALID_TASK_TRANSITION");
      engine.db
        .prepare(
          "UPDATE reading_tasks SET generation=generation+1,state='paused',reason='ADMIN_PAUSED' WHERE id=?",
        )
        .run(id);
    } else if (action === "stop") {
      if (!["done", "partial", "cancelled"].includes(task.state))
        engine.db
          .prepare(
            "UPDATE reading_tasks SET generation=generation+1,state='cancelled',reason=CASE WHEN reason='SHUTDOWN_TIME_UNCERTAIN' THEN reason ELSE '' END WHERE id=?",
          )
          .run(id);
    } else {
      const root = engine.roots.stats(id);
      if (
        ["CHECKPOINT_NO_PROGRESS", "CHECKPOINT_RECONCILIATION"].includes(
          root.reason,
        )
      )
        throw error(root.reason);
      if (root.reason === "ACTIVE_TIME_RECONCILIATION")
        throw error("ACTIVE_TIME_RECONCILIATION");
      if (root.reason === "WINDOW_STATE_RECONCILIATION")
        throw error(root.reason);
      if (root.reason === "SAFETY_RECONCILIATION")
        throw error("SAFETY_RECONCILIATION");
      if (
        root.activeMs >= engine.executionLimit(id) ||
        task.reason === "EXECUTION_LIMIT"
      )
        throw error("EXECUTION_LIMIT");
      if (
        !["cancelled", "paused", "interrupted", "error"].includes(task.state)
      )
        throw error("INVALID_TASK_TRANSITION");
      if (engine.controllers.has(id)) throw error("TASK_STILL_DRAINING");
      if (engine.slotOccupied(id)) throw error("TASK_SLOT_FULL");
      if (engine.revision(task) !== task.input_revision)
        throw error("INPUT_CHANGED");
      engine.ledger.audit(engine.account);
      const wallet = engine.ledger.wallet(engine.account);
      if (wallet.pausedReason) throw error(wallet.pausedReason);
      engine.db
        .prepare(
          "UPDATE reading_tasks SET generation=generation+1,state='queued',reason='',base_version=?,device=? WHERE id=?",
        )
        .run(
          engine.store.record(task.packet).version,
          deviceId || task.device,
          id,
        );
    }
    const response = engine.get(id);
    engine.db
      .prepare("INSERT INTO reading_actions VALUES(?,?,?,?,?)")
      .run(
        operationId,
        id,
        action,
        expectedGeneration,
        JSON.stringify(response),
      );
    engine.db
      .prepare("INSERT INTO reading_action_audits VALUES(?,?)")
      .run(operationId, expectedMaintenanceOperation);
    return response;
  });
  if (value.acceptPartial) {
    const task = { ...value, device: value.actingDevice };
    const response = engine.publish(
      task,
      JSON.parse(task.coverage),
      true,
      () => {
        const current = engine.get(id);
        engine.db
          .prepare("INSERT INTO reading_actions VALUES(?,?,?,?,?)")
          .run(
            operationId,
            id,
            action,
            expectedGeneration,
            JSON.stringify(current),
          );
        engine.db
          .prepare("INSERT INTO reading_action_audits VALUES(?,?)")
          .run(operationId, expectedMaintenanceOperation);
      },
    );
    engine.clearMaterial(id);
    return response;
  }
  if (action === "stop" || action === "pause" || action === "purge") {
    engine.controllers.get(id)?.abort();
    engine.clearMaterial(id);
  }
  return value;
}
