import type { Packet } from "./types";
import type { UsageRecord } from "../../../../packages/shared/usage.mjs";
export async function exportPackets(
  packets: Packet[],
  usage: UsageRecord[] = [],
) {
  const { zipSync, strToU8 } = await import("fflate");
  const files: Record<string, Uint8Array> = {};
  let total = 0;
  for (const packet of packets.filter((p) => !p.deletedAt))
    for (const a of packet.attachments) {
      const blob = a.blob;
      if (!blob) throw new Error(`原文件缺失：${a.name}`);
      total += blob.size;
      if (total > 100 * 1024 * 1024)
        throw new Error("备份附件超过100MB，请减少附件后重试");
      files[`files/${a.id}`] = new Uint8Array(await blob.arrayBuffer());
    }
  files["manifest.json"] = strToU8(
    JSON.stringify(
      {
        format: "shixu-bucket-v1",
        exportedAt: new Date().toISOString(),
        usage,
        packets: packets
          .filter((p) => !p.deletedAt)
          .map((p) => ({
            ...p,
            attachments: p.attachments.map(({ blob, ...a }) => a),
          })),
      },
      null,
      2,
    ),
  );
  const zipped = zipSync(files, { level: 1 }),
    blob = new Blob([zipped as Uint8Array<ArrayBuffer>], {
      type: "application/zip",
    }),
    url = URL.createObjectURL(blob),
    anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `shixu-bucket-${new Date().toISOString().slice(0, 10)}.zip`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
