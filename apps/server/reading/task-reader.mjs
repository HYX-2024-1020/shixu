import { setTimeout as delay } from "node:timers/promises";
import { READER_VERSION } from "./material.mjs";
import { isImageName } from "./image.mjs";

export function windowCapabilities(reader, provider) {
  return {
    archiveWindows: reader.archiveWindows === true,
    imageWindows: reader.imageWindows === true,
    pdfVisualWindows:
      reader.pdfVisualWindows === true && provider.imageInput === true,
    officeWindows:
      reader.officeWindows === true && provider.imageInput === true,
  };
}

export function createStepReader({
  engine,
  task,
  root,
  activeLimitMs,
  started,
  controller,
  execution,
}) {
  const id = task.id;
  let excludedMs = 0;
  const remainingMs = () =>
    activeLimitMs - root.activeMs - (performance.now() - started - excludedMs);
  const read = async (
    file,
    pdfWindow,
    archiveWindow,
    imageWindow,
    pdfVisualWindow,
    officeWindow,
  ) => {
    const readAt = performance.now(),
      before = excludedMs;
    const deadline = new AbortController();
    const signal = AbortSignal.any([controller.signal, deadline.signal]);
    let queuedAt,
      timer,
      drainTimer,
      finished = false,
      reportedWait = 0;
    const waiting = (timing) => {
      const ms = timing?.waitingMs;
      if (
        !Number.isFinite(ms) ||
        ms < 0 ||
        ms > performance.now() - readAt + 5
      ) {
        if (!engine.finalSnapshots)
          engine.roots.block(id, "ACTIVE_TIME_RECONCILIATION");
        throw Object.assign(Error("ACTIVE_TIME_RECONCILIATION"), {
          timingUncertain: true,
        });
      }
      reportedWait = ms;
      excludedMs = before + ms;
      execution.excludedMs = excludedMs;
    };
    const arm = () => {
      clearTimeout(timer);
      if (queuedAt !== undefined) return;
      const remaining = remainingMs();
      const perRead =
        (engine.readerLimitMs || 30000) -
        (performance.now() - readAt - reportedWait);
      timer = setTimeout(
        () =>
          deadline.abort(
            Error(remaining <= perRead ? "EXECUTION_LIMIT" : "READING_TIMEOUT"),
          ),
        Math.max(1, Math.min(remaining, perRead)),
      );
    };
    const activeBudgetMs = Math.max(
      1,
      Math.min(1800000, Math.floor(remainingMs())),
    );
    arm();
    try {
      const value = await new Promise((resolve, reject) => {
        const aborted = () => {
          drainTimer = setTimeout(
            () =>
              reject(
                Object.assign(signal.reason || Error("READING_ABORTED"), {
                  timingUncertain: queuedAt !== undefined,
                }),
              ),
            engine.readerDrainMs ?? 2100,
          );
        };
        signal.addEventListener("abort", aborted, { once: true });
        Promise.resolve()
          .then(() =>
            engine.reader(file, {
              signal,
              pdfWindow,
              archiveWindow,
              imageWindow,
              pdfVisualWindow,
              officeWindow,
              activeBudgetMs,
              onPhase: (phase) => {
                if (signal.aborted || finished || engine.finalSnapshots) return;
                if (phase.phase === "queued" && queuedAt === undefined) {
                  queuedAt = performance.now();
                  clearTimeout(timer);
                } else if (phase.phase === "active") {
                  waiting(phase);
                  queuedAt = undefined;
                  arm();
                } else
                  throw Object.assign(Error("ACTIVE_TIME_RECONCILIATION"), {
                    timingUncertain: true,
                  });
              },
            }),
          )
          .then(resolve, reject)
          .finally(() => signal.removeEventListener("abort", aborted));
      });
      if (value.timing) waiting(value.timing);
      if (signal.aborted) throw signal.reason || Error("READING_ABORTED");
      const { timing, ...material } = value;
      return material;
    } catch (e) {
      if (engine.finalSnapshots) throw Error("READING_ABORTED");
      if (e.timing) waiting(e.timing);
      if (e.timingUncertain) {
        engine.roots.block(id, "ACTIVE_TIME_RECONCILIATION");
        throw Error("ACTIVE_TIME_RECONCILIATION");
      }
      if (deadline.signal.aborted) throw deadline.signal.reason;
      if (e.message === "READING_ACTIVE_LIMIT") throw Error("EXECUTION_LIMIT");
      throw e;
    } finally {
      finished = true;
      clearTimeout(timer);
      clearTimeout(drainTimer);
    }
  };
  const readSafe = async (
    file,
    pdfWindow,
    archiveWindow,
    imageWindow,
    pdfVisualWindow,
    officeWindow,
  ) => {
    for (let retries = 0; ; retries++) {
      if (!engine.current(task)) throw Error("READING_ABORTED");
      if (remainingMs() <= 0) throw Error("EXECUTION_LIMIT");
      try {
        return {
          ...(await read(
            file,
            pdfWindow,
            archiveWindow,
            imageWindow,
            pdfVisualWindow,
            officeWindow,
          )),
          readRetries: retries,
        };
      } catch (e) {
        e.readRetries = retries;
        // Only a fixed broker admission rejection proves no worker started.
        // Transport loss, unknown timing, parser errors and timeouts are not
        // evidence of non-execution and never enter this retry path.
        if (
          retries >= 2 ||
          e.message !== "READING_QUEUE_FULL" ||
          e.notExecuted !== true ||
          e.timing?.waitingMs !== 0 ||
          e.timingUncertain ||
          !engine.current(task)
        )
          throw e;
        const remaining = remainingMs();
        const backoff = retries ? 300 : 100;
        await delay(Math.max(1, Math.min(backoff, remaining)), undefined, {
          signal: controller.signal,
        });
        // Node rounds timer delays down. A sub-millisecond early wake must
        // not admit another read when the budget cannot cover the backoff.
        if (remaining <= backoff) throw Error("EXECUTION_LIMIT");
      }
    }
  };
  const readInput = async (file, paged, materials) => {
    if (
      isImageName(file.name) &&
      (engine.reader.imageWindows !== true || engine.provider.imageInput !== true)
    ) {
      materials.push({
        attachmentId: file.id,
        name: file.name,
        contentHash: file.hash,
        readerVersion: READER_VERSION,
        state: "unsupported",
        covered: [],
        uncovered: [{ kind: "image", code: "IMAGE_PROVIDER_UNSUPPORTED" }],
        reasons: ["IMAGE_PROVIDER_UNSUPPORTED"],
        segments: [],
      });
      return;
    }
    const selection = paged
      ? engine.windows.select(id, file, windowCapabilities(engine.reader, engine.provider))
      : {};
    if (selection.skip) return;
    const material = await readSafe(
      file,
      selection.pdfWindow,
      selection.archiveWindow,
      selection.imageWindow,
      selection.pdfVisualWindow,
      selection.officeWindow,
    );
    if (paged)
      engine.windows.verify(
        material,
        selection.pdfWindow,
        selection.archiveWindow,
        selection.imageWindow,
        selection.pdfVisualWindow,
        selection.officeWindow,
      );
    // Archive members require the same image capability gate as top-level
    // images. Never substitute their descriptive placeholder for pixels.
    if (
      material.segments.some((s) => s.image) &&
      (engine.reader.imageWindows !== true || engine.provider.imageInput !== true)
    ) {
      for (const segment of material.segments.filter((s) => s.image))
        material.uncovered.push({
          ...segment.range,
          code: "IMAGE_PROVIDER_UNSUPPORTED",
        });
      material.segments = material.segments.filter((s) => !s.image);
      material.covered = material.covered.filter((r) => r.kind !== "image");
      material.state = material.segments.length ? "partial" : "unsupported";
      material.reasons.push("IMAGE_PROVIDER_UNSUPPORTED");
    }
    materials.push(material);
  };
  return {
    readSafe,
    readInput,
    remainingMs,
    excludedMs: () => excludedMs,
    capabilities: () => windowCapabilities(engine.reader, engine.provider),
  };
}
