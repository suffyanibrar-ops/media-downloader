"""URL validation and SSRF prevention.

Every URL that enters the system (user input, redirect hops, env-configured
extra hosts) is checked here:

* only http/https, never other schemes
* credentials (user:pass@) rejected
* IP literals rejected outright
* strict host allowlist supplied by `platforms`
* port allowlist: only the scheme defaults (443/80)
* DNS answers must be globally routable public addresses (no loopback,
  link-local, private, CGNAT, multicast, reserved, unspecified)
* redirect chains are followed manually, re-validating every hop
"""
from __future__ import annotations

import http.client
import ipaddress
import socket
from dataclasses import dataclass
from urllib.parse import urljoin, urlsplit, urlunsplit

from .errors import ErrorCode, MediaError

ALLOWED_SCHEMES = {"http", "https"}
ALLOWED_PORTS = {None, 80, 443}
MAX_URL_LENGTH = 2048
MAX_REDIRECT_HOPS = 5
_SPECIAL_USE_NETS = [
    ipaddress.ip_network("100.64.0.0/10"),  # CGNAT
    ipaddress.ip_network("192.0.0.0/24"),
    ipaddress.ip_network("198.18.0.0/15"),
    ipaddress.ip_network("64:ff9b::/96"),
]


@dataclass(frozen=True)
class CheckedUrl:
    url: str
    host: str
    scheme: str


def normalize_host(raw_host: str) -> str:
    host = raw_host.strip().lower().rstrip(".")
    if not host:
        raise MediaError(ErrorCode.INVALID_URL, detail="empty host")
    if ".." in host or host.startswith(".") or "/" in host or "\\" in host:
        raise MediaError(ErrorCode.INVALID_URL, detail="malformed host")
    try:
        host = host.encode("idna").decode("ascii")
    except UnicodeError as exc:  # pragma: no cover - defensive
        raise MediaError(ErrorCode.INVALID_URL, detail=f"idna failure: {exc}") from exc
    if len(host) > 253:
        raise MediaError(ErrorCode.INVALID_URL, detail="host too long")
    return host


def is_public_ip(value: str) -> bool:
    try:
        ip = ipaddress.ip_address(value)
    except ValueError:
        return False
    if (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or not ip.is_global
    ):
        return False
    return not any(ip in net for net in _SPECIAL_USE_NETS)


def _resolve(host: str, port: int) -> list[str]:
    try:
        infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise MediaError(
            ErrorCode.INVALID_URL,
            message="We could not resolve that address. Check the link and try again.",
            detail=f"dns failure for {host}: {exc}",
        ) from exc
    except OSError as exc:
        raise MediaError(ErrorCode.INVALID_URL, detail=f"dns error for {host}: {exc}") from exc
    addresses: list[str] = []
    for info in infos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        address = str(sockaddr[0])
        if address not in addresses:
            addresses.append(address)
    if not addresses:
        raise MediaError(ErrorCode.INVALID_URL, detail=f"no addresses for {host}")
    return addresses


def assert_public_host(host: str, port: int, *, resolve: bool = True) -> None:
    """Reject hosts that resolve to any non-public address (SSRF guard)."""
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        raise MediaError(ErrorCode.BLOCKED_HOST, detail=f"ip literal rejected: {host}")
    if not resolve:
        return
    for address in _resolve(host, port):
        if not is_public_ip(address):
            raise MediaError(
                ErrorCode.BLOCKED_HOST,
                detail=f"host {host} resolved to non-public address {address}",
            )


def check_url(raw: str, *, resolve_dns: bool = True) -> CheckedUrl:
    """Structural validation of a single URL. Does not consult the allowlist."""
    if not isinstance(raw, str):
        raise MediaError(ErrorCode.INVALID_URL, detail="url is not a string")
    candidate = raw.strip()
    if not candidate:
        raise MediaError(ErrorCode.INVALID_URL, detail="empty url")
    if len(candidate) > MAX_URL_LENGTH:
        raise MediaError(ErrorCode.INVALID_URL, detail="url too long")
    if any(ord(ch) < 0x20 or ch == "\x7f" for ch in candidate):
        raise MediaError(ErrorCode.INVALID_URL, detail="control characters in url")

    # Convenience: allow a bare "youtube.com/watch?v=..." paste.
    if "://" not in candidate and "." in candidate and candidate.lower().startswith(("www.", "m.", "youtu.be/", "pin.it/")) or (
        "://" not in candidate and "." in candidate.split("/")[0] and " " not in candidate
    ):
        candidate = f"https://{candidate}"

    parts = urlsplit(candidate)
    scheme = (parts.scheme or "").lower()
    if scheme not in ALLOWED_SCHEMES:
        raise MediaError(
            ErrorCode.INVALID_URL,
            message="Only http and https links are supported.",
            detail=f"rejected scheme: {scheme or 'none'}",
        )
    if parts.username or parts.password:
        raise MediaError(ErrorCode.INVALID_URL, detail="credentials in url are not allowed")
    if not parts.hostname:
        raise MediaError(ErrorCode.INVALID_URL, detail="missing hostname")

    host = normalize_host(parts.hostname)
    try:
        port = parts.port
    except ValueError as exc:
        raise MediaError(ErrorCode.INVALID_URL, detail=f"invalid port: {exc}") from exc
    if port not in ALLOWED_PORTS:
        raise MediaError(ErrorCode.BLOCKED_HOST, detail=f"port not allowed: {port}")

    # IP literals are always rejected; DNS resolution is optional so the caller can
    # check the host allowlist before any lookup happens.
    assert_public_host(host, port or (443 if scheme == "https" else 80), resolve=resolve_dns)

    netloc = host if port is None else f"{host}:{port}"
    rebuilt = urlunsplit((scheme, netloc, parts.path or "/", parts.query, ""))
    return CheckedUrl(url=rebuilt, host=host, scheme=scheme)


def _request_redirect(url: str, timeout: float = 8.0) -> str | None:
    """Single hop redirect probe. Returns the Location header, if any."""
    parts = urlsplit(url)
    host = normalize_host(parts.hostname or "")
    connection_cls = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    connection = connection_cls(host, parts.port, timeout=timeout)
    target = parts.path or "/"
    if parts.query:
        target = f"{target}?{parts.query}"
    headers = {"User-Agent": "Mozilla/5.0 (compatible; MediaLiftLinkResolver/1.0)", "Accept": "*/*"}
    try:
        for method, extra in (("HEAD", {}), ("GET", {"Range": "bytes=0-0"})):
            try:
                connection.request(method, target, headers={**headers, **extra})
                response = connection.getresponse()
                location = response.getheader("location")
                response.read(0)
                if response.status in (301, 302, 303, 307, 308) and location:
                    return location
                return None
            except (http.client.HTTPException, OSError):
                continue
        return None
    finally:
        connection.close()


def resolve_redirects(url: str, *, is_allowed_host, max_hops: int = MAX_REDIRECT_HOPS) -> str:
    """Follow redirects manually, revalidating host/scheme/DNS on every hop."""
    current = check_url(url).url
    for _ in range(max_hops):
        if not is_allowed_host(urlsplit(current).hostname or ""):
            raise MediaError(ErrorCode.BLOCKED_HOST, detail=f"redirect host not allowlisted: {current}")
        location = _request_redirect(current)
        if not location:
            return current
        next_url = urljoin(current, location)
        checked = check_url(next_url)
        if not is_allowed_host(checked.host):
            raise MediaError(ErrorCode.BLOCKED_HOST, detail=f"redirect target not allowlisted: {checked.host}")
        current = checked.url
    raise MediaError(ErrorCode.INVALID_URL, message="That short link redirects too many times.", detail="redirect loop")
