"""Opt-in delivery of separately hosted, public owner-authorized MP4 copies."""
from __future__ import annotations

import http.client
import re
import socket
from pathlib import Path
from urllib.parse import urlsplit

from .config import Settings
from .errors import ErrorCode, MediaError
from .urlguard import check_url, public_addresses

OPTION_ID = "owner-copy-mp4"


def validate_owner_copy(url: str, settings: Settings) -> str:
    checked = check_url(url, resolve_dns=False)
    if checked.host not in settings.owner_copy_hosts:
        raise MediaError(ErrorCode.BLOCKED_HOST, detail="owner-copy host is not explicitly configured")
    parts = urlsplit(checked.url)
    if checked.scheme != "https" or parts.query or not parts.path.lower().endswith(".mp4"):
        raise MediaError(ErrorCode.INVALID_URL, message="Use a public HTTPS MP4 link from an approved media host, without a query string.")
    return checked.url


def _connect(host: str, timeout: int) -> http.client.HTTPSConnection:
    # Connect to a checked numeric IP without a second name lookup, while
    # HTTPSConnection still verifies TLS and sends SNI for the approved host.
    addresses = public_addresses(host, 443)
    connection = http.client.HTTPSConnection(host, 443, timeout=timeout)

    def connect_public(_address, timeout, source_address):
        for address in addresses:
            try:
                return socket.create_connection((address, 443), timeout, source_address)
            except OSError:
                continue
        raise OSError("could not connect to approved public address")

    connection._create_connection = connect_public
    return connection


def fetch_copy(url: str, settings: Settings, *, destination: Path | None = None, progress=None) -> int:
    """HEAD advertises the source file; GET accepts only a complete bounded MP4 response."""
    parts = urlsplit(validate_owner_copy(url, settings))
    cap = min(settings.max_filesize_bytes, 512 * 1024 * 1024)
    try:
        with_connection = _connect(parts.hostname or "", settings.socket_timeout_seconds)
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
                with destination.open("xb") as output:
                    while written < expected:
                        chunk = response.read(min(64 * 1024, expected - written))
                        if not chunk:
                            raise MediaError(ErrorCode.EXTRACTOR_FAILURE, detail="owner-copy transfer ended before declared size", retryable=True)
                        output.write(chunk)
                        written += len(chunk)
                        if progress:
                            progress({"stage": "downloading", "percent": round(written * 100 / expected, 1),
                                      "downloadedBytes": written, "totalBytes": expected, "indeterminate": False})
                return written
        finally:
            with_connection.close()
    except (OSError, http.client.HTTPException) as exc:
        raise MediaError(ErrorCode.SERVICE_UNAVAILABLE, detail="owner-copy host or transfer unavailable", retryable=True) from exc
