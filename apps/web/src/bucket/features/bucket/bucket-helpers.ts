import { DEFAULT_MODEL } from "../../../../../../packages/shared/bucket-engine.mjs";
import { errorMessage } from "../../error-message";
import { localDate } from "../../local-date";
import type { Attachment, Packet } from "../../types";

export const DEMO = new URLSearchParams(location.search).has("preview");
export const CONFIG_KEY = DEMO
  ? "shixu-bucket-connection-demo"
  : "shixu-bucket-connection";

export function initialConfig() {
  if (window.desktop)
    return { key: "", model: DEFAULT_MODEL, rememberKey: false };
  try {
    const value = JSON.parse(localStorage.getItem(CONFIG_KEY) || "{}");
    return {
      key: value.rememberKey && typeof value.key === "string" ? value.key : "",
      model: typeof value.model === "string" ? value.model : DEFAULT_MODEL,
      rememberKey: value.rememberKey === true,
    };
  } catch {
    return { key: "", model: DEFAULT_MODEL, rememberKey: false };
  }
}

export function formatBucketError(error: unknown) {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError")
      return "整理超时，原文和附件已经保留，可以重试";
    if (error instanceof TypeError)
      return "暂时连不上服务，内容已经保留，请检查网络后重试";
    return errorMessage(error);
  }
  return "暂时没整理好，内容已经保留";
}

export function createPendingPacket(
  text: string,
  attachments: Attachment[],
): Packet {
  const at = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    text: text.trim(),
    attachments: [...attachments],
    sources: [],
    capturedAt: at,
    captureDate: localDate(),
    captureTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    status: "pending",
    result: null,
    error: "",
    doneIds: [],
    updatedAt: at,
  };
}
