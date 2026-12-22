import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const ext = process.platform === "win32" ? ".exe" : "";
for (const [name, flag] of [["yt-dlp", "--version"], ["ffmpeg", "-version"], ["ffprobe", "-version"]]) {
  const output = execFileSync(fileURLToPath(new URL(`./tools/${name}${ext}`, import.meta.url)), [flag], { encoding: "utf8", timeout: 15000 });
  console.log(`${name}: ${output.split("\n")[0]}`);
}
