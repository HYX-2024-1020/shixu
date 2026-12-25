import { createHash } from "node:crypto";

export const READER_VERSION =
  "text-csv/2;docx/1;xlsx/1;pdf-text/5;pdf-visual/3;pdf-resources/1;pdf-annotations/1;archive/13;visual-review/1;office-assets/1;window-state/1;apng/1";
export const NORMALIZATION_VERSION = "unicode-lf/1";
export const WINDOW_CODEPOINTS = 120000;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const sha256 = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
