import { inflateSync, deflateSync } from "node:zlib";

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

export function pngCrc(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, body) {
  const b = Buffer.alloc(body.length + 12);
  b.writeUInt32BE(body.length);
  b.write(type, 4, "ascii");
  body.copy(b, 8);
  b.writeUInt32BE(pngCrc(b.subarray(4, -4)), b.length - 4);
  return b;
}

export function encodePng(width, height, rgba) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > 32_000_000 ||
    rgba.length !== width * height * 4
  )
    throw Error("INVALID_IMAGE_PIXELS");
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    rgba.copy(
      rows,
      y * (width * 4 + 1) + 1,
      y * width * 4,
      (y + 1) * width * 4,
    );
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const paeth = (a, b, c) => {
  const p = a + b - c,
    pa = Math.abs(p - a),
    pb = Math.abs(p - b),
    pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

export function decodePng(bytes, { preserveAlpha = false } = {}) {
  if (!bytes.subarray(0, 8).equals(signature)) throw Error("FORMAT_MISMATCH");
  let offset = 8,
    header,
    palette,
    alpha,
    ended = false,
    idatEnded = false,
    idatStarted = false;
  const compressed = [];
  const colorChunks = new Set();
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) throw Error("PNG_MALFORMED");
    const size = bytes.readUInt32BE(offset),
      end = offset + 12 + size;
    if (end > bytes.length) throw Error("PNG_MALFORMED");
    const type = bytes.toString("latin1", offset + 4, offset + 8),
      body = bytes.subarray(offset + 8, end - 4);
    if (
      !/^[A-Za-z]{4}$/.test(type) ||
      pngCrc(bytes.subarray(offset + 4, end - 4)) !==
        bytes.readUInt32BE(end - 4)
    )
      throw Error("PNG_CRC");
    if (["gAMA", "sRGB"].includes(type)) {
      if (colorChunks.has(type) || idatStarted || palette)
        throw Error("PNG_MALFORMED");
      colorChunks.add(type);
      if (type === "sRGB" && (size !== 1 || body[0] > 3))
        throw Error("PNG_MALFORMED");
    }
    if (!header && type !== "IHDR") throw Error("PNG_MALFORMED");
    if (type === "IHDR") {
      if (header || offset !== 8 || size !== 13) throw Error("PNG_MALFORMED");
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body[8],
        color: body[9],
        interlace: body[12],
      };
      if (
        !header.width ||
        !header.height ||
        header.width > 16384 ||
        header.height > 16384 ||
        header.width * header.height > 32_000_000
      )
        throw Error("IMAGE_PIXEL_LIMIT");
      if (
        body[10] ||
        body[11] ||
        header.interlace > 1 ||
        !(header.color === 0 ? [1, 2, 4, 8, 16] : header.color === 3 ? [1, 2, 4, 8] : [8, 16]).includes(
          header.depth,
        ) ||
        ![0, 2, 3, 4, 6].includes(header.color)
      )
        throw Error("PNG_ENCODING_UNSUPPORTED");
    } else if (type === "acTL" || type === "fcTL" || type === "fdAT")
      throw Error("IMAGE_ANIMATION_UNSUPPORTED");
    else if (
      ["iCCP", "eXIf", "cHRM", "cICP", "mDCV", "cLLI", "bKGD"].includes(type)
    )
      throw Error("PNG_COLOR_OR_ORIENTATION_UNSUPPORTED");
    else if (type === "gAMA" && (size !== 4 || body.readUInt32BE(0) !== 45455))
      throw Error("PNG_COLOR_OR_ORIENTATION_UNSUPPORTED");
    else if (type === "PLTE") {
      if (
        palette ||
        idatStarted ||
        !size ||
        size % 3 ||
        size > 768 ||
        (header.color === 3 && size / 3 > 2 ** header.depth) ||
        [0, 4].includes(header.color)
      )
        throw Error("PNG_MALFORMED");
      palette = body;
    } else if (type === "tRNS") {
      if (
        alpha ||
        idatStarted ||
        ![0, 2, 3].includes(header.color) ||
        (header.color === 0 && size !== 2) ||
        (header.color === 2 && size !== 6) ||
        (header.color === 3 && (!palette || !size || size > palette.length / 3))
      )
        throw Error("PNG_MALFORMED");
      alpha = body;
    } else if (type === "IDAT") {
      if (idatEnded) throw Error("PNG_MALFORMED");
      idatStarted = true;
      compressed.push(body);
    } else if (type === "IEND") {
      if (size || !idatStarted || end !== bytes.length)
        throw Error("PNG_MALFORMED");
      ended = true;
    } else {
      if (type[0] === type[0].toUpperCase())
        throw Error("PNG_ENCODING_UNSUPPORTED");
      if (idatStarted) idatEnded = true;
    }
    offset = end;
  }
  if (!ended || (header.color === 3 && !palette)) throw Error("PNG_MALFORMED");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[header.color];
  const passes = (
    header.interlace
      ? [
          [0, 0, 8, 8],
          [4, 0, 8, 8],
          [0, 4, 4, 8],
          [2, 0, 4, 4],
          [0, 2, 2, 4],
          [1, 0, 2, 2],
          [0, 1, 1, 2],
        ]
      : [[0, 0, 1, 1]]
  )
    .map(([x, y, dx, dy]) => ({
      x,
      y,
      dx,
      dy,
      width: Math.max(0, Math.ceil((header.width - x) / dx)),
      height: Math.max(0, Math.ceil((header.height - y) / dy)),
    }))
    .filter((p) => p.width && p.height);
  const expected = passes.reduce(
    (n, p) =>
      n + (Math.ceil((p.width * channels * header.depth) / 8) + 1) * p.height,
    0,
  );
  const filterBytes = Math.max(1, Math.ceil((channels * header.depth) / 8));
  const sampleMask = (1 << header.depth) - 1;
  const compressedBytes = Buffer.concat(compressed);
  const decoded = inflateSync(compressedBytes, {
    maxOutputLength: expected,
    info: true,
  });
  const inflated = decoded.buffer;
  if (decoded.engine.bytesWritten !== compressedBytes.length)
    throw Error("PNG_MALFORMED");
  if (inflated.length !== expected) throw Error("PNG_MALFORMED");
  const pixels = Buffer.alloc(header.width * header.height * 4);
  let consumed = 0;
  for (const pass of passes) {
    const stride = Math.ceil((pass.width * channels * header.depth) / 8);
    const previous = Buffer.alloc(stride),
      row = Buffer.alloc(stride);
    for (let y = 0; y < pass.height; y++) {
      const base = consumed,
        filter = inflated[base];
      consumed += stride + 1;
      if (filter > 4) throw Error("PNG_MALFORMED");
      for (let x = 0; x < stride; x++) {
        const a = x >= filterBytes ? row[x - filterBytes] : 0,
          b = previous[x],
          c = x >= filterBytes ? previous[x - filterBytes] : 0;
        row[x] =
          (inflated[base + x + 1] +
            (filter === 0
              ? 0
              : filter === 1
                ? a
                : filter === 2
                  ? b
                  : filter === 3
                    ? Math.floor((a + b) / 2)
                    : paeth(a, b, c))) &
          255;
      }
      for (let x = 0; x < pass.width; x++) {
        const p =
            ((pass.y + y * pass.dy) * header.width + pass.x + x * pass.dx) * 4,
          i = x * channels;
        const at = (channel) =>
          header.depth === 16
            ? row.readUInt16BE((i + channel) * 2)
            : header.depth === 8
              ? row[i + channel]
              : (row[Math.floor((x * header.depth) / 8)] >>>
                  (8 - header.depth - ((x * header.depth) % 8))) &
                sampleMask;
        const sample = at(0);
        let r,
          g,
          b,
          a = 255;
        if (header.color === 0 || header.color === 4) {
          r = g = b = sample;
          if (header.color === 4) a = at(1);
          else if (alpha && sample === (alpha.readUInt16BE(0) & sampleMask))
            a = 0;
        } else if (header.color === 3) {
          const index = sample;
          if (index * 3 >= palette.length) throw Error("PNG_MALFORMED");
          r = palette[index * 3];
          g = palette[index * 3 + 1];
          b = palette[index * 3 + 2];
          a = alpha?.[index] ?? 255;
        } else {
          r = at(0);
          g = at(1);
          b = at(2);
          if (header.color === 6) a = at(3);
          else if (
            alpha &&
            r === (alpha.readUInt16BE(0) & sampleMask) &&
            g === (alpha.readUInt16BE(2) & sampleMask) &&
            b === (alpha.readUInt16BE(4) & sampleMask)
          )
            a = 0;
        }
        if (header.color !== 3) {
          r = Math.round((r * 255) / sampleMask);
          g = Math.round((g * 255) / sampleMask);
          b = Math.round((b * 255) / sampleMask);
          if ([4, 6].includes(header.color))
            a = Math.round((a * 255) / sampleMask);
        }
        pixels[p] = preserveAlpha
          ? r
          : Math.round((r * a + 255 * (255 - a)) / 255);
        pixels[p + 1] = preserveAlpha
          ? g
          : Math.round((g * a + 255 * (255 - a)) / 255);
        pixels[p + 2] = preserveAlpha
          ? b
          : Math.round((b * a + 255 * (255 - a)) / 255);
        pixels[p + 3] = preserveAlpha ? a : 255;
      }
      row.copy(previous);
    }
  }
  if (consumed !== expected) throw Error("PNG_MALFORMED");
  return { ...header, pixels };
}
