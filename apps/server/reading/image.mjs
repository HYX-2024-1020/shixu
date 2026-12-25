import { sha256 } from "./reader-utils.mjs";
import { pngCrc, encodePng, decodePng } from "./png-codec.mjs";
export { pngCrc, encodePng, decodePng };

export const IMAGE_READER_VERSION = "png-tiles/3;zlib-node/24";
export const IMAGE_TILE_EDGE = 1024;
export const isImageName = (name) => /\.(png|apng|jpe?g|gif|webp)$/i.test(name);
export function validateModelImage(image) {
  if (
    !image ||
    Object.keys(image).sort().join(",") !== "data,hash,height,mime,width" ||
    image.mime !== "image/png" ||
    typeof image.data !== "string" ||
    !image.data.length ||
    image.data.length > 8 * 1024 * 1024 ||
    image.data.length % 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(image.data) ||
    !Number.isSafeInteger(image.width) ||
    !Number.isSafeInteger(image.height) ||
    image.width < 1 ||
    image.height < 1 ||
    image.width > IMAGE_TILE_EDGE ||
    image.height > IMAGE_TILE_EDGE
  )
    throw Error("INVALID_PROVIDER_IMAGE");
  const png = Buffer.from(image.data, "base64");
  if (
    png.length < 33 ||
    png.toString("base64") !== image.data ||
    png.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
    png.readUInt32BE(8) !== 13 ||
    png.toString("ascii", 12, 16) !== "IHDR" ||
    png.readUInt32BE(16) !== image.width ||
    png.readUInt32BE(20) !== image.height ||
    png[24] !== 8 ||
    png[25] !== 6 ||
    png[28] !== 0 ||
    sha256(png) !== image.hash
  )
    throw Error("INVALID_PROVIDER_IMAGE");
  return image;
}
export function validateImageWindow(value) {
  if (value === undefined || value === null) return null;
  if (
    Object.keys(value).sort().join(",") !== "tile" ||
    !Number.isSafeInteger(value.tile) ||
    value.tile < 1 ||
    value.tile > 64
  )
    throw Error("INVALID_IMAGE_WINDOW");
  return { tile: value.tile };
}
export async function readImage(bytes, result, window) {
  window = validateImageWindow(window) || { tile: 1 };
  result.readerVersion = IMAGE_READER_VERSION;
  result.normalizationVersion = "png-rgba-white-tiles/1";
  try {
    const jpeg = /\.jpe?g$/i.test(result.name)
      ? await import("./jpeg.mjs")
      : null;
    if (jpeg) {
      result.readerVersion = jpeg.JPEG_READER_VERSION;
      result.normalizationVersion = "jpeg-oriented-png-rgba-tiles/1";
    }
    const gif = /\.gif$/i.test(result.name) ? await import("./gif.mjs") : null;
    let gifImage;
    if(gif){
      result.readerVersion=gif.GIF_READER_VERSION;result.normalizationVersion="gif-composited-white-png-tiles/1";
      const parsed=gif.inspectGif(bytes), perFrame=Math.ceil(parsed.width/IMAGE_TILE_EDGE)*Math.ceil(parsed.height/IMAGE_TILE_EDGE);
      gifImage=gif.decodeGif(bytes,Math.floor((window.tile-1)/perFrame)+1,parsed);
    }
    const webp = /\.webp$/i.test(result.name) ? await import("./webp.mjs") : null;
    if(webp){result.readerVersion=webp.WEBP_READER_VERSION;result.normalizationVersion="webp-composited-white-png-tiles/1";}
    const apngModule = !jpeg&&!gif&&!webp ? await import('./apng.mjs') : null;
    const apng=apngModule&&apngModule.hasApngChunks(bytes)?apngModule:null;
    let apngImage;
    if(apng){const parsed=apng.inspectApng(bytes),perFrame=Math.ceil(parsed.width/IMAGE_TILE_EDGE)*Math.ceil(parsed.height/IMAGE_TILE_EDGE);apngImage=apng.decodeApng(bytes,Math.floor((window.tile-1)/perFrame)+1,parsed);result.readerVersion=apng.APNG_READER_VERSION;result.normalizationVersion='apng-composited-white-png-tiles/1';}
    const image = webp ? await webp.decodeWebp(bytes,window.tile) : apngImage || gifImage || (jpeg ? jpeg.decodeJpeg(bytes) : decodePng(bytes)),
      columns = Math.ceil(image.width / IMAGE_TILE_EDGE),
      rows = Math.ceil(image.height / IMAGE_TILE_EDGE);
    if(image.decoderMetrics)result.decoderMetrics=image.decoderMetrics;
    const perFrame = columns * rows, total = perFrame * (image.totalFrames || 1);
    if (total > 64) throw Error("IMAGE_TILE_LIMIT");
    if (window.tile > total) throw Error("IMAGE_CURSOR_OUT_OF_RANGE");
    const index = window.tile - 1, frameIndex=index%perFrame,
      x = (frameIndex % columns) * IMAGE_TILE_EDGE,
      y = Math.floor(frameIndex / columns) * IMAGE_TILE_EDGE;
    const width = Math.min(IMAGE_TILE_EDGE, image.width - x),
      height = Math.min(IMAGE_TILE_EDGE, image.height - y),
      tile = image.tileOnly ? image.pixels : Buffer.alloc(width * height * 4);
    if(image.tileOnly && (image.x!==x||image.y!==y||image.tileWidth!==width||image.tileHeight!==height||tile.length!==width*height*4))throw Error("WEBP_DECODE_FAILED");
    if (jpeg && image.orientation !== 1) {
      for (let row = 0; row < height; row++)
        for (let column = 0; column < width; column++) {
          const source = jpeg.jpegPixelIndex(image, x + column, y + row);
          image.pixels.copy(
            tile,
            (row * width + column) * 4,
            source,
            source + 4,
          );
        }
    } else if(!image.tileOnly) {
      for (let row = 0; row < height; row++)
        image.pixels.copy(
          tile,
          row * width * 4,
          ((y + row) * image.width + x) * 4,
          ((y + row) * image.width + x + width) * 4,
        );
    }
    const orientation = jpeg
      ? {
          orientation: image.orientation,
          encodedWidth: image.encodedWidth,
          encodedHeight: image.encodedHeight,
        }
      : gif || webp || apng ? {...(apng?{frameRole:image.frameRole,frameDelayNum:image.frameDelayNum,frameDelayDen:image.frameDelayDen}:{}),frame:image.frame,totalFrames:image.totalFrames,frameStartMs:image.frameStartMs,frameDurationMs:image.frameDurationMs} : {};
    const png = encodePng(width, height, tile),
      sourceId = `${result.attachmentId.slice(0, 64)}_${sha256(result.attachmentId).slice(0, 12)}_i${window.tile}`;
    const range = {
      sourceId,
      name: result.name,
      kind: "image",
      tile: window.tile,
      x,
      y,
      width,
      height,
      imageWidth: image.width,
      imageHeight: image.height,
      ...orientation,
      start: index,
      end: index + 1,
      imageHash: sha256(png),
    };
    result.covered = [range];
    result.segments = [
      {
        sourceId,
        range,
        text: `图像模型识别，${gif||webp||apng?`${apng&&image.frameRole==="default"?"静态默认图，":""}第${image.frame}/${image.totalFrames}帧（${image.frameStartMs}ms起，持续${image.frameDurationMs}ms，循环不重复展开），`:""}第${window.tile}块，像素范围(${x},${y},${width},${height})`,
        image: {
          mime: "image/png",
          data: png.toString("base64"),
          hash: range.imageHash,
          width,
          height,
        },
      },
    ];
    result.imagePagination = {
      startTile: window.tile,
      nextTile: window.tile < total ? window.tile + 1 : null,
      totalTiles: total,
      width: image.width,
      height: image.height,
      ...orientation,
    };
    if (window.tile < total) {
      result.state = "partial";
      result.reasons = ["IMAGE_WINDOW_PENDING"];
      result.uncovered = [
        {
          kind: "image",
          tile: window.tile + 1,
          tileEnd: total,
          code: "IMAGE_WINDOW_PENDING",
        },
      ];
    }
  } catch (e) {
    if (e.message === "IMAGE_CURSOR_OUT_OF_RANGE") throw e;
    const code = /^(FORMAT_MISMATCH|PNG_|JPEG_|GIF_|APNG_|WEBP_|NATIVE_WEBP_|IMAGE_)/.test(e.message)
      ? e.message
      : "IMAGE_DECODE_FAILED";
    result.state = /UNSUPPORTED/.test(code) ? "unsupported" : "failed";
    result.reasons = [code];
    result.uncovered = [{ kind: "image", code }];
  }
  return result;
}
