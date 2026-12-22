"use strict";
const path = require("node:path");
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { spawn } = require("node:child_process");

const VIDEO = /^[A-Za-z0-9_-]{11}$/;
const PRESETS = Object.freeze({
  best: "bv*+ba/b",
  "720p": "bv*[height<=720]+ba/b[height<=720]",
  "480p": "bv*[height<=480]+ba/b[height<=480]",
  audio: "ba",
});

function videoUrl(id) {
  if (typeof id !== "string" || id.length !== 11 || !VIDEO.test(id)) throw new Error("Use a single YouTube video or Shorts link.");
  return `https://www.youtube.com/watch?v=${id}`;
}

function protocolVideo(raw) {
  if (typeof raw !== "string" || raw.length !== "medialift://download/".length + 11) return null;
  return /^medialift:\/\/download\/([A-Za-z0-9_-]{11})$/.exec(raw)?.[1] ?? null;
}

function downloadArgs(id, quality, dir, tools, runtime) {
  if (!Object.hasOwn(PRESETS, quality)) throw new Error("Unknown quality option.");
  const args = ["--ignore-config", "--no-plugin-dirs", "--no-remote-components", "--no-playlist",
    "--no-cache-dir", "--socket-timeout", "20", "--retries", "1", "--fragment-retries", "1",
    "--ffmpeg-location", tools, "--format", PRESETS[quality], "--no-simulate", "--newline", "--progress",
    "--print", "after_move:ML_FILE:%(filepath)j",
    "--progress-template", 'download:ML_PROGRESS:{"bytes":%(progress.downloaded_bytes)j,"total":%(progress.total_bytes)j,"speed":%(progress.speed)j,"eta":%(progress.eta)j}',
    "--restrict-filenames", "--output", path.join(dir, "%(title).80B-%(id)s.%(ext)s")];
  if (runtime) args.push("--no-js-runtimes", "--js-runtimes", `node:${runtime}`);
  return [...args, "--", videoUrl(id)];
}

function parseProgress(line) {
  if (!line.startsWith("ML_PROGRESS:") || line.length > 512) return null;
  try {
    const value = JSON.parse(line.slice(12));
    return Object.fromEntries(["bytes", "total", "speed", "eta"].map((key) => [key,
      typeof value[key] === "number" && Number.isFinite(value[key]) && value[key] >= 0 ? value[key] : null]));
  } catch { return null; }
}

function stopProcess(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") {
      const killer = spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
        ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, shell: false, stdio: "ignore" });
      killer.once("error", () => child.kill());
      killer.once("exit", (code) => { if (code !== 0) child.kill(); });
    } else process.kill(-child.pid, "SIGKILL");
  } catch { child.kill(); }
}

function execute(binary, args, { signal, onLine = () => {}, timeout = 20 * 60_000, runtime = false } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Download cancelled."));
    const env = {};
    for (const key of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LANG"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    if (runtime) env.ELECTRON_RUN_AS_NODE = "1";
    const child = spawn(binary, args, { shell: false, windowsHide: true, detached: process.platform !== "win32", env,
      stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let errorText = "";
    let expired = false;
    const abort = () => stopProcess(child);
    const timer = setTimeout(() => { expired = true; abort(); }, timeout);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      let idx;
      while ((idx = output.indexOf("\n")) !== -1) {
        if (idx < 8192) onLine(output.slice(0, idx).trim());
        output = output.slice(idx + 1);
      }
      if (output.length > 8192) output = "";
    });
    child.stderr.on("data", (chunk) => { errorText = (errorText + chunk.toString()).slice(-4096); });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    child.once("error", () => { cleanup(); reject(new Error("A bundled media tool could not start. Reinstall MediaLift Desktop.")); });
    child.once("close", (code) => {
      cleanup();
      if (output && !expired && !signal?.aborted) onLine(output.trim());
      if (signal?.aborted) reject(new Error("Download cancelled."));
      else if (expired) reject(new Error("The media operation timed out."));
      else if (code !== 0) {
        const blocked = /not a bot|sign in|login required|authentication|verification/i.test(errorText);
        reject(new Error(blocked ? "YouTube requires verification or sign-in. MediaLift cannot download that video." :
          "The media tool could not complete this request. Check the link, connection, selected quality and available disk space."));
      } else resolve();
    });
  });
}

function binaries(tools, platform = process.platform) {
  const ext = platform === "win32" ? ".exe" : "";
  return Object.fromEntries(["yt-dlp", "ffmpeg", "ffprobe"].map((name) => [name, path.join(tools, name + ext)]));
}

async function checkTools(tools) {
  for (const file of Object.values(binaries(tools))) await fs.access(file, constants.X_OK);
}

async function checkCandidate(dir, file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || path.dirname(file) !== dir ||
      !/\.(?:mp4|webm|mkv|m4a|opus|ogg|mp3|mov|aac|flac|wav)$/i.test(file)) throw new Error("The final media file was not found.");
  const stats = await fs.lstat(file);
  if (!stats.isFile() || stats.size <= 0) throw new Error("The final media file is empty or invalid.");
  return stats;
}

async function saveMedia({ id, quality, destination, tools, runtime, signal, onProgress = () => {} }) {
  await checkTools(tools).catch(() => { throw new Error("Bundled media tools are missing. Reinstall MediaLift Desktop."); });
  const root = await fs.realpath(destination);
  const dir = await fs.mkdtemp(path.join(root, ".medialift-"));
  const bin = binaries(tools);
  let final;
  let count = 0;
  try {
    await execute(bin["yt-dlp"], downloadArgs(id, quality, dir, tools, runtime), {
      signal, runtime: Boolean(runtime), onLine(line) {
        const progress = parseProgress(line);
        if (progress) onProgress(progress);
        if (line.startsWith("ML_FILE:")) {
          count++;
          try { final = JSON.parse(line.slice(8)); } catch { final = undefined; }
        }
      },
    });
    if (count !== 1) throw new Error("The download did not produce exactly one finalized media file.");
    const stats = await checkCandidate(dir, final);
    const streams = new Set();
    await execute(bin.ffprobe, ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,mp3,aac,flac,wav", "-show_entries", "stream=codec_type", "-of", "csv=p=0", final], {
      signal, timeout: 30_000, onLine: (line) => streams.add(line),
    });
    if (!streams.has(quality === "audio" ? "audio" : "video")) throw new Error("The saved file did not contain the expected media stream.");
    if (signal?.aborted) throw new Error("Download cancelled.");
    const { name, ext } = path.parse(final);
    for (let n = 0; n < 100; n++) {
      const target = path.join(root, `${name}${n ? ` (${n})` : ""}${ext}`);
      try {
        await fs.copyFile(final, target, constants.COPYFILE_EXCL);
        if (signal?.aborted) {
          await fs.unlink(target);
          throw new Error("Download cancelled.");
        }
        return { path: target, name: path.basename(target), size: stats.size };
      } catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    throw new Error("Too many files with the same name. Choose a different folder.");
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { videoUrl, protocolVideo, downloadArgs, parseProgress, checkTools, checkCandidate, saveMedia, execute };
