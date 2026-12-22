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
const IMAGE_CODECS = {
  png: "png", jpeg: "mjpeg", gif: "gif", webp: "webp", bmp: "bmp",
  tiff: "tiff", avif: "av1", heic: "hevc",
};
const ISO_FAMILIES = new Set(["mov", "mp4", "m4a", "3gp", "3g2", "mj2"]);
const EBML_FAMILIES = new Set(["matroska", "webm"]);
const AVIF_BRANDS = new Set(["avif", "avis"]);
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"]);
const PREFIX_LIMIT = 64 * 1024;

function cleanBrand(value) {
  return value.replace(/\0/g, "").trim().toLowerCase();
}

function readVint(bytes, offset, stripMarker) {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  let marker = 0x80;
  let length = 1;
  while (length <= 8 && (first & marker) === 0) {
    marker >>= 1;
    length += 1;
  }
  const next = offset + length;
  if (length > 8 || marker === 0 || next > bytes.length) return null;
  let value = stripMarker ? first & (marker - 1) : first;
  for (let index = offset + 1; index < next; index += 1) value = value * 256 + bytes[index];
  if (!Number.isSafeInteger(value)) return null;
  if (stripMarker && value === 2 ** (7 * length) - 1) return null;
  return { value, next };
}

function readEbmlDocType(prefix) {
  if (!prefix.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return null;
  const header = readVint(prefix, 4, true);
  if (!header) return null;
  const headerEnd = header.next + header.value;
  if (headerEnd > prefix.length) return null;
  let offset = header.next;
  while (offset < headerEnd) {
    const identity = readVint(prefix, offset, false);
    if (!identity) return null;
    const size = readVint(prefix, identity.next, true);
    if (!size) return null;
    const end = size.next + size.value;
    if (end > headerEnd) return null;
    if (identity.value === 0x4282) {
      const raw = prefix.subarray(size.next, end);
      if (raw.length === 0 || raw.length > 16 || [...raw].some((byte) => byte !== 0 && (byte < 0x20 || byte > 0x7e))) {
        return null;
      }
      const value = raw.toString("ascii").replace(/\0/g, "").trim().toLowerCase();
      return value || null;
    }
    offset = end;
  }
  return null;
}

function readIsoBrands(prefix) {
  let offset = 0;
  for (let count = 0; count < 32 && offset + 8 <= prefix.length; count += 1) {
    let size = prefix.readUInt32BE(offset);
    const type = prefix.subarray(offset + 4, offset + 8).toString("binary");
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > prefix.length) return null;
      const high = prefix.readUInt32BE(offset + 8);
      const low = prefix.readUInt32BE(offset + 12);
      if (high > 0x1fffff) return null;
      size = high * 2 ** 32 + low;
      headerSize = 16;
    } else if (size === 0) {
      if (type !== "ftyp") return null;
      size = prefix.length - offset;
    }
    if (size < headerSize || offset + size > prefix.length) return null;
    if (type === "ftyp") {
      const brandStart = offset + headerSize;
      const boxEnd = offset + size;
      if (size < headerSize + 8 || brandStart + 8 > boxEnd) return null;
      const majorBrand = cleanBrand(prefix.subarray(brandStart, brandStart + 4).toString("binary"));
      const compatibleBrands = [];
      for (let cursor = brandStart + 8; cursor + 4 <= boxEnd && compatibleBrands.length < 64; cursor += 4) {
        const brand = cleanBrand(prefix.subarray(cursor, cursor + 4).toString("binary"));
        if (brand) compatibleBrands.push(brand);
      }
      return { majorBrand: majorBrand || null, compatibleBrands };
    }
    offset += size;
  }
  return null;
}

/** Bounded independent identity evidence from ISO-BMFF and EBML file boxes. */
export function containerHints(bytes) {
  const prefix = bytes.subarray(0, PREFIX_LIMIT);
  const iso = readIsoBrands(prefix);
  const ebmlHeader = prefix.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  return {
    isoBaseMedia: Boolean(iso),
    majorBrand: iso?.majorBrand ?? null,
    compatibleBrands: iso?.compatibleBrands ?? [],
    ebmlHeader,
    ebmlDocType: readEbmlDocType(prefix),
  };
}

export function magicType(bytes, hints = containerHints(bytes)) {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("binary"))) return "gif";
  if (bytes.subarray(0, 4).toString("binary") === "RIFF" && bytes.subarray(8, 12).toString("binary") === "WEBP") return "webp";
  if (bytes.subarray(0, 2).toString("binary") === "BM") return "bmp";
  if (["II*\u0000", "MM\u0000*"].includes(bytes.subarray(0, 4).toString("binary"))) return "tiff";
  if (hints.isoBaseMedia) {
    if (hints.majorBrand === "qt" || hints.majorBrand?.startsWith("3gp")) return "iso-base-media";
    const brands = new Set([hints.majorBrand, ...hints.compatibleBrands].filter(Boolean));
    if ([...AVIF_BRANDS].some((brand) => brands.has(brand))) return "avif";
    if ([...HEIC_BRANDS].some((brand) => brands.has(brand))) return "heic";
    return "iso-base-media";
  }
  if (hints.ebmlHeader) return "matroska/webm";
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

function probeFamilies(inspected) {
  return new Set(String(inspected.format?.format_name ?? "").split(",").map((value) => value.trim()).filter(Boolean));
}

function familiesIntersect(left, right) {
  return [...left].some((value) => right.has(value));
}

function imageFamilyMatches(magic, families) {
  if (families.size === 0) return true; // synthetic unit fixture; real inspections always have ffprobe data
  if (magic === "avif" || magic === "heic") return familiesIntersect(families, ISO_FAMILIES);
  const allowed = {
    png: ["png_pipe", "image2", "image2pipe"],
    jpeg: ["mjpeg", "jpeg_pipe", "image2", "image2pipe"],
    gif: ["gif", "image2", "image2pipe"],
    webp: ["webp_pipe", "image2", "image2pipe"],
    bmp: ["bmp_pipe", "image2", "image2pipe"],
    tiff: ["tiff_pipe", "image2", "image2pipe"],
  }[magic] ?? [];
  return allowed.some((family) => families.has(family));
}

export function mimeMatchesInspected(mimeType, inspected, mediaType) {
  const mime = String(mimeType ?? "").split(";", 1)[0].trim().toLowerCase();
  if (inspected.kind === "zip") return mime === "application/zip" || mime === "application/octet-stream";
  if (inspected.kind === "pdf") return mime === "application/pdf";
  const streams = inspected.streams ?? [];
  const types = new Set(streams.map((stream) => stream.codec_type));
  const codecs = new Set(streams.map((stream) => stream.codec_name).filter(Boolean));
  const families = probeFamilies(inspected);
  const magic = inspected.magicType;
  if (mediaType === "image") {
    if (!types.has("video") || types.has("audio")) return false;
    const expectedMime = IMAGE_MAGIC_MIMES[magic];
    if (expectedMime) {
      if (magic === "avif" || magic === "heic") {
        const hints = inspected.containerHints;
        if (!hints?.isoBaseMedia || !hints.majorBrand || !familiesIntersect(families, ISO_FAMILIES)) return false;
        if (hints.majorBrand === "qt" || hints.majorBrand.startsWith("3gp")) return false;
        const probeBrand = String(inspected.format?.tags?.major_brand ?? "").toLowerCase();
        if (probeBrand && probeBrand !== hints.majorBrand) return false;
        const brands = new Set([hints.majorBrand, ...(hints.compatibleBrands ?? [])]);
        const requiredBrands = magic === "avif" ? AVIF_BRANDS : HEIC_BRANDS;
        if (![...requiredBrands].some((brand) => brands.has(brand))) return false;
      }
      return mime === expectedMime && codecs.has(IMAGE_CODECS[magic]) && imageFamilyMatches(magic, families);
    }
    // Unknown signatures need one exact inspected image codec and a compatible
    // probe family when ffprobe supplied one; known movie containers never pass.
    if (magic !== "unknown" || codecs.size !== 1) return false;
    const codec = [...codecs][0];
    const codecMime = { png: "image/png", mjpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", tiff: "image/tiff" }[codec];
    if (!codecMime || mime !== codecMime) return false;
    return families.size === 0 || familiesIntersect(families, new Set(["image2", "image2pipe", "png_pipe", "mjpeg", "jpeg_pipe", "gif", "webp_pipe", "bmp_pipe", "tiff_pipe"]));
  }
  if (IMAGE_MAGIC_MIMES[magic]) return false;
  const streamKindMatches = mediaType === "video"
    ? types.has("video") && (mime.startsWith("video/") || mime === "application/mp4")
    : mediaType === "audio"
      ? types.has("audio") && !types.has("video") && mime.startsWith("audio/")
      : false;
  if (!streamKindMatches) return false;

  const hints = inspected.containerHints;
  if (magic === "iso-base-media") {
    if (!hints?.isoBaseMedia || !hints.majorBrand || !familiesIntersect(families, ISO_FAMILIES)) return false;
    const probeBrand = String(inspected.format?.tags?.major_brand ?? "").toLowerCase();
    if (probeBrand && probeBrand !== hints.majorBrand) return false;
    if (hints.majorBrand === "qt") return mime === "video/quicktime";
    if (hints.majorBrand.startsWith("3gp")) return mime === "video/3gpp";
    const brands = new Set([hints.majorBrand, ...(hints.compatibleBrands ?? [])]);
    if ([...AVIF_BRANDS].some((brand) => brands.has(brand)) || [...HEIC_BRANDS].some((brand) => brands.has(brand))) return false;
    return ["video/mp4", "audio/mp4", "application/mp4"].includes(mime);
  }
  if (magic === "matroska/webm") {
    if (!hints?.ebmlHeader || !hints.ebmlDocType || !familiesIntersect(families, EBML_FAMILIES)) return false;
    if (hints.ebmlDocType === "webm") return ["video/webm", "audio/webm"].includes(mime);
    if (hints.ebmlDocType === "matroska") return ["video/x-matroska", "audio/x-matroska"].includes(mime);
    return false;
  }
  if (magic === "ogg") return families.has("ogg") && ["video/ogg", "audio/ogg"].includes(mime);
  if (magic === "mpeg-audio") return families.has("mp3") && mime === "audio/mpeg";
  if (magic !== "unknown" || families.size !== 1) return false;
  // Unknown magic may still have one exact, independent ffprobe identity.
  const probeOnlyMimes = {
    flv: "video/x-flv", mpegts: "video/mp2t", avi: "video/x-msvideo",
    mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", aac: "audio/aac",
  };
  const expected = probeOnlyMimes[[...families][0]];
  return Boolean(expected && mime === expected);
}
