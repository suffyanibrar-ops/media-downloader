"""Controlled HTTP transport for the real Python paths in the browser test."""
from __future__ import annotations

import http.client
import io
import json
import os
from pathlib import Path
import socket
import sys
from urllib.parse import urlsplit

from . import __path__ as package_path

ROOT = Path(__file__).resolve().parents[4]
package_path.append(str(ROOT / "services" / "media_core"))

HOST = "media.example.com"
REFUSED_URL = "https://www.youtube.com/watch?v=orTONwA-PuI"
SOURCE_URL = f"https://{HOST}/video.mp4"
FIXTURE = ROOT / "tests" / "fixtures" / "media" / "video.mp4"


def configure() -> None:
    stub_root = Path(__file__).resolve().parents[1]
    sys.path[:] = [entry for entry in sys.path if Path(entry).resolve() != stub_root]
    from yt_dlp import YoutubeDL
    from yt_dlp.utils import DownloadError
    from . import urlguard

    trace = Path(os.environ["MEDIA_STORAGE_DIR"]).parent / "owner-copy-transport.jsonl"

    def record(method, host):
        with trace.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps([method, host]) + "\n")

    def resolve(host, port):
        if host == HOST and port == 443:
            return ["93.184.216.34"]
        if host == "www.youtube.com" and port == 443:
            return ["142.250.72.14"]
        record("UNEXPECTED_DNS", host)
        raise AssertionError("unexpected controlled DNS lookup")

    class Response(io.BytesIO):
        status = 200

        def getheader(self, name):
            return {"Content-Type": "video/mp4", "Content-Length": str(FIXTURE.stat().st_size)}.get(name)

    def request(connection, method, path, **_kwargs):
        record(method, connection.host)
        if (connection.host, path) == ("www.youtube.com", "/watch?v=orTONwA-PuI"):
            raise DownloadError("Sign in to confirm you're not a bot")
        assert (connection.host, path) == (HOST, "/video.mp4")

    def youtube_request(_ydl, url, **_kwargs):
        parsed = urlsplit(url)
        http.client.HTTPSConnection(parsed.hostname).request("GET", f"{parsed.path}?{parsed.query}")
        raise AssertionError("expected controlled refusal")

    def deny(sock, address):
        record("UNEXPECTED_SOCKET", str(address))
        raise AssertionError("unexpected socket connection in controlled transport")

    urlguard._resolve = resolve
    http.client.HTTPConnection.request = request
    http.client.HTTPConnection.getresponse = lambda _connection: Response(FIXTURE.read_bytes())
    YoutubeDL.extract_info = youtube_request
    socket.socket.connect = deny
    socket.socket.connect_ex = deny
