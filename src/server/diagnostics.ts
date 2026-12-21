/** Redact provider credentials and signed URLs before diagnostics are stored/logged. */
const URL_PATTERN = /https?:\/\/[^\s"'<>]+/gi;
const FACEBOOK_AUTH_URL_PATTERN =
  /^https?:\/\/(?:[a-z0-9-]+\.)*facebook\.com\/(login(?:\.php)?|checkpoint|authwall)(?:[/?]|$)/i;
const SENSITIVE_LINE_PATTERN =
  /\b(cookie|set-cookie|authorization|proxy-authorization|x-api-key)(["']?\s*[:=]\s*["']?)[^\r\n]*/gi;
const SENSITIVE_VALUE_PATTERN =
  /\b(po_?token|access_token|refresh_token|visitor_?data|signature|sig|pot|session|token)(["']?\s*[:=]\s*["']?)[^\s,;}"']+/gi;
const LONG_TOKEN_PATTERN = /[A-Za-z0-9_=-]{40,}/g;
const CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function redactUrl(value: string): string {
  const auth = FACEBOOK_AUTH_URL_PATTERN.exec(value);
  return auth ? `https://facebook.com/${auth[1].toLowerCase()}/` : "<redacted-url>";
}

export function sanitizeDiagnostic(value: unknown, limit = 4000): string {
  const text = String(value ?? "");
  return text
    .replace(URL_PATTERN, redactUrl)
    .replace(SENSITIVE_LINE_PATTERN, (_match, key: string, separator: string) => `${key}${separator}<redacted>`)
    .replace(SENSITIVE_VALUE_PATTERN, (_match, key: string, separator: string) => `${key}${separator}<redacted>`)
    .replace(LONG_TOKEN_PATTERN, "<redacted-token>")
    .replace(CONTROL_PATTERN, "")
    .slice(0, Math.max(0, limit));
}
