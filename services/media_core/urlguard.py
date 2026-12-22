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
    if resolve:
        public_addresses(host, port)


def public_addresses(host: str, port: int) -> list[str]:
    """Resolve once and reject the entire answer if any address is non-public."""
    assert_public_host(host, port, resolve=False)
    addresses = _resolve(host, port)
    for address in addresses:
        if not is_public_ip(address):
            raise MediaError(
                ErrorCode.BLOCKED_HOST,
                detail=f"host {host} resolved to non-public address {address}",
            )
    return addresses


def check_url(raw: str, *, resolve_dns: bool = True, owner_authorities: tuple[str, ...] = ()) -> CheckedUrl:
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
    if parts.username is not None or parts.password is not None:
        raise MediaError(ErrorCode.INVALID_URL, detail="credentials in url are not allowed")
    if not parts.hostname:
        raise MediaError(ErrorCode.INVALID_URL, detail="missing hostname")

    host = normalize_host(parts.hostname)
    try:
        port = parts.port
    except ValueError as exc:
        raise MediaError(ErrorCode.INVALID_URL, detail=f"invalid port: {exc}") from exc
    scheme_default_port = 443 if scheme == "https" else 80
    if port is not None and port != scheme_default_port and not (
        scheme == "https" and port > 0 and f"{host}:{port}" in owner_authorities
    ):
        raise MediaError(
            ErrorCode.BLOCKED_HOST,
            detail=f"port {port} is not the default for {scheme}",
        )

    # IP literals are always rejected; DNS resolution is optional so the caller can
    # check the host allowlist before any lookup happens.
    assert_public_host(host, port or scheme_default_port, resolve=resolve_dns)

    netloc = host if port is None else f"{host}:{port}"
    rebuilt = urlunsplit((scheme, netloc, parts.path or "/", parts.query, ""))
    return CheckedUrl(url=rebuilt, host=host, scheme=scheme)


def _request_redirect(url: str, timeout: float = 8.0) -> str | None:
    """Probe one hop with HEAD, then GET, using a fresh connection for each.

    A HEAD response without ``Location`` is not proof that GET will not redirect.
    Network and HTTP failures remain structured errors instead of being collapsed
    into a misleading "invalid URL" result.
    """
    parts = urlsplit(url)
    host = normalize_host(parts.hostname or "")
    connection_cls = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    target = parts.path or "/"
    if parts.query:
        target = f"{target}?{parts.query}"
    headers = {"User-Agent": "Mozilla/5.0 (compatible; MediaLiftLinkResolver/1.0)", "Accept": "*/*"}
    last_status: int | None = None
    last_failure: tuple[str, str] | None = None

    for method, extra in (("HEAD", {}), ("GET", {"Range": "bytes=0-0"})):
        connection = connection_cls(host, parts.port, timeout=timeout)
        response = None
        try:
            connection.request(method, target, headers={**headers, **extra})
            response = connection.getresponse()
            last_status = response.status
            last_failure = None
            location = response.getheader("location")
            if response.status in (301, 302, 303, 307, 308) and location:
                return location
            # Do not amplify definitive refusals or server/rate-limit failures.
            # HEAD 403/405 can still receive the normal public GET fallback.
            if response.status in (401, 404, 410, 429) or response.status >= 500:
                break
        except socket.timeout as exc:
            last_status = None
            last_failure = ("timeout", f"{method}: {type(exc).__name__}: {exc}")
        except (http.client.HTTPException, OSError) as exc:
            last_status = None
            last_failure = ("network", f"{method}: {type(exc).__name__}: {exc}")
        finally:
            if response is not None:
                response.close()
            connection.close()

    if last_failure is not None:
        kind, detail = last_failure
        if kind == "timeout":
            raise MediaError(
                ErrorCode.TIMEOUT,
                message="The short-link request took too long. Try again.",
                detail=detail[:1200],
                retryable=True,
            )
        raise MediaError(
            ErrorCode.SERVICE_UNAVAILABLE,
            message="We could not reach the short-link service. Try again shortly.",
            detail=detail[:1200],
            retryable=True,
        )

    status = last_status
    if status == 401:
        raise MediaError(
            ErrorCode.LOGIN_REQUIRED,
            message="This short link requires a signed-in session, which we do not collect or reuse.",
            detail="short-link HTTP 401",
        )
    if status == 403:
        raise MediaError(
            ErrorCode.CONTENT_UNAVAILABLE,
            message=(
                "The platform refused to resolve this short link from this server. "
                "Open it in your browser and use the full canonical URL instead."
            ),
            detail="short-link HTTP 403; no access-control bypass attempted",
        )
    if status in (404, 410):
        raise MediaError(
            ErrorCode.CONTENT_UNAVAILABLE,
            message="That short link is expired or no longer available.",
            detail=f"short-link HTTP {status}",
        )
    if status == 429:
        raise MediaError(ErrorCode.RATE_LIMITED, detail="short-link HTTP 429", retryable=True)
    if status is not None and status >= 400:
        raise MediaError(
            ErrorCode.SERVICE_UNAVAILABLE,
            message=f"The short-link service returned HTTP {status}. Try again shortly.",
            detail=f"short-link HTTP {status}",
            retryable=True,
        )
    return None


def resolve_redirects(
    url: str,
    *,
    is_allowed_host,
    max_hops: int = MAX_REDIRECT_HOPS,
    stop_when=None,
) -> str:
    """Follow redirects manually, revalidating host/scheme/DNS on every hop.

    The host allowlist is checked before every DNS lookup, including the initial
    URL and each redirect target. An optional ``stop_when`` predicate can return
    a validated redirect target without probing that target; it never bypasses
    the host allowlist or public-DNS check.
    """
    current = check_url(url, resolve_dns=False).url
    for _ in range(max_hops):
        if not is_allowed_host(urlsplit(current).hostname or ""):
            raise MediaError(ErrorCode.BLOCKED_HOST, detail=f"redirect host not allowlisted: {current}")
        current = check_url(current).url
        location = _request_redirect(current)
        if not location:
            return current
        checked = check_url(urljoin(current, location), resolve_dns=False)
        if not is_allowed_host(checked.host):
            raise MediaError(ErrorCode.BLOCKED_HOST, detail=f"redirect target not allowlisted: {checked.host}")
        current = checked.url
        if stop_when is not None and stop_when(current):
            # The target has passed structural and host-allowlist checks. Resolve
            # its DNS now, but do not send it another HTTP request unnecessarily.
            return check_url(current).url
    raise MediaError(ErrorCode.INVALID_URL, message="That short link redirects too many times.", detail="redirect loop")
