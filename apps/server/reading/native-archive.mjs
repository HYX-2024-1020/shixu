import { spawn } from "node:child_process";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { sha256, MAX_FILE_BYTES } from "./reader-utils.mjs";
import { PACKAGE_LIMITS } from "./ooxml-zip.mjs";

const generated = fileURLToPath(
  new URL("./generated-native/", import.meta.url),
);
const sourceHash =
  "0b6080b8c3e7a579161d2d495224c0e51c467576cb4c7048b0ab485ef44cc22e";
const fail = (code) => {
  throw Error(code);
};

// RAR4's generic handler can omit service/volume-label records. Walk opaque
// headers first so a skipped record cannot make a package look fully read.
// Names and compressed data are still handled by the verified native tool.
function preflightRar4(bytes) {
  if (
    bytes.length < 27 ||
    bytes[9] !== 0x73 ||
    bytes.readUInt16LE(12) !== 13 ||
    bytes.readUInt16LE(10) & ~0x10c
  )
    fail("PACKAGE_UNSUPPORTED");
  if ((crc32(bytes.subarray(9, 20)) & 65535) !== bytes.readUInt16LE(7))
    fail("PACKAGE_INVALID");
  let position = 20,
    entries = 0;
  while (position < bytes.length) {
    if (position + 7 > bytes.length) fail("PACKAGE_INVALID");
    const type = bytes[position + 2],
      flags = bytes.readUInt16LE(position + 3),
      size = bytes.readUInt16LE(position + 5);
    const end = position + size;
    if (
      size < 7 ||
      end > bytes.length ||
      (crc32(bytes.subarray(position + 2, end)) & 65535) !==
        bytes.readUInt16LE(position)
    )
      fail("PACKAGE_INVALID");
    if (type === 0x7b) {
      if ((flags & ~0x4000) || size !== 7 || end !== bytes.length)
        fail("PACKAGE_UNSUPPORTED");
      return;
    }
    if (type !== 0x74 || flags & ~0x93f0) fail("PACKAGE_UNSUPPORTED");
    if (size < 32) fail("PACKAGE_INVALID");
    if (++entries > PACKAGE_LIMITS.entries) fail("PACKAGE_LIMIT");
    const packed = bytes.readUInt32LE(position + 7),
      host = bytes[position + 15],
      attr = bytes.readUInt32LE(position + 28);
    if (host > 3 || (host < 3 && attr & 8)) fail("PACKAGE_UNSUPPORTED");
    if (host === 3 && ![0o100000, 0o040000].includes(attr & 0o170000))
      fail("PACKAGE_PATH");
    const extra = flags & 0x100 ? 8 : 0;
    if (size < 32 + extra) fail("PACKAGE_INVALID");
    if (
      extra &&
      (bytes.readUInt32LE(position + 32) || bytes.readUInt32LE(position + 36))
    )
      fail("PACKAGE_LIMIT");
    const nameSize = bytes.readUInt16LE(position + 26);
    if (
      !nameSize ||
      32 + extra + nameSize > size ||
      end + packed > bytes.length
    )
      fail("PACKAGE_INVALID");
    position = end + packed;
  }
  fail("PACKAGE_INVALID"); // An explicit validated end record is required.
}

// Native RAR5 handlers can also hide service records and file versions. Scan
// every opaque record before trusting the visible member/block listing.
// This is header validation only; no decompressor or pathname interpretation.
function preflightRar5(bytes) {
  let position = 8, entries = 0, packed = 0, main = false;
  while (position < bytes.length) {
    const start = position;
    if (start + 5 > bytes.length) fail("PACKAGE_INVALID");
    position += 4;
    let limit = bytes.length;
    const vint = (maxBytes = 10) => {
      let value = 0n;
      for (let i = 0; i < maxBytes; i++) {
        if (position >= limit) fail("PACKAGE_INVALID");
        const b = bytes[position++];
        value |= BigInt(b & 127) << BigInt(i * 7);
        if (!(b & 128)) {
          if (value > BigInt(Number.MAX_SAFE_INTEGER)) fail("PACKAGE_LIMIT");
          return Number(value);
        }
      }
      fail("PACKAGE_INVALID");
    };
    const length = vint(3), end = position + length;
    if (end > bytes.length || crc32(bytes.subarray(start + 4, end)) !== bytes.readUInt32LE(start))
      fail("PACKAGE_INVALID");
    limit = end;
    const type = vint(), flags = vint();
    if (![1, 2, 5].includes(type) || (type !== 1 && !main))
      fail("PACKAGE_UNSUPPORTED");
    const allowedFlags = type === 1 ? 5 : type === 2 ? 3 : 4;
    if (flags > allowedFlags || (flags & ~allowedFlags))
      fail("PACKAGE_UNSUPPORTED");
    const extra = flags & 1 ? vint() : 0, data = flags & 2 ? vint() : 0;
    const extraStart = end - extra;
    if (extraStart < position || data > bytes.length - end)
      fail("PACKAGE_INVALID");
    limit = extraStart;
    if (type === 1) {
      const archiveFlags = vint();
      if (main || entries || archiveFlags > 0x14 || (archiveFlags & ~0x14))
        fail("PACKAGE_UNSUPPORTED");
      main = true;
    } else if (type === 5) {
      if (vint() || end !== bytes.length) fail("PACKAGE_UNSUPPORTED");
    } else {
      if (++entries > PACKAGE_LIMITS.entries) fail("PACKAGE_LIMIT");
      const fileFlags = vint();
      if (fileFlags > 7) fail("PACKAGE_UNSUPPORTED");
      const size = vint();
      if (size > PACKAGE_LIMITS.expanded) fail("PACKAGE_LIMIT");
      vint(); // Attributes: the typed native listing validates OS modes.
      if (fileFlags & 2) position += 4;
      if (fileFlags & 4) position += 4;
      if (position > limit) fail("PACKAGE_INVALID");
      vint(); // Compression flags: native listing resolves dictionary chains.
      if (vint() > 1) fail("PACKAGE_UNSUPPORTED"); // Defined Windows/Unix hosts.
      const name = vint();
      if (!name || name > limit - position) fail("PACKAGE_INVALID");
      position += name;
      packed += data;
    }
    if (position !== extraStart) fail("PACKAGE_UNSUPPORTED");
    limit = end;
    while (position < end) {
      const extraLength = vint(), extraEnd = position + extraLength;
      if (!extraLength || extraEnd > end) fail("PACKAGE_INVALID");
      const extraType = vint();
      if (position > extraEnd || !(type === 1 ? [1, 2] : [2, 3, 6]).includes(extraType))
        fail("PACKAGE_UNSUPPORTED");
      position = extraEnd;
    }
    position = end + data;
    if (type === 5) return { entries, packed };
  }
  fail("PACKAGE_INVALID");
}

// No system 7z, environment override, caller-supplied executable or shell.
async function verifiedTool() {
  try {
    const binary = join(
      generated,
      "reading-7zz" + (process.platform === "win32" ? ".exe" : ""),
    );
    const manifest = JSON.parse(
      await readFile(join(generated, "manifest.json"), "utf8"),
    );
    if (
      manifest.protocol !== "shixu-raw-path/3" ||
      manifest.sha256 !== sourceHash ||
      manifest.platform !== process.platform + "-" + process.arch ||
      sha256(await readFile(binary)) !== manifest.toolSha256
    )
      fail("NATIVE_READER_UNSUPPORTED");
    return binary;
  } catch {
    fail("NATIVE_READER_UNSUPPORTED");
  }
}

export function decodeRawPath(raw) {
  if (!/^SHIXU_U32:(?:[0-9A-F]{8}){1,512}$/.test(raw)) fail("PACKAGE_PATH");
  let path = "";
  for (let i = 10; i < raw.length; i += 8) {
    const n = parseInt(raw.slice(i, i + 8), 16);
    if (n > 0x10ffff) fail("PACKAGE_PATH");
    path += String.fromCodePoint(n);
  }
  if (
    !path.isWellFormed() ||
    Buffer.byteLength(path) > 512 ||
    /[\x00-\x1f\x7f\\:]/.test(path) ||
    path.startsWith("/") ||
    path.split("/").length > 16 ||
    path
      .split("/")
      .some(
        (p, i, a) =>
          p === "." ||
          p === ".." ||
          (!p && i < a.length - 1) ||
          ["__proto__", "constructor", "prototype"].includes(p),
      )
  )
    fail("PACKAGE_PATH");
  return path;
}

function properties(block) {
  const props = Object.create(null);
  for (const line of block.split("\n")) {
    if (!line) continue;
    const m = /^([A-Za-z][A-Za-z0-9 ()-]*) = (.*)$/.exec(line);
    if (!m || Object.hasOwn(props, m[1])) fail("PACKAGE_INVALID");
    props[m[1]] = m[2];
  }
  return props;
}
const integer = (value) => {
  if (!/^(0|[1-9][0-9]*)$/.test(value || "")) fail("PACKAGE_UNSUPPORTED");
  const n = Number(value);
  if (!Number.isSafeInteger(n)) fail("PACKAGE_LIMIT");
  return n;
};

export function validateSolidCompression(value) {
  const uint = (n) => Number.isSafeInteger(n) && n >= 0;
  const exact = (v, keys) =>
    v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    Object.keys(v).sort().join() === keys;
  if (
    !exact(value, "blocks,expandedBytes,packedBytes,ratioLimit,solid") ||
    value.solid !== true ||
    value.ratioLimit !== PACKAGE_LIMITS.ratio ||
    !uint(value.expandedBytes) ||
    value.expandedBytes > PACKAGE_LIMITS.expanded ||
    !uint(value.packedBytes) ||
    value.packedBytes > MAX_FILE_BYTES ||
    !Array.isArray(value.blocks) ||
    !value.blocks.length ||
    value.blocks.length > PACKAGE_LIMITS.entries
  )
    throw Error("INVALID_READER_WINDOW");
  let expanded = 0,
    packed = 0,
    members = 0;
  for (const [index, b] of value.blocks.entries()) {
    if (
      !exact(b, "block,expandedBytes,members,packedBytes") ||
      b.block !== index ||
      !uint(b.expandedBytes) ||
      !uint(b.packedBytes) ||
      !uint(b.members) ||
      !b.members ||
      b.expandedBytes > b.packedBytes * PACKAGE_LIMITS.ratio
    )
      throw Error("INVALID_READER_WINDOW");
    expanded += b.expandedBytes;
    packed += b.packedBytes;
    members += b.members;
  }
  if (
    expanded !== value.expandedBytes ||
    packed !== value.packedBytes ||
    members > PACKAGE_LIMITS.entries
  )
    throw Error("INVALID_READER_WINDOW");
  return value;
}

// Full preflight before extraction. 7z has one packed-size owner per folder;
// RAR retains physical sizes per member and flags dictionary continuation.
// Both require the complete block set, each bounded independently at 100:1.
export function parseNativeListing(text, format, inputBytes, budget) {
  text = text.replace(/\r\n/g, "\n");
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) fail("PACKAGE_INVALID");
  const halves = text.split("\n----------\n");
  if (halves.length !== 2) fail("PACKAGE_UNSUPPORTED");
  const start = halves[0].lastIndexOf("\n--\n");
  if (start < 0) fail("PACKAGE_INVALID");
  const archive = properties(halves[0].slice(start + 4));
  const rar = format === "Rar" || format === "Rar5",
    solid = archive.Solid === "+" && (format === "7z" || rar),
    blocks = new Map(),
    blockCount = solid ? integer(archive.Blocks) : 0;
  if (solid && (!blockCount || blockCount > PACKAGE_LIMITS.entries))
    fail("PACKAGE_LIMIT");
  if (
    archive.Type !== format ||
    archive.Encrypted === "+" ||
    (archive.Solid !== "-" && !solid) ||
    (format === "Rar5" &&
      (archive.Encrypted !== "-" || archive.Multivolume !== "-")) ||
    (format === "Rar" &&
      (archive.Multivolume !== "-" || archive.Volumes !== "1")) ||
    archive.Multivolume === "+" ||
    (archive.Volumes && archive.Volumes !== "1") ||
    archive["Offset"] ||
    archive["Tail Size"] ||
    archive["Errors"] ||
    archive["Warnings"] ||
    archive["Warning Flags"] ||
    archive["Error Flags"] ||
    integer(archive["Physical Size"]) !== inputBytes
  )
    fail("PACKAGE_UNSUPPORTED");
  const records = halves[1].replace(/\n+$/, "").split(/\n\n+/).filter(Boolean);
  if (records.length > PACKAGE_LIMITS.entries) fail("PACKAGE_LIMIT");
  const entries = new Map();
  let rarBlock = -1,
    total = 0,
    packed = 0;
  for (const record of records) {
    const p = properties(record),
      name = decodeRawPath(p.Path || "");
    if (entries.has(name)) fail("PACKAGE_PATH");
    // 7z exposes the typed directory bit through Attributes rather than a
    // separate Folder field. Accept only the upstream's known flag/mode form.
    if (format === "7z" && p.Folder === undefined) {
      if (
        !/^[DRAHSCNTIOXVE_PU. ]*(?:[-dlcbps][r-][w-][xsStT-][r-][w-][xsStT-][r-][w-][xtTsS-])?$/.test(
          p.Attributes || "",
        ) ||
        !p.Attributes
      )
        fail("PACKAGE_UNSUPPORTED");
      p.Folder = /^D| d[r-][w-]/.test(p.Attributes) ? "+" : "-";
    }
    if (
      !["+", "-"].includes(p.Folder) ||
      p.Encrypted !== "-" ||
      (rar &&
        (!["+", "-"].includes(p.Solid) || (!solid && p.Solid !== "-"))) ||
      (format === "Rar" &&
        !["15", "20", "26", "29", "36"].includes(p.Version)) ||
      [
        "Encrypted",
        "Split Before",
        "Split After",
        "Alternate Stream",
        "Anti",
        "Is Anti",
      ].some((k) => p[k] && p[k] !== "-") ||
      (!rar && p.Solid && p.Solid !== "-") ||
      [
        "Symbolic Link",
        "Hard Link",
        "Copy Link",
        "NT Security",
        "Version",
      ].some(
        (k) =>
          p[k] &&
          !(
            format === "Rar" &&
            k === "Version" &&
            ["15", "20", "26", "29", "36"].includes(p[k])
          ),
      )
    )
      fail("PACKAGE_UNSUPPORTED");
    // Unix special files and Windows reparse attributes must never be treated
    // as ordinary text, even though extraction itself uses stdout only.
    const attr = p.Attributes || "";
    if (
      /[lpcbs][r-][w-][xsStT-][r-][w-][xsStT-][r-][w-][xtTsS-]$/.test(attr) ||
      /(?:^|\s)[^\s]*[LJ][^\s]*(?:\s|$)/.test(attr)
    )
      fail("PACKAGE_PATH");
    if (p.Folder === "+" && !name.endsWith("/")) {
      // Native handlers can omit a directory's trailing slash. Canonicalize
      // ONLY this explicitly typed empty directory; files keep their raw name.
      if (entries.has(name + "/")) fail("PACKAGE_PATH");
    }
    const size = integer(p.Size),
      compressed =
        solid && !rar && p["Packed Size"] === ""
          ? null
          : p["Packed Size"] === "" && !size
            ? 0
            : integer(p["Packed Size"]);
    let shared;
    if (solid && rar) {
      // A reset starts a new contiguous dependency chain, including empty
      // files/directories because upstream counts these in Blocks as well.
      if (p["Packed Size"] === "" || p.Block !== undefined)
        fail("PACKAGE_UNSUPPORTED");
      if (p.Solid === "-") {
        rarBlock++;
        blocks.set(rarBlock, {
          block: rarBlock,
          packedBytes: 0,
          expandedBytes: 0,
          members: 0,
        });
      }
      shared = blocks.get(rarBlock);
      if (!shared || rarBlock >= blockCount || (p.Folder === "+" && p.Solid === "+"))
        fail("PACKAGE_UNSUPPORTED");
      shared.packedBytes += compressed;
      shared.expandedBytes += size;
      shared.members++;
    } else if (solid) {
      if (p.Block === "") {
        if (size || compressed !== 0) fail("PACKAGE_UNSUPPORTED");
      } else {
        const block = integer(p.Block);
        if (block >= blockCount || p.Folder === "+")
          fail("PACKAGE_UNSUPPORTED");
        shared = blocks.get(block);
        if (shared) {
          if (compressed !== null) fail("PACKAGE_UNSUPPORTED");
        } else {
          if (!compressed) fail("PACKAGE_UNSUPPORTED");
          shared = {
            block,
            packedBytes: compressed,
            expandedBytes: 0,
            members: 0,
          };
          blocks.set(block, shared);
        }
        shared.expandedBytes += size;
        shared.members++;
      }
    }
    if ((p.Folder === "+" && size) || (p.Folder === "-" && name.endsWith("/")))
      fail("PACKAGE_INVALID");
    if (
      size > PACKAGE_LIMITS.expanded ||
      (!shared && size > Math.max(compressed, 1) * PACKAGE_LIMITS.ratio)
    )
      fail("PACKAGE_LIMIT");
    total += size;
    packed += compressed || 0;
    if (total > PACKAGE_LIMITS.expanded || packed > inputBytes)
      fail("PACKAGE_LIMIT");
    if (size && !/^[A-F0-9]{8}$/.test(p.CRC || "")) fail("PACKAGE_UNSUPPORTED");
    entries.set(name, {
      size,
      compressed: shared && !rar ? null : compressed,
      ...(shared ? { block: shared.block } : {}),
      crc: p.CRC,
      folder: p.Folder === "+",
    });
  }
  if (solid) {
    if (
      blocks.size !== blockCount ||
      (!rar &&
        (integer(archive["Headers Size"]) < 32 ||
          integer(archive["Headers Size"]) + packed !== inputBytes))
    )
      fail("PACKAGE_UNSUPPORTED");
    for (const b of blocks.values())
      if (b.expandedBytes > b.packedBytes * PACKAGE_LIMITS.ratio)
        fail("PACKAGE_LIMIT");
    // Each member is a subset of this already bounded block. The shared bound
    // is stronger than testing members alone against the same input stream.
    entries.compression = {
      solid: true,
      ratioLimit: PACKAGE_LIMITS.ratio,
      expandedBytes: total,
      packedBytes: packed,
      blocks: [...blocks.values()].sort((a, b) => a.block - b.block),
    };
  }
  if (
    total > Math.max(packed, 1) * PACKAGE_LIMITS.ratio ||
    budget.expanded + total > PACKAGE_LIMITS.expanded
  )
    fail("PACKAGE_LIMIT");
  budget.expanded += total;
  return entries;
}

export async function openNativeArchive(bytes, { budget, extension }) {
  const format =
    extension === "7z" &&
    bytes.subarray(0, 6).toString("hex") === "377abcaf271c"
      ? "7z"
      : extension === "rar" &&
          bytes.subarray(0, 8).toString("hex") === "526172211a070100"
        ? "Rar5"
        : extension === "rar" &&
            bytes.subarray(0, 7).toString("hex") === "526172211a0700"
          ? "Rar"
          : null;
  if (!format) fail("FORMAT_MISMATCH");
  if (format === "Rar") preflightRar4(bytes);
  const expected = format === "Rar5" ? preflightRar5(bytes) : null;
  const binary = await verifiedTool();
  // The Linux broker offers only /scratch as writable tmpfs. A directory is
  // owned by this invocation and contains only the original opaque archive.
  const parent =
    process.platform === "linux" && process.cwd() === "/scratch"
      ? "/scratch"
      : tmpdir();
  const directory = await mkdtemp(join(parent, "shixu-native-"));
  const input = join(directory, "input." + extension),
    deadline = performance.now() + 29000;
  const close = async () => {
    await rm(directory, { recursive: true, force: true });
  };
  const run = (args, limit) =>
    new Promise((done, reject) => {
      const remaining = deadline - performance.now();
      if (remaining <= 0) return reject(Error("ARCHIVE_ENTRY_FAILED"));
      const child = spawn(
        binary,
        [
          ...args,
          "-mmt=1",
          "-bd",
          "-ssc",
          "-sccUTF-8",
          "-t" + format,
          "--",
          input,
        ],
        {
          cwd: directory,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          env:
            process.platform === "win32"
              ? { SystemRoot: process.env.SystemRoot, PATH: "" }
              : { PATH: "/", LANG: "C.UTF-8" },
        },
      );
      let size = 0,
        errors = 0,
        failure;
      const chunks = [];
      const abort = () => {
        failure = Error("ARCHIVE_ENTRY_FAILED");
        child.kill("SIGKILL");
      };
      const timer = setTimeout(abort, remaining);
      child.stdout.on("data", (chunk) => {
        size += chunk.length;
        if (size > limit) abort();
        else if (!failure) chunks.push(chunk);
      });
      child.stderr.on("data", (chunk) => {
        errors += chunk.length;
        if (errors > 65536) abort();
      });
      child.on("error", () => {
        failure = Error("ARCHIVE_ENTRY_FAILED");
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (failure || code !== 0)
          reject(failure || Error("PACKAGE_UNSUPPORTED"));
        else done(Buffer.concat(chunks));
      });
    });
  try {
    await writeFile(input, bytes, { flag: "wx", mode: 0o600 });
    const listing = await run(["l", "-slt"], 2 * 1024 * 1024);
    const checkedBudget = { expanded: budget.expanded };
    const entries = parseNativeListing(
      new TextDecoder("utf-8", { fatal: true }).decode(listing),
      format,
      bytes.length,
      checkedBudget,
    );
    if (expected && (entries.size !== expected.entries ||
      [...entries.values()].reduce((n, e) => n + e.compressed, 0) !== expected.packed))
      fail("PACKAGE_UNSUPPORTED");
    budget.expanded = checkedBudget.expanded;
    return {
      names: [...entries].map(([name, e]) =>
        e.folder && !name.endsWith("/") ? name + "/" : name,
      ),
      size: (name) => entries.get(name)?.size,
      compression: entries.compression,
      async read(name) {
        const e = entries.get(name);
        if (!e || e.folder || e.size > MAX_FILE_BYTES)
          fail("ARCHIVE_ENTRY_FAILED");
        // -i! is a literal include specification; @name is never a listfile.
        const body = await run(
          ["x", "-so", "-spd", "-r-", "-i!" + name],
          Math.max(1, e.size),
        );
        if (body.length !== e.size || crc32(body) !== parseInt(e.crc, 16))
          fail("ARCHIVE_ENTRY_FAILED");
        return body;
      },
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}
