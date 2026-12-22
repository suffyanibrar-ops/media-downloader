/** Exact, normalized operator-configured HTTPS authorities, never provider hosts. */
export function ownerCopyAuthorities(): string[] {
  const authorities = (process.env.MEDIA_OWNER_COPY_HOSTS ?? "").split(",").flatMap((entry) => {
    const parts = /^([a-z0-9.-]+)(?::([1-9]\d{0,4}))?$/.exec(entry.trim().toLowerCase());
    if (!parts) return [];
    const host = parts[1].replace(/\.+$/, "");
    const port = Number(parts[2] ?? 443);
    if (!host.includes(".") || host.startsWith(".") || host.includes("..") || port > 65535 ||
        /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com|google[^.]*\.com)$/.test(host)) return [];
    return [port === 443 ? host : `${host}:${port}`];
  });
  return [...new Set(authorities)];
}
