"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const call = (name) => (payload) => ipcRenderer.invoke(`medialift:${name}`, payload);
contextBridge.exposeInMainWorld("medialift", Object.freeze({
  state: call("state"), folder: call("folder"), approve: call("approve"), decline: call("decline"),
  cancel: call("cancel"), open: call("open"), reveal: call("reveal"),
  subscribe(fn) {
    ipcRenderer.on("medialift:state", (_event, data) => fn(data));
  },
}));
