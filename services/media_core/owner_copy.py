"""Opt-in delivery of separately hosted, public owner-authorized MP4 copies."""
from __future__ import annotations

import hashlib
import http.client
import re
import socket
from pathlib import Path
from urllib.parse import urlsplit

from .config import Settings
from .errors import ErrorCode, MediaError
from .urlguard import check_url, is_public_ip, public_addresses

OPTION_ID = "owner-copy-mp4"


def is_owner_copy(url: str, settings: Settings) -> bool:
    parts = urlsplit(url)
    if re.search(r"(?:^|\.)(?:youtube\.com|youtu\.be|googlevideo\.com|google[^.]*\.com)$", parts.hostname or ""):
        return False
    port = parts.port or 443
    authority = parts.hostname if port == 443 else f"{parts.hostname}:{port}"
    return authority in settings.owner_copy_hosts


def validate_owner_copy(url: str, settings: Settings) -> str:
    checked = check_url(url, resolve_dns=False, owner_authorities=settings.owner_copy_hosts)
    if not is_owner_copy(checked.url, settings):
        raise MediaError(ErrorCode.BLOCKED_HOST, detail="owner-copy host is not explicitly configured")
    parts = urlsplit(checked.url)
    if checked.scheme != "https" or parts.query or not parts.path.lower().endswith(".mp4"):
        raise MediaError(ErrorCode.INVALID_URL, message="Use a public HTTPS MP4 link from an approved media host, without a query string.")
    return checked.url


def _connect(host: str, timeout: int, port: int = 443) -> http.client.HTTPSConnection:
    # Connect to a checked numeric IP without a second name lookup, while
    # HTTPSConnection still verifies TLS and sends SNI for the approved host.
    addresses = public_addresses(host, port)
    connection = http.client.HTTPSConnection(host, port, timeout=timeout)

    def connect_public(_address, timeout, source_address):
        for address in addresses:
            try:
                if not is_public_ip(address):
                    raise MediaError(ErrorCode.BLOCKED_HOST, detail="non-public owner-copy connect address")
                family = socket.AF_INET6 if ":" in address else socket.AF_INET
                sock = socket.socket(family, socket.SOCK_STREAM)
                try:
                    sock.settimeout(timeout)
                    if source_address:
                        sock.bind(source_address)
                    sock.connect((address, port))
                    if not is_public_ip(sock.getpeername()[0]):
                        raise MediaError(ErrorCode.BLOCKED_HOST, detail="non-public owner-copy peer")
                    return sock
                except BaseException:
                    sock.close()
                    raise
            except OSError:
                continue
        raise OSError("could not connect to approved public address")

    connection._create_connection = connect_public
    return connection


def fetch_copy(url: str, settings: Settings, *, destination: Path | None = None, progress=None) -> int | tuple[int, str]:
    """HEAD advertises the source file; GET accepts only a complete bounded MP4 response."""
    parts = urlsplit(validate_owner_copy(url, settings))
    cap = min(settings.max_filesize_bytes, 512 * 1024 * 1024)
    try:
        with_connection = _connect(parts.hostname or "", settings.socket_timeout_seconds, parts.port or 443)
        try:
            with_connection.request("HEAD" if destination is None else "GET", parts.path, headers={
                "Accept": "video/mp4", "Accept-Encoding": "identity", "User-Agent": "MediaLift Owner Copy",
            })
            with with_connection.getresponse() as response:
                if response.status != 200:
                    raise MediaError(
                        ErrorCode.CONTENT_UNAVAILABLE,
                        message="The media host did not return a public file directly. Redirects and sign-in are not supported for owner copies.",
                        detail=f"owner-copy HTTP {response.status}",
                    )
                mime = (response.getheader("Content-Type") or "").split(";", 1)[0].strip().lower()
                encoding = (response.getheader("Content-Encoding") or "identity").strip().lower()
                length = response.getheader("Content-Length") or ""
                if (mime != "video/mp4" or encoding != "identity" or response.getheader("Transfer-Encoding")
                        or not re.fullmatch(r"[0-9]{1,12}", length) or int(length) == 0):
                    raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message="The media host must return a nonempty MP4 with its file size.")
                expected = int(length)
                if expected > cap:
                    raise MediaError(ErrorCode.FILE_TOO_LARGE, detail="owner-copy size exceeds transfer ceiling")
                if destination is None:
                    return expected
                written = 0
                digest = hashlib.sha256()
                with destination.open("xb") as output:
                    while written < expected:
                        chunk = response.read(min(64 * 1024, expected - written))
                        if not chunk:
                            raise MediaError(ErrorCode.EXTRACTOR_FAILURE, detail="owner-copy transfer ended before declared size", retryable=True)
                        output.write(chunk)
                        digest.update(chunk)
                        written += len(chunk)
                        if progress:
                            progress({"stage": "downloading", "percent": round(written * 100 / expected, 1),
                                      "downloadedBytes": written, "totalBytes": expected, "indeterminate": False})
                return written, digest.hexdigest()
        finally:
            with_connection.close()
    except (OSError, http.client.HTTPException) as exc:
        raise MediaError(ErrorCode.SERVICE_UNAVAILABLE, detail="owner-copy host or transfer unavailable", retryable=True) from exc
