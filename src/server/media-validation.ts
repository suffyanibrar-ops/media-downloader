import path from "node:path";

import { sanitizeDiagnostic } from "./diagnostics";
import { AppError, ErrorCode } from "./errors";
import type { FormatOption, MediaItem, MediaPayload } from "./jobs";

export type DownloadResult = {
  storedPath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  outputInfo: Record<string, unknown>;
  container: string;
};

export type EngineCapabilities = {
  engine: string;
  engineVersion: string | null;
  ejsVersion: string | null;
  ffmpeg: boolean;
  ffprobe: boolean;
  jsRuntime: string | null;
  maxHeight: number;
  maxDurationSeconds: number;
  maxFilesizeBytes: number;
  maxPlaylistItems: number;
  extraHostsEnabled: number;
  impersonation: boolean;
  platformExtractors: Record<
    string,
    { extractorKeys: string[]; available: boolean | null; resolvedKeys: string[] }
  > | null;
};

function invalid(detail: string): never {
  throw new AppError(ErrorCode.EXTRACTOR_FAILURE, {
    message: "The media engine returned an invalid result.",
    detail: detail.slice(0, 1000),
    retryable: true,
  });
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function text(
  value: unknown,
  label: string,
  maxLength: number,
  options: { required?: boolean; nullable?: boolean } = {},
): string | null {
  if (value === null && options.nullable) return null;
  if (value === undefined && !options.required) return null;
  if (typeof value !== "string") invalid(`${label} must be a string`);
  const cleaned = value.trim();
  if (options.required && !cleaned) invalid(`${label} must not be empty`);
  if (cleaned.length > maxLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(cleaned)) {
    invalid(`${label} is too long or contains control characters`);
  }
  return cleaned;
}

function number(
  value: unknown,
  label: string,
  options: { integer?: boolean; positive?: boolean; required?: boolean; nullable?: boolean } = {},
): number | null {
  if (value === null && options.nullable) return null;
  if (value === undefined && !options.required) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) invalid(`${label} must be a finite number`);
  if (options.integer && !Number.isSafeInteger(value)) invalid(`${label} must be a safe integer`);
  if (options.positive ? value <= 0 : value < 0) invalid(`${label} is out of range`);
  return value;
}

function boolean(value: unknown, label: string): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") invalid(`${label} must be boolean`);
  return value;
}

function mediaUrl(value: unknown, label: string, required = false): string | null {
  const candidate = text(value, label, 2048, { required, nullable: true });
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
      invalid(`${label} is not a credential-free HTTP(S) URL`);
    }
  } catch {
    invalid(`${label} is not a valid URL`);
  }
  return candidate;
}

const SELECTOR = /^[A-Za-z0-9_.+\[\]=<>!*:,/-]{1,160}$/;
const CONTAINER = /^[a-z0-9]{1,10}$/;
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const MIME_BY_CONTAINER: Record<string, ReadonlySet<string>> = {
  mp4: new Set(["video/mp4", "audio/mp4"]),
  m4v: new Set(["video/mp4"]),
  m4a: new Set(["audio/mp4"]),
  webm: new Set(["video/webm", "audio/webm"]),
  weba: new Set(["audio/webm"]),
  mkv: new Set(["video/x-matroska", "audio/x-matroska"]),
  mov: new Set(["video/quicktime"]),
  flv: new Set(["video/x-flv"]),
  "3gp": new Set(["video/3gpp"]),
  ts: new Set(["video/mp2t"]),
  avi: new Set(["video/x-msvideo"]),
  mp3: new Set(["audio/mpeg"]),
  opus: new Set(["audio/ogg"]),
  ogg: new Set(["audio/ogg", "video/ogg"]),
  wav: new Set(["audio/wav"]),
  flac: new Set(["audio/flac"]),
  aac: new Set(["audio/aac"]),
  jpg: new Set(["image/jpeg"]),
  jpeg: new Set(["image/jpeg"]),
  png: new Set(["image/png"]),
  webp: new Set(["image/webp"]),
  gif: new Set(["image/gif"]),
  avif: new Set(["image/avif"]),
  heic: new Set(["image/heic"]),
  bmp: new Set(["image/bmp"]),
  tiff: new Set(["image/tiff"]),
};

function formatOption(value: unknown, label: string, expectedItemIndex: number | null): FormatOption {
  const raw = object(value, label);
  const id = text(raw.id, `${label}.id`, 64, { required: true })!;
  const kind = text(raw.kind, `${label}.kind`, 16, { required: true })!;
  if (!['video', 'audio', 'image'].includes(kind)) invalid(`${label}.kind is unsupported`);
  const container = text(raw.container, `${label}.container`, 10, { required: true })!.toLowerCase();
  if (!CONTAINER.test(container)) invalid(`${label}.container is invalid`);
  const selector = text(raw.selector, `${label}.selector`, 160, { nullable: true });
  if (selector && !SELECTOR.test(selector)) invalid(`${label}.selector is invalid`);
  const itemIndex = number(raw.itemIndex, `${label}.itemIndex`, { integer: true, nullable: true });
  if (itemIndex !== null && (itemIndex < 0 || itemIndex > 99)) invalid(`${label}.itemIndex is out of range`);
  if (itemIndex !== expectedItemIndex) invalid(`${label}.itemIndex does not match its media item`);
  const labelKind = text(raw.labelKind, `${label}.labelKind`, 16, { nullable: true });
  if (labelKind && !['source', 'converted'].includes(labelKind)) invalid(`${label}.labelKind is invalid`);
  const convertTo = text(raw.convertTo, `${label}.convertTo`, 10, { nullable: true });

  return {
    id,
    label: text(raw.label, `${label}.label`, 300, { required: true })!,
    kind: kind as FormatOption["kind"],
    container,
    selector: selector ?? undefined,
    width: number(raw.width, `${label}.width`, { integer: true, positive: true, nullable: true }),
    height: number(raw.height, `${label}.height`, { integer: true, positive: true, nullable: true }),
    fps: number(raw.fps, `${label}.fps`, { positive: true, nullable: true }),
    codecs: text(raw.codecs, `${label}.codecs`, 160, { nullable: true }) ?? undefined,
    sizeBytes: number(raw.sizeBytes, `${label}.sizeBytes`, { integer: true, positive: true, nullable: true }),
    sizeIsEstimate: boolean(raw.sizeIsEstimate, `${label}.sizeIsEstimate`) ?? undefined,
    requiresMerge: boolean(raw.requiresMerge, `${label}.requiresMerge`) ?? undefined,
    requiresTranscode: boolean(raw.requiresTranscode, `${label}.requiresTranscode`) ?? undefined,
    convertTo: convertTo ?? undefined,
    note: text(raw.note, `${label}.note`, 500, { nullable: true }) ?? undefined,
    labelKind: labelKind as FormatOption["labelKind"] ?? undefined,
    itemIndex,
  };
}

/** Fail closed at the Python → TypeScript trust boundary and strip unknown keys. */
export function parseMediaPayload(value: unknown): MediaPayload {
  const raw = object(value, "media");
  const platform = text(raw.platform, "media.platform", 32, { required: true })!;
  const sourceUrl = mediaUrl(raw.sourceUrl, "media.sourceUrl", true)!;
  const formatsRaw = raw.formats;
  const itemsRaw = raw.items;
  if (!Array.isArray(formatsRaw) || formatsRaw.length > 32) invalid("media.formats must be a bounded array");
  if (!Array.isArray(itemsRaw) || itemsRaw.length > 100) invalid("media.items must be a bounded array");
  const kind = text(raw.kind, "media.kind", 16, { nullable: true });
  if (kind && !['video', 'audio', 'image', 'gallery'].includes(kind)) invalid("media.kind is unsupported");
  const isPlaylist = boolean(raw.isPlaylist, "media.isPlaylist");
  const seen = new Set<string>();
  const seenItems = new Set<number>();
  const formats = formatsRaw.map((option, index) => {
    const parsed = formatOption(option, `media.formats[${index}]`, null);
    if (seen.has(parsed.id)) invalid(`duplicate format id ${parsed.id}`);
    seen.add(parsed.id);
    return parsed;
  });
  const items: MediaItem[] = itemsRaw.map((value, index) => {
    const item = object(value, `media.items[${index}]`);
    const itemIndex = number(item.index, `media.items[${index}].index`, { integer: true, required: true })!;
    if (itemIndex < 0 || itemIndex > 99 || seenItems.has(itemIndex)) invalid("media item indexes must be unique and bounded");
    seenItems.add(itemIndex);
    const itemKind = text(item.kind, `media.items[${index}].kind`, 16, { required: true })!;
    if (!['video', 'audio', 'image'].includes(itemKind)) invalid("gallery item kind is unsupported");
    const itemFormats = item.formats;
    if (!Array.isArray(itemFormats) || itemFormats.length > 32) invalid("gallery formats must be a bounded array");
    const parsedFormats = itemFormats.map((option, optionIndex) => {
      const parsed = formatOption(option, `media.items[${index}].formats[${optionIndex}]`, itemIndex);
      if (seen.has(parsed.id)) invalid(`duplicate format id ${parsed.id}`);
      seen.add(parsed.id);
      return parsed;
    });
    return {
      index: itemIndex,
      kind: itemKind as MediaItem["kind"],
      title: text(item.title, `media.items[${index}].title`, 300, { required: true })!,
      creator: text(item.creator, `media.items[${index}].creator`, 120, { nullable: true }),
      durationSeconds: number(item.durationSeconds, `media.items[${index}].durationSeconds`, { positive: true, nullable: true }),
      thumbnailUrl: mediaUrl(item.thumbnailUrl, `media.items[${index}].thumbnailUrl`),
      entryUrl: mediaUrl(item.entryUrl, `media.items[${index}].entryUrl`),
      formats: parsedFormats,
    };
  });
  const itemCount = number(raw.itemCount, "media.itemCount", { integer: true, positive: true, nullable: true });
  const unavailableItemCount = number(raw.unavailableItemCount, "media.unavailableItemCount", {
    integer: true,
    nullable: true,
  });
  const isCollection = kind === "gallery" || isPlaylist === true;
  if (isCollection && itemCount !== null && itemCount < items.length) {
    invalid("media.itemCount is smaller than returned items");
  }
  if (unavailableItemCount !== null) {
    if (isCollection) {
      if (itemCount === null || unavailableItemCount !== itemCount - items.length) {
        invalid("media.unavailableItemCount is inconsistent with itemCount and returned items");
      }
    } else if (unavailableItemCount !== 0) {
      invalid("single media cannot report unavailable items");
    }
  }

  if (isCollection) {
    if (itemCount === null || unavailableItemCount === null || items.length === 0 || formats.length > 0) {
      invalid("collections require honest counts, returned items and no top-level formats");
    }
    if (kind === "gallery") {
      if (isPlaylist === true || items.some((item) => item.formats.length === 0)) {
        invalid("galleries require downloadable items and cannot also be playlists");
      }
    } else if (items.some((item) => !item.entryUrl || item.formats.length > 0)) {
      invalid("playlist items require an entry URL and no downloadable formats");
    }
  } else {
    if (!kind || kind === "gallery" || items.length > 0 || formats.length === 0 || itemCount !== 1) {
      invalid("single media requires a kind, one downloadable format list and no gallery items");
    }
  }

  return {
    platform,
    platformLabel: text(raw.platformLabel, "media.platformLabel", 80, { required: true })!,
    sourceUrl,
    resolvedUrl: mediaUrl(raw.resolvedUrl, "media.resolvedUrl") ?? undefined,
    webpageUrl: mediaUrl(raw.webpageUrl, "media.webpageUrl") ?? undefined,
    extractor: text(raw.extractor, "media.extractor", 60, { nullable: true }),
    urlKind: text(raw.urlKind, "media.urlKind", 32, { nullable: true }) ?? undefined,
    kind: (kind ?? undefined) as MediaPayload["kind"],
    isPlaylist: isPlaylist ?? undefined,
    itemCount: itemCount ?? undefined,
    unavailableItemCount: unavailableItemCount ?? undefined,
    title: text(raw.title, "media.title", 300, { required: true })!,
    description: text(raw.description, "media.description", 600, { nullable: true }),
    creator: text(raw.creator, "media.creator", 120, { nullable: true }),
    durationSeconds: number(raw.durationSeconds, "media.durationSeconds", { positive: true, nullable: true }),
    thumbnailUrl: mediaUrl(raw.thumbnailUrl, "media.thumbnailUrl"),
    formats,
    items,
  };
}

export function parseDownloadResult(value: unknown): DownloadResult {
  const raw = object(value, "download");
  const storedPath = text(raw.storedPath, "download.storedPath", 4096, { required: true })!;
  if (!path.isAbsolute(storedPath) || storedPath.includes("\0")) invalid("download.storedPath must be an absolute safe path");
  const sizeBytes = number(raw.sizeBytes, "download.sizeBytes", { integer: true, positive: true, required: true })!;
  const outputInfo = object(raw.outputInfo, "download.outputInfo");
  const safeText = (key: string, maxLength: number): string | null => {
    const value = text(outputInfo[key], `download.outputInfo.${key}`, maxLength, { nullable: true });
    return value === null ? null : sanitizeDiagnostic(value, maxLength);
  };
  // Do not persist arbitrary producer keys: outputInfo is stored in SQLite and
  // returned in the browser job DTO. Only known, bounded ffprobe metadata crosses
  // this trust boundary; signed URLs or unexpected diagnostic objects are dropped.
  const parsedOutputInfo: Record<string, unknown> = {
    verified: boolean(outputInfo.verified, "download.outputInfo.verified"),
    container: safeText("container", 120),
    durationSeconds: number(outputInfo.durationSeconds, "download.outputInfo.durationSeconds", {
      positive: true,
      nullable: true,
    }),
    sizeBytes: number(outputInfo.sizeBytes, "download.outputInfo.sizeBytes", {
      integer: true,
      positive: true,
      nullable: true,
    }),
    hasVideo: boolean(outputInfo.hasVideo, "download.outputInfo.hasVideo"),
    hasAudio: boolean(outputInfo.hasAudio, "download.outputInfo.hasAudio"),
    videoCodec: safeText("videoCodec", 80),
    audioCodec: safeText("audioCodec", 80),
    width: number(outputInfo.width, "download.outputInfo.width", {
      integer: true,
      positive: true,
      nullable: true,
    }),
    height: number(outputInfo.height, "download.outputInfo.height", {
      integer: true,
      positive: true,
      nullable: true,
    }),
    fps: number(outputInfo.fps, "download.outputInfo.fps", { positive: true, nullable: true }),
    bitrate: number(outputInfo.bitrate, "download.outputInfo.bitrate", {
      integer: true,
      nullable: true,
    }),
    note: safeText("note", 500),
  };
  const mimeType = text(raw.mimeType, "download.mimeType", 120, { required: true })!;
  if (!MIME.test(mimeType)) invalid("download.mimeType is invalid");
  const container = text(raw.container, "download.container", 10, { required: true })!.toLowerCase();
  if (!CONTAINER.test(container)) invalid("download.container is invalid");
  return {
    storedPath,
    fileName: text(raw.fileName, "download.fileName", 255, { required: true })!,
    mimeType,
    sizeBytes,
    outputInfo: parsedOutputInfo,
    container,
  };
}

export function assertDownloadConsistency(
  result: DownloadResult,
  actual: { sizeBytes: number; extension: string },
  kind: FormatOption["kind"],
): void {
  if (result.sizeBytes !== actual.sizeBytes) {
    invalid(`download size mismatch: envelope=${result.sizeBytes}, file=${actual.sizeBytes}`);
  }
  const probedSize = number(result.outputInfo.sizeBytes, "download.outputInfo.sizeBytes", {
    integer: true,
    positive: true,
    required: true,
  });
  if (probedSize !== actual.sizeBytes) {
    invalid(`probe size mismatch: probe=${probedSize}, file=${actual.sizeBytes}`);
  }
  if (result.outputInfo.verified !== true) invalid("download output was not verified by ffprobe");
  if (result.container !== actual.extension) {
    invalid(`container mismatch: envelope=${result.container}, file=${actual.extension}`);
  }
  const mimeType = result.mimeType.toLowerCase();
  const compatibleMimes = MIME_BY_CONTAINER[result.container];
  if (!compatibleMimes?.has(mimeType)) {
    invalid(`MIME ${result.mimeType} does not match container ${result.container}`);
  }
  if (!mimeType.startsWith(`${kind}/`)) {
    invalid(`MIME ${result.mimeType} does not match selected kind ${kind}`);
  }
  if (kind === "image") {
    const width = number(result.outputInfo.width, "download.outputInfo.width", { positive: true, nullable: true });
    const height = number(result.outputInfo.height, "download.outputInfo.height", { positive: true, nullable: true });
    if (!width || !height) invalid("verified image has no dimensions");
  } else if (kind === "video" && result.outputInfo.hasVideo !== true) {
    invalid("verified video has no video stream");
  } else if (kind === "audio" && result.outputInfo.hasAudio !== true) {
    invalid("verified audio has no audio stream");
  }
}

export function parseEngineCapabilities(value: unknown): EngineCapabilities {
  const raw = object(value, "capabilities");
  const platformValue = raw.platformExtractors;
  let platformExtractors: EngineCapabilities["platformExtractors"] = null;
  if (platformValue !== null && platformValue !== undefined) {
    const platforms = object(platformValue, "capabilities.platformExtractors");
    platformExtractors = {};
    for (const [key, value] of Object.entries(platforms).slice(0, 32)) {
      const platform = object(value, `capabilities.platformExtractors.${key}`);
      if (!Array.isArray(platform.extractorKeys) || !Array.isArray(platform.resolvedKeys)) {
        invalid("platform extractor keys must be arrays");
      }
      const available = platform.available;
      if (available !== null && typeof available !== "boolean") invalid("platform availability must be boolean or null");
      platformExtractors[key.slice(0, 32)] = {
        extractorKeys: platform.extractorKeys.slice(0, 32).map((key) => text(key, "extractor key", 80, { required: true })!),
        available: available ?? null,
        resolvedKeys: platform.resolvedKeys.slice(0, 32).map((key) => text(key, "resolved extractor key", 80, { required: true })!),
      };
    }
  }
  return {
    engine: text(raw.engine, "capabilities.engine", 40, { required: true })!,
    engineVersion: text(raw.engineVersion, "capabilities.engineVersion", 80, { nullable: true }),
    ejsVersion: text(raw.ejsVersion, "capabilities.ejsVersion", 80, { nullable: true }),
    ffmpeg: boolean(raw.ffmpeg, "capabilities.ffmpeg") ?? false,
    ffprobe: boolean(raw.ffprobe, "capabilities.ffprobe") ?? false,
    jsRuntime: text(raw.jsRuntime, "capabilities.jsRuntime", 20, { nullable: true }),
    maxHeight: number(raw.maxHeight, "capabilities.maxHeight", { integer: true, positive: true, required: true })!,
    maxDurationSeconds: number(raw.maxDurationSeconds, "capabilities.maxDurationSeconds", { integer: true, positive: true, required: true })!,
    maxFilesizeBytes: number(raw.maxFilesizeBytes, "capabilities.maxFilesizeBytes", { integer: true, positive: true, required: true })!,
    maxPlaylistItems: number(raw.maxPlaylistItems, "capabilities.maxPlaylistItems", { integer: true, positive: true, required: true })!,
    extraHostsEnabled: number(raw.extraHostsEnabled, "capabilities.extraHostsEnabled", { integer: true, required: true })!,
    impersonation: boolean(raw.impersonation, "capabilities.impersonation") ?? false,
    platformExtractors,
  };
}

export function hasReadyEngine(capabilities: EngineCapabilities | null): capabilities is EngineCapabilities {
  return Boolean(capabilities?.engineVersion && capabilities.ffmpeg && capabilities.ffprobe);
}
