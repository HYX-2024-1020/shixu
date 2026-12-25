const { existsSync } = require("node:fs");
const fs = require("node:fs/promises");
const { boardSourceIds } = require("./board-links.cjs");
const path = require("node:path");
const crypto = require("node:crypto");
const empty = () => ({
  version: 1,
  tombstones: [],
  attachmentTombstones: [],
  packets: [],
  usage: [],
  draft: { text: "", attachments: [] },
});
const retention = 30 * 86400000;
function validate(state) {
  if (
    !state ||
    state.version !== 1 ||
    !Array.isArray(state.packets) ||
    !Array.isArray(state.usage) ||
    !state.draft ||
    typeof state.draft.text !== "string" ||
    !Array.isArray(state.draft.attachments)
  )
    throw new Error("备份版本或结构无效");
  if (
    state.tombstones &&
    (!Array.isArray(state.tombstones) ||
      !state.tombstones.every((id) => typeof id === "string"))
  )
    throw new Error("永久删除记录无效");
  const ids = new Set();
  if (
    state.attachmentTombstones &&
    (!Array.isArray(state.attachmentTombstones) ||
      !state.attachmentTombstones.every((id) => typeof id === "string"))
  )
    throw new Error("附件清理记录无效");
  for (const p of state.packets) {
    if (
      !p ||
      typeof p.id !== "string" ||
      ids.has(p.id) ||
      !Array.isArray(p.attachments) ||
      typeof p.text !== "string" ||
      !Array.isArray(p.sources) ||
      !Array.isArray(p.doneIds) ||
      !["pending", "processing", "ready", "error"].includes(p.status)
    )
      throw new Error("投递记录结构无效");
    ids.add(p.id);
    if (
      !p.sources.every(
        (s) =>
          s && ["id", "name", "text"].every((k) => typeof s[k] === "string"),
      )
    )
      throw new Error("来源记录无效");
    if (
      p.coverage &&
      (!Array.isArray(p.coverage) ||
        !p.coverage.every(
          (c) =>
            c &&
            ["attachmentId", "name", "detail"].every(
              (k) => typeof c[k] === "string",
            ) &&
            ["read", "failed"].includes(c.state) &&
            Array.isArray(c.sourceIds),
        ))
    )
      throw new Error("读取覆盖清单无效");
    if (
      p.receipt &&
      !["created", "updated", "merged"].every(
        (k) => Number.isFinite(p.receipt[k]) && p.receipt[k] >= 0,
      )
    )
      throw new Error("整理回执无效");
    if (p.deletedAt && !Number.isFinite(Date.parse(p.deletedAt)))
      throw new Error("删除时间无效");
    if (p.result) {
      if (
        typeof p.result.summary !== "string" ||
        !Array.isArray(p.result.items) ||
        !Array.isArray(p.result.warnings)
      )
        throw new Error("整理结果结构无效");
      if (p.proposedItems && !Array.isArray(p.proposedItems))
        throw new Error("补充候选结构无效");
      for (const item of [...p.result.items, ...(p.proposedItems || [])]) {
        if (
          !item ||
          ![
            "task",
            "idea",
            "habit",
            "note",
            "event",
            "notice",
            "other",
          ].includes(item.kind) ||
          typeof item.title !== "string" ||
          typeof item.summary !== "string" ||
          !["facts", "nextSteps", "uncertainties", "sourceIds"].every(
            (k) =>
              Array.isArray(item[k]) &&
              item[k].every((v) => typeof v === "string"),
          ) ||
          !Array.isArray(item.evidence)
        )
          throw new Error("事项结构无效");
        if (
          !item.evidence.every(
            (e) =>
              e &&
              typeof e.sourceId === "string" &&
              typeof e.quote === "string",
          )
        )
          throw new Error("事项来源依据无效");
        if (
          item.due &&
          (!/^\d{4}-\d{2}-\d{2}$/.test(item.due.date) ||
            typeof item.due.time !== "string" ||
            typeof item.due.anchor !== "string")
        )
          throw new Error("事项日期无效");
      }
      if (
        p.itemIds &&
        (!Array.isArray(p.itemIds) ||
          p.itemIds.length !== p.result.items.length ||
          new Set(p.itemIds).size !== p.itemIds.length)
      )
        throw new Error("事项身份无效");
    }
    for (const meta of Object.values(p.itemState || {})) {
      if (
        !meta ||
        typeof meta !== "object" ||
        (meta.deletedAt && !Number.isFinite(Date.parse(meta.deletedAt))) ||
        (meta.checkins &&
          (!Array.isArray(meta.checkins) ||
            !meta.checkins.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))))
      )
        throw new Error("事项状态或打卡记录无效");
      if (
        meta.history &&
        (!Array.isArray(meta.history) ||
          !meta.history.every(
            (h) =>
              h &&
              ["at", "field", "before", "after", "source"].every(
                (k) => typeof h[k] === "string",
              ),
          ))
      )
        throw new Error("修改记录无效");
    }
  }
  for (const a of [
    ...state.draft.attachments,
    ...state.packets.flatMap((p) => p.attachments),
  ]) {
    if (
      !a ||
      typeof a.id !== "string" ||
      typeof a.name !== "string" ||
      !/^[a-f0-9]{64}$/.test(a.hash)
    )
      throw new Error("附件引用无效");
    if (a.deletedAt && !Number.isFinite(Date.parse(a.deletedAt)))
      throw new Error("附件删除时间无效");
  }
  return state;
}
class DesktopStore {
  constructor(root, { allowVolatileOriginals = false } = {}) {
    this.root = root;
    this.allowVolatileOriginals = allowVolatileOriginals;
    this.volatileOriginals = new Map();
    this.localSaveError = "";
    this.tail = Promise.resolve();
  }
  file(name) {
    return path.join(this.root, name);
  }
  serial(action) {
    const operation = this.tail.then(action);
    this.tail = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }
  async load() {
    await fs.mkdir(this.file("files"), { recursive: true });
    try {
      return validate(
        JSON.parse(await fs.readFile(this.file("state.json"), "utf8")),
      );
    } catch (e) {
      if (e.code === "ENOENT") return empty();
      throw new Error("资料读取失败，已保留原文件：" + e.message);
    }
  }
  async commit(state) {
    validate(state);
    const target = this.file("state.json"),
      temporary = this.file("state.next.json");
    const handle = await fs.open(temporary, "w");
    try {
      await handle.writeFile(JSON.stringify(state));
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.copyFile(target, this.file("state.previous.json"));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    await fs.rename(temporary, target);
  }
  descriptors(attachments) {
    return attachments.map(({ bytes, blob, ...a }) => {
      const volatile = this.volatileOriginals.has(a.hash);
      return {
        ...a,
        hasLocalOriginal:
          volatile ||
          (/^[a-f0-9]{64}$/.test(a.hash) &&
            existsSync(this.file("files/" + a.hash))),
        ...(volatile ? { localSaved: false } : {}),
      };
    });
  }
  async readAttachment(hash) {
    if (typeof hash !== "string" || !/^[a-f0-9]{64}$/i.test(hash))
      throw Error("原件哈希无效");
    hash = hash.toLowerCase();
    const volatile = this.volatileOriginals.get(hash);
    let bytes = volatile;
    if (!bytes) {
      const file = this.file("files/" + hash);
      try {
        if (
          !(await fs.lstat(path.dirname(file))).isDirectory() ||
          !(await fs.lstat(file)).isFile()
        )
          throw Error("原件路径无效");
        bytes = await fs.readFile(file);
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    }
    if (crypto.createHash("sha256").update(bytes).digest("hex") !== hash)
      throw Error("原件校验失败，请从备份恢复");
    return volatile ? Buffer.from(bytes) : bytes;
  }
  async encode(attachments, previous = []) {
    return Promise.all(
      attachments.map(async ({ bytes, blob, hasLocalOriginal, ...a }) => {
        if (bytes) {
          const data = Buffer.from(bytes),
            hash = crypto.createHash("sha256").update(data).digest("hex");
          if (data.length > 32 * 1024 * 1024)
            throw new Error("单文件超过 32MB");
          await this.persistOriginal(hash, data).catch((e) => {
            if (!this.allowVolatileOriginals) throw e;
            this.keepVolatile(hash, data);
          });
          return {
            ...a,
            size: data.length,
            hash,
            ...(this.volatileOriginals.has(hash) ? { localSaved: false } : {}),
          };
        }
        if (!/^[a-f0-9]{64}$/.test(a.hash))
          throw new Error("附件原件缺失：" + a.name);
        // An edit to an existing reference never consumes the original.
        if (
          !previous.some(
            (old) =>
              old.id === a.id && old.hash === a.hash && old.size === a.size,
          )
        ) {
          const data = await this.readAttachment(a.hash);
          if (!data) throw Error("原件已清理或缺失，无法恢复：" + a.name);
          if (data.length !== a.size) throw Error("原件校验失败：" + a.name);
        }
        return a;
      }),
    );
  }
  async persistOriginal(hash, bytes) {
    const target = this.file("files/" + hash);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      const existing = await fs.readFile(target);
      if (
        existing.length === bytes.length &&
        crypto.createHash("sha256").update(existing).digest("hex") === hash
      ) {
        this.volatileOriginals.delete(hash);
        return;
      }
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    const temporary = target + "." + crypto.randomUUID() + ".tmp";
    try {
      const handle = await fs.open(temporary, "wx");
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const saved = await fs.readFile(temporary);
      if (
        saved.length !== bytes.length ||
        crypto.createHash("sha256").update(saved).digest("hex") !== hash
      )
        throw Error("原件写入校验失败，未提交引用");
      await fs.rename(temporary, target);
      this.volatileOriginals.delete(hash);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }
  async decode(attachments) {
    return Promise.all(
      attachments.map(async (a) => {
        const bytes = await this.readAttachment(a.hash);
        if (!bytes && this.allowVolatileOriginals && a.localSaved === false)
          return { ...a, error: "本机原件未保存；请从云端下载或重新选择" };
        if (!bytes) throw Error("原件缺失：" + a.name);
        if (bytes.length !== a.size) throw Error("原件校验失败：" + a.name);
        return { ...a, bytes: Uint8Array.from(bytes).buffer };
      }),
    );
  }
  keepVolatile(hash, bytes) {
    if (
      !this.volatileOriginals.has(hash) &&
      [...this.volatileOriginals.values()].reduce((n, b) => n + b.length, 0) +
        bytes.length >
        40 * 1024 * 1024
    )
      throw Error("本机临时原件超过40MiB，请先完成上传");
    this.volatileOriginals.set(hash, Buffer.from(bytes));
    this.localSaveError =
      "本机原件保存失败，仅本次会话可用；请检查云端保存结果，关闭前另存副本";
  }
  packets(options) {
    return this.call("packets", options);
  }
  call(method, value) {
    return this.serial(async () => {
      if (method === "readAttachment") return this.readAttachment(value?.hash);
      if (method === "readAttachments") {
        if (!Array.isArray(value)) throw Error("原件列表无效");
        const results = new Map();
        for (const hash of new Set(value))
          results.set(hash, await this.readAttachment(hash));
        return value.map((hash) => results.get(hash));
      }
      const state = await this.load();
      const boardSources = boardSourceIds(state.packets);
      switch (method) {
        case "packets":
          return Promise.all(
            state.packets.map(async (p) => ({
              ...p,
              ...(boardSources.has(p.id)
                ? { localVersion: p.localVersion || 0 }
                : {}),
              attachments:
                value?.includeBytes === true
                  ? await this.decode(p.attachments)
                  : this.descriptors(p.attachments),
            })),
          );
        case "usage":
          return state.usage;
        case "draft":
          return {
            ...state.draft,
            attachments: await this.decode(state.draft.attachments),
          };
        case "savePackets":
          for (const p of value)
            if (
              p.deletedAt &&
              state.packets.some((row) =>
                Object.values(row.itemState || {}).some(
                  (meta) =>
                    !meta.purgedAt &&
                    meta.mergedCard?.sources?.some(
                      (source) => source.packetId === p.id,
                    ),
                ),
              )
            )
              throw Error(
                "此投递仍被合并主卡引用，请先撤销合并；卡片与原件尚未删除",
              );
          for (const p of value) {
            if (state.tombstones?.includes(p.id))
              throw new Error(
                "这次投递已超过保留期或已永久删除，请重新投递原件",
              );
            const index = state.packets.findIndex((x) => x.id === p.id);
            const previous = state.packets[index];
            if (
              previous &&
              p.localVersion !== undefined &&
              p.localVersion !== (previous.localVersion || 0) &&
              boardSources.has(p.id)
            )
              throw Error("来源已有新修改，请刷新后重试；本次输入尚未保存");
            state.attachmentTombstones = [
              ...new Set([
                ...(state.attachmentTombstones || []),
                ...(previous?.attachments || [])
                  .filter((old) => !p.attachments.some((a) => a.id === old.id))
                  .map((a) => p.id + "/" + a.id),
              ]),
            ];
            const attachments = p.attachments
              .filter((a) => {
                if (!state.attachmentTombstones.includes(p.id + "/" + a.id))
                  return true;
                if (!a.deletedAt)
                  throw new Error(
                    "此附件已永久删除或超过30天，无法恢复：" + a.name,
                  );
                return false;
              })
              .map((a) => {
                const old = previous?.attachments.find((b) => b.id === a.id);
                return old?.deletedAt &&
                  !a.deletedAt &&
                  !(
                    a.restoredAt &&
                    Date.parse(a.restoredAt) >= Date.parse(old.deletedAt)
                  )
                  ? { ...a, deletedAt: old.deletedAt }
                  : a;
              });
            const encoded = {
              ...p,
              ...(p.localVersion !== undefined
                ? { localVersion: (previous?.localVersion || 0) + 1 }
                : {}),
              attachments: await this.encode(
                attachments,
                previous?.attachments,
              ),
            };
            if (previous?.itemState)
              for (const [id, meta] of Object.entries(previous.itemState))
                if (meta.purgedAt) {
                  const position = previous.itemIds?.indexOf(id) ?? -1;
                  if (position >= 0 && encoded.result?.items[position])
                    encoded.result.items[position] =
                      previous.result.items[position];
                  encoded.itemState = { ...encoded.itemState, [id]: meta };
                }
            if (index < 0) state.packets.push(encoded);
            else state.packets[index] = encoded;
          }
          break;
        case "saveDraft":
          state.draft = {
            ...value,
            attachments: await this.encode(value.attachments),
          };
          break;
        case "saveUsage":
          state.usage = [
            ...state.usage.filter((x) => x.id !== value.id),
            value,
          ];
          break;
        case "removePacket":
          if (
            state.packets.some((row) =>
              Object.values(row.itemState || {}).some(
                (meta) =>
                  !meta.purgedAt &&
                  meta.mergedCard?.sources?.some(
                    (source) => source.packetId === value,
                  ),
              ),
            )
          )
            throw Error(
              "此投递仍被合并主卡引用，请先撤销合并；卡片与原件尚未删除",
            );
          state.tombstones = [...new Set([...(state.tombstones || []), value])];
          state.packets = state.packets.filter((p) => p.id !== value);
          break;
        default:
          throw new Error("不支持的数据操作");
      }
      await this.commit(state);
      if (
        method === "removePacket" ||
        state.packets.some((p) =>
          Object.values(p.itemState || {}).some((m) => m.purgedAt),
        )
      ) {
        await fs.copyFile(
          this.file("state.json"),
          this.file("state.previous.json"),
        );
      }
      if (method === "savePackets")
        return value.map((p) => {
          const saved = state.packets.find((row) => row.id === p.id);
          return { ...saved, attachments: this.descriptors(saved.attachments) };
        });
      if (method === "saveDraft") return state.draft;
    });
  }
  cleanup(now = Date.now()) {
    return this.serial(async () => {
      const state = await this.load();
      state.tombstones = [
        ...new Set([
          ...(state.tombstones || []),
          ...state.packets
            .filter(
              (p) => p.deletedAt && now - Date.parse(p.deletedAt) >= retention,
            )
            .map((p) => p.id),
        ]),
      ];
      state.packets = state.packets.filter(
        (p) => !p.deletedAt || now - Date.parse(p.deletedAt) < retention,
      );
      for (const p of state.packets) {
        state.attachmentTombstones = [
          ...new Set([
            ...(state.attachmentTombstones || []),
            ...p.attachments
              .filter(
                (a) =>
                  a.deletedAt && now - Date.parse(a.deletedAt) >= retention,
              )
              .map((a) => p.id + "/" + a.id),
          ]),
        ];
        p.attachments = p.attachments.filter(
          (a) => !a.deletedAt || now - Date.parse(a.deletedAt) < retention,
        );
        for (let index = 0; index < (p.result?.items.length || 0); index++) {
          const id = p.itemIds?.[index] || `${p.id}:${index}`,
            meta = p.itemState?.[id];
          if (
            meta?.deletedAt &&
            now - Date.parse(meta.deletedAt) >= retention
          ) {
            p.result.items[index] = {
              kind: "other",
              title: "已永久删除",
              summary: "",
              facts: [],
              nextSteps: [],
              uncertainties: [],
              evidence: [],
              sourceIds: [],
              due: null,
            };
            p.itemState[id] = { purgedAt: new Date(now).toISOString() };
          }
        }
        const referencedSources = new Set(
          (p.result?.items || []).flatMap((item) => item.sourceIds),
        );
        p.sources = p.sources.filter(
          (s) =>
            s.id === "input" ||
            referencedSources.has(s.id) ||
            p.attachments.some(
              (a) => s.id === a.id || s.id.startsWith(a.id + ":"),
            ),
        );
      }
      // Only delete files after the new reference set has been durably committed.
      await this.commit(state);
      await fs.copyFile(
        this.file("state.json"),
        this.file("state.previous.json"),
      );
      const referenced = new Set(
        [
          ...state.draft.attachments,
          ...state.packets.flatMap((p) => p.attachments),
        ].map((a) => a.hash),
      );
      let removed = 0,
        bytes = 0,
        failures = [];
      for (const name of await fs.readdir(this.file("files")))
        if (/^[a-f0-9]{64}$/.test(name) && !referenced.has(name)) {
          try {
            await fs.unlink(this.file("files/" + name));
            removed++;
          } catch (e) {
            failures.push(name + ": " + e.code);
          }
        }
      for (const hash of referenced) {
        try {
          bytes += (await fs.stat(this.file("files/" + hash))).size;
        } catch (e) {
          failures.push(hash + ": " + e.code);
        }
      }
      const cacheRoot = this.file("cache/archives");
      for (const name of await fs.readdir(cacheRoot).catch(() => []))
        if (name.startsWith("job-")) {
          const target = path.resolve(cacheRoot, name);
          if (!target.startsWith(path.resolve(cacheRoot) + path.sep)) continue;
          try {
            if (now - (await fs.stat(target)).mtimeMs > 60 * 60 * 1000)
              await fs.rm(target, { recursive: true, force: true });
          } catch (e) {
            failures.push("临时缓存：" + e.code);
          }
        }
      return {
        packets: state.packets.length,
        files: referenced.size,
        bytes,
        removed,
        failures,
      };
    });
  }
}
module.exports = { DesktopStore, validate, retention };
