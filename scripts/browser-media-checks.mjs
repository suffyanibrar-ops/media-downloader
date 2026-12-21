import { Buffer } from "node:buffer";

const IMAGE_MAGIC_MIMES = {
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  tiff: "image/tiff",
  avif: "image/avif",
  heic: "image/heic",
};

export function magicType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("binary"))) return "gif";
  if (bytes.subarray(0, 4).toString("binary") === "RIFF" && bytes.subarray(8, 12).toString("binary") === "WEBP") return "webp";
  if (bytes.subarray(0, 2).toString("binary") === "BM") return "bmp";
  if (["II*\u0000", "MM\u0000*"].includes(bytes.subarray(0, 4).toString("binary"))) return "tiff";
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString("binary") === "ftyp") {
    const brands = new Set([bytes.subarray(8, 12).toString("binary")]);
    const limit = Math.min(bytes.length, 256);
    for (let offset = 16; offset + 4 <= limit; offset += 4) {
      brands.add(bytes.subarray(offset, offset + 4).toString("binary"));
    }
    if (["avif", "avis"].some((brand) => brands.has(brand))) return "avif";
    if (["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"].some((brand) => brands.has(brand))) return "heic";
    return "iso-base-media";
  }
  if (bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return "matroska/webm";
  if (bytes.subarray(0, 4).toString("binary") === "OggS") return "ogg";
  if (bytes.subarray(0, 3).toString("binary") === "ID3") return "mpeg-audio";
  return "unknown";
}

export function contentDispositionFilename(header) {
  const value = String(header ?? "");
  const extended = value.match(/(?:^|;)\s*filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (extended) {
    try {
      return decodeURIComponent(extended[1].trim().replace(/^"|"$/g, ""));
    } catch {
      return null;
    }
  }
  const basic = value.match(/(?:^|;)\s*filename\s*=\s*"([^"]*)"/i)
    ?? value.match(/(?:^|;)\s*filename\s*=\s*([^;]+)/i);
  return basic ? basic[1].trim() : null;
}

export function mimeMatchesInspected(mimeType, inspected, mediaType) {
  const mime = String(mimeType ?? "").split(";", 1)[0].trim().toLowerCase();
  if (inspected.kind === "zip") return mime === "application/zip" || mime === "application/octet-stream";
  if (inspected.kind === "pdf") return mime === "application/pdf";
  const streams = inspected.streams ?? [];
  const types = new Set(streams.map((stream) => stream.codec_type));
  const codecs = new Set(streams.map((stream) => stream.codec_name).filter(Boolean));
  const imageCodecs = {
    png: "image/png", mjpeg: "image/jpeg", gif: "image/gif",
    webp: "image/webp", bmp: "image/bmp", tiff: "image/tiff",
  };
  if (mediaType === "image") {
    if (!types.has("video") || types.has("audio")) return false;
    if (IMAGE_MAGIC_MIMES[inspected.magicType]) return mime === IMAGE_MAGIC_MIMES[inspected.magicType];
    // A known movie container is not made an image by its codec. Codec-based
    // matching is only for signatures this inspector does not know.
    if (inspected.magicType !== "unknown") return false;
    if (codecs.size === 1 && imageCodecs[[...codecs][0]]) return mime === imageCodecs[[...codecs][0]];
    return false;
  }
  if (IMAGE_MAGIC_MIMES[inspected.magicType]) return false;
  if (mediaType === "video") return mime.startsWith("video/") && types.has("video");
  if (mediaType === "audio") return mime.startsWith("audio/") && types.has("audio") && !types.has("video");
  return false;
}
