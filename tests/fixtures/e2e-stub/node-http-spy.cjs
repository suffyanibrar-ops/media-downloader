// Test-only Node HTTP boundary: observe built-in HTTP(S) and undici/fetch.
const { subscribe } = require("node:diagnostics_channel");
const { appendFileSync } = require("node:fs");

const trace = process.env.E2E_OWNER_TRACE;
const provider = /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com|google[^.]*\.com)$/i;
function record(method, authority) {
  if (!trace || !authority) return;
  const hostname = String(authority).replace(/:\d+$/, "").replace(/\.+$/, "");
  if (provider.test(hostname)) appendFileSync(trace, `${JSON.stringify([`NODE_${method}`, hostname])}\n`);
}
subscribe("http.client.request.start", ({ request }) => record(request.method, request.getHeader("host") ?? request.host));
subscribe("undici:request:create", ({ request }) => record(request.method, new URL(request.origin).hostname));
