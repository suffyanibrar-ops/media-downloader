"use strict";
const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
const { protocolVideo, saveMedia, checkTools } = require("./engine.cjs");

const page = path.join(__dirname, "ui", "index.html");
const pageUrl = pathToFileURL(page).href;
let window;
let controller;
let job;
let quitting = false;
let pending = null;
let destination;
let ready = false;
let history = [];
let status = { phase: "idle" };
const tools = app.isPackaged ? path.join(process.resourcesPath, "tools") : path.join(__dirname, "tools");

function snapshot() {
  return { version: app.getVersion(), ready, destination, pending, status, history };
}

function publish() {
  if (window && !window.isDestroyed()) window.webContents.send("medialift:state", snapshot());
}

function receive(raw) {
  const id = protocolVideo(raw);
  if (!id || controller || pending || quitting) return;
  pending = id;
  status = { phase: "approval" };
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }
  publish();
}

function receiveArgs(args) {
  for (const arg of args) if (protocolVideo(arg)) { receive(arg); break; }
}

function handle(name, callback) {
  ipcMain.handle(`medialift:${name}`, (event, value) => {
    const frame = event.senderFrame;
    if (!window || event.sender !== window.webContents || !frame || frame.parent !== null || frame.url !== pageUrl) {
      throw new Error("Untrusted desktop request.");
    }
    return callback(value);
  });
}

if (!app.requestSingleInstanceLock()) {
  quitting = true;
  app.quit();
} else {
  app.on("open-url", (event, url) => { event.preventDefault(); receive(url); });
  app.on("second-instance", (_event, args) => receiveArgs(args));
  receiveArgs(process.argv);
  app.whenReady().then(async () => {
    destination = app.getPath("downloads");
    ready = await checkTools(tools).then(() => true, () => false);
    if (app.isPackaged) app.setAsDefaultProtocolClient("medialift");
    window = new BrowserWindow({ width: 760, height: 730, minWidth: 460, minHeight: 570,
      title: "MediaLift Desktop", backgroundColor: "#101527", show: false,
      webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true,
        nodeIntegration: false, sandbox: true, webSecurity: true, devTools: !app.isPackaged },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.webContents.session.setPermissionCheckHandler(() => false);
    window.once("ready-to-show", () => window.show());
    handle("state", snapshot);
    handle("folder", async () => {
      if (controller) return snapshot();
      const result = await dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] });
      if (!result.canceled && !controller && result.filePaths.length === 1) destination = result.filePaths[0];
      publish();
      return snapshot();
    });
    handle("decline", () => {
      if (!controller) { pending = null; status = { phase: "idle" }; publish(); }
    });
    handle("approve", (quality) => {
      if (!ready || !pending || controller || quitting || !["best", "720p", "480p", "audio"].includes(quality)) return;
      const id = pending;
      const abort = new AbortController();
      controller = abort;
      status = { phase: "starting" };
      publish();
      let lastProgress = 0;
      job = saveMedia({ id, quality, destination, tools, runtime: process.execPath, signal: abort.signal,
        onProgress(progress) {
          if (abort.signal.aborted || Date.now() - lastProgress < 150) return;
          lastProgress = Date.now();
          status = { phase: "downloading", progress };
          publish();
        },
      }).then((file) => {
        history = [{ ...file, id: require("node:crypto").randomUUID() }, ...history].slice(0, 20);
        status = { phase: "completed" };
        pending = null;
      }).catch((error) => {
        status = { phase: abort.signal.aborted ? "cancelled" : "failed", message: error.code ?
          "The destination could not be written. Choose a writable folder and try again." : error.message };
      }).finally(() => { controller = null; job = null; publish(); });
    });
    handle("cancel", () => {
      if (controller) { status = { phase: "cancelling" }; controller.abort(); publish(); }
    });
    for (const action of ["open", "reveal"]) {
      handle(action, async (id) => {
        const file = history.find((entry) => entry.id === id);
        if (!file) return "That completed download is not in this session.";
        const stats = await fs.lstat(file.path).catch(() => null);
        if (!stats?.isFile() || stats.size !== file.size) return "The downloaded file has moved or changed.";
        if (action === "open") {
          const failed = await shell.openPath(file.path);
          return failed ? "The system could not open this file." : null;
        }
        shell.showItemInFolder(file.path);
        return null;
      });
    }
    await window.loadFile(page);
  }).catch(() => {
    dialog.showErrorBox("MediaLift Desktop", "The desktop window could not start. Reinstall the application and try again.");
    app.quit();
  });
  app.on("before-quit", (event) => {
    quitting = true;
    if (job) {
      event.preventDefault();
      controller?.abort();
      void job.finally(() => app.quit());
    }
  });
  app.on("window-all-closed", () => app.quit());
}
