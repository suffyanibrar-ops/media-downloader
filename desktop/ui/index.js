/* global medialift */
"use strict";
const byId = (id) => document.getElementById(id);
const text = (id, value) => { byId(id).textContent = value; };
const bytes = (n) => n === null ? null : `${(n / 1048576).toFixed(1)} MB`;
let view;
function render(data) {
  view = data;
  const active = ["starting", "downloading", "cancelling"].includes(data.status.phase);
  text("version", `v${data.version}`);
  text("setup", data.ready ? "Media tools installed · requests require approval here" : "Media tools missing. Reinstall MediaLift Desktop.");
  text("folder", data.destination);
  byId("choose").disabled = active;
  byId("approval").hidden = !(data.pending && !active);
  byId("approve").disabled = !data.ready;
  byId("approve").textContent = ["failed", "cancelled"].includes(data.status.phase) ? "Retry download" : "Approve download";
  byId("transfer").hidden = !active;
  byId("cancel").disabled = data.status.phase === "cancelling";
  const labels = { idle: "No request. Choose Download in MediaLift on the website.", approval: "Review and approve this YouTube request.",
    starting: "Contacting YouTube and preparing the download…", downloading: "Downloading media stream…",
    cancelling: "Stopping the download…", completed: "Download verified and saved.", failed: "Download failed.", cancelled: "Download cancelled." };
  text("state", labels[data.status.phase]);
  text("video", data.pending ? `YouTube video: ${data.pending}` : "");
  text("error", data.status.message ?? "");
  const p = data.status.progress;
  if (p?.total > 0 && p.bytes !== null) byId("progress").value = Math.min(p.bytes / p.total, 1);
  else byId("progress").removeAttribute("value");
  text("metrics", p ? [bytes(p.bytes), p.speed && `${bytes(p.speed)}/s`, p.eta && `${Math.ceil(p.eta)} s remaining for this stream`].filter(Boolean).join(" · ") : "");
  const list = byId("history");
  if (list.dataset.revision === (data.history[0]?.id ?? "none")) return;
  list.dataset.revision = data.history[0]?.id ?? "none";
  list.replaceChildren();
  for (const file of data.history) {
    const item = document.createElement("li");
    item.textContent = `${file.name} · ${bytes(file.size)} · ${file.path}`;
    const actions = document.createElement("div");
    actions.className = "actions";
    for (const [action, name] of [["open", "Open file"], ["reveal", "Show in folder"]]) {
      const button = document.createElement("button");
      button.textContent = name;
      button.onclick = () => invoke(action, file.id);
      actions.append(button);
    }
    item.append(actions);
    list.append(item);
  }
}
async function invoke(method, value) {
  try {
    const error = await medialift[method](value);
    if (typeof error === "string") text("error", error);
  } catch { text("error", "The desktop action did not complete. Please try again."); }
}
byId("choose").onclick = () => invoke("folder");
byId("approve").onclick = () => { if (view?.pending) void invoke("approve", byId("quality").value); };
byId("decline").onclick = () => invoke("decline");
byId("cancel").onclick = () => invoke("cancel");
medialift.state().then(render).catch(() => text("error", "MediaLift Desktop did not initialize."));
medialift.subscribe(render);
