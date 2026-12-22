"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { protocolVideo, videoUrl, downloadArgs, parseProgress, checkTools, checkCandidate, execute, saveMedia } = require("./engine.cjs");

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "medialift-desktop-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("protocol admits only one exact canonical YouTube video ID", () => {
  assert.equal(protocolVideo("medialift://download/orTONwA-PuI"), "orTONwA-PuI");
  for (const value of ["medialift://download/orTONwA-PuI?path=/etc/passwd", "medialift://download/../orTONwA-PuI",
    "medialift://evil/orTONwA-PuI", "medialift://download/AAAAAAAAAA%3B", "https://youtube.com", null]) {
    assert.equal(protocolVideo(value), null);
  }
});

test("downloads are argv-only; URLs and quality cannot smuggle options or paths", () => {
  assert.throws(() => videoUrl(";whoami"));
  assert.throws(() => downloadArgs("orTONwA-PuI", "__proto__", "/tmp", "/tools"));
  const args = downloadArgs("orTONwA-PuI", "audio", "/path with spaces", "/tools", "/runtime path");
  assert.deepEqual(args.slice(-2), ["--", "https://www.youtube.com/watch?v=orTONwA-PuI"]);
  for (const flag of ["--ignore-config", "--no-plugin-dirs", "--no-remote-components", "--no-playlist"]) assert.ok(args.includes(flag));
  assert.ok(args.includes("node:/runtime path"));
});

test("progress parser does not invent percent, ETA or totals", () => {
  assert.equal(parseProgress("ML_PROGRESS:not-json"), null);
  assert.deepEqual(parseProgress('ML_PROGRESS:{"bytes":160,"total":null,"speed":"5","eta":-1}'),
    { bytes: 160, total: null, speed: null, eta: null });
});

test("missing tools and unsafe or zero-byte final paths fail closed", async (t) => {
  const dir = await temp(t);
  await assert.rejects(checkTools(dir), { code: "ENOENT" });
  await assert.rejects(checkCandidate(dir, path.join(dir, "..", "foreign.mp4")));
  const empty = path.join(dir, "empty.mp4");
  await fs.writeFile(empty, "");
  await assert.rejects(checkCandidate(dir, empty));
  const good = path.join(dir, "video.webm");
  await fs.writeFile(good, "candidate");
  assert.equal((await checkCandidate(dir, good)).size, 9);
  if (process.platform !== "win32") {
    const alias = path.join(dir, "alias.mp4");
    await fs.symlink(good, alias);
    await assert.rejects(checkCandidate(dir, alias));
  }
});

test("subprocess failures redact stderr and cancellation terminates work", async () => {
  await assert.rejects(execute(process.execPath, ["-e", 'console.error("private-secret"); process.exit(1)']),
    (error) => !error.message.includes("private-secret"));
  const abort = new AbortController();
  const child = execute(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { signal: abort.signal });
  abort.abort();
  await assert.rejects(child, /Download cancelled/);
});

test("publishes only a probed result, preserves existing files and cleans the attempt", { skip: process.platform === "win32" }, async (t) => {
  const dir = await temp(t);
  const tools = path.join(dir, "tools");
  const output = path.join(dir, "library");
  await fs.mkdir(tools);
  await fs.mkdir(output);
  const shim = async (name, js) => fs.writeFile(path.join(tools, name), `#!${process.execPath}\n${js}`, { mode: 0o755 });
  await shim("ffmpeg", "");
  await shim("ffprobe", 'console.log("video");');
  await shim("yt-dlp", `
    const args=process.argv.slice(2);
    const output=require('path').join(require('path').dirname(args[args.indexOf('--output') + 1]), 'asset.mp4');
    require('fs').writeFileSync(output, 'known codec fixture substitute');
    console.log('ML_PROGRESS:{"bytes":4,"total":20}');
    console.log('ML_FILE:'+JSON.stringify(output));
  `);
  await fs.writeFile(path.join(output, "asset.mp4"), "existing");
  const events = [];
  const input = { id: "orTONwA-PuI", quality: "best", destination: output, tools, onProgress: (event) => events.push(event) };
  const file = await saveMedia(input);
  assert.equal(file.name, "asset (1).mp4");
  assert.equal(await fs.readFile(file.path, "utf8"), "known codec fixture substitute");
  assert.equal(await fs.readFile(path.join(output, "asset.mp4"), "utf8"), "existing");
  assert.equal(events[0].bytes, 4);
  await shim("ffprobe", 'console.log("audio");');
  await assert.rejects(saveMedia(input), /expected media stream/);
  assert.deepEqual((await fs.readdir(output)).sort(), ["asset (1).mp4", "asset.mp4"]);
});
