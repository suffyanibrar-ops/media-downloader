import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";

// Release engineering only. Nothing in the installed app fetches executables.
const toolDigests = {
  "linux-x64": ["yt-dlp_linux", "57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a",
    "e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99", "4f231a1960d83e403d08f7971e271707bec278a9ae18e21b8b5b03186668450d"],
  "win32-x64": ["yt-dlp.exe", "4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6",
    "04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00", "3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4"],
  "darwin-arm64": ["yt-dlp_macos", "1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619",
    "a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584", "bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64"],
  "darwin-x64": ["yt-dlp_macos", "1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619",
    "ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894", "fa3add0ce901f7241abe0dfc0155d958fc834aca3f8ce61f87cc712ae669c1e0"],
};
const target = `${process.platform}-${process.arch}`;
if (!Object.hasOwn(toolDigests, target)) throw new Error(`No reviewed tool bundle for ${target}`);
const [ytAsset, ytHash, ffmpegHash, ffprobeHash] = toolDigests[target];
const ext = process.platform === "win32" ? ".exe" : "";
const root = new URL("./tools/", import.meta.url);
await mkdir(root, { recursive: true });
for (const [name, remote, hash] of [
  ["yt-dlp", `https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/${ytAsset}`, ytHash],
  ["ffmpeg", `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-${target}`, ffmpegHash],
  ["ffprobe", `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffprobe-${target}`, ffprobeHash],
]) {
  const response = await fetch(remote, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${name} asset download failed: ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(buffer).digest("hex") !== hash) throw new Error(`${name} checksum mismatch`);
  await writeFile(new URL(name + ext, root), buffer, { mode: 0o755 });
}
