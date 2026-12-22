from __future__ import annotations

import dataclasses
import hashlib
import http.client
import io
import socket
import subprocess
from pathlib import Path

import pytest

from media_core import owner_copy, urlguard
from media_core.errors import ErrorCode, MediaError
from media_core.pipeline import download_media, extract_media
from media_core.platforms import normalize_url

URL = "https://media.example.com/video.mp4"
FIXTURE = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "media" / "video.mp4"


class Response(io.BytesIO):
    def __init__(self, body, status=200, mime="video/mp4", size=None):
        super().__init__(body)
        self.status = status
        self.headers = {"Content-Type": mime, "Content-Length": str(len(body) if size is None else size)}

    def getheader(self, key):
        return self.headers.get(key)


def stub_connection(monkeypatch, body, **response_options):
    requests = []

    class Connection:
        def request(self, method, path, headers):
            requests.append((method, path, headers))

        def getresponse(self):
            return Response(body, **response_options)

        def close(self):
            pass

    def connect(host, timeout, port):
        assert (host, port) == ("media.example.com", 443)
        return Connection()

    monkeypatch.setattr(owner_copy, "_connect", connect)
    return requests


def test_owner_host_is_exact_public_https_without_credentials_or_queries(settings):
    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com",), extra_hosts=())
    assert normalize_url(URL, approved).url == URL
    for url in ("https://sub.media.example.com/a.mp4", "https://evil.com/a.mp4",
                "http://media.example.com/a.mp4", URL + "?signed=secret", "https://user:pass@media.example.com/a.mp4",
                "https://media.example.com/playlist.m3u8"):
        with pytest.raises(MediaError):
            normalize_url(url, approved)
    assert normalize_url("https://youtu.be/orTONwA-PuI", approved).platform.value == "youtube"


def test_owner_copy_rejects_mixed_public_and_private_dns_before_connecting(settings, monkeypatch):
    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com",))
    monkeypatch.setattr(urlguard, "_resolve", lambda *_: ["93.184.216.34", "127.0.0.1"])
    with pytest.raises(MediaError) as failure:
        owner_copy.fetch_copy(URL, approved)
    assert failure.value.code == ErrorCode.BLOCKED_HOST


@pytest.mark.parametrize("options", [{"status": 302}, {"status": 403}, {"mime": "text/html"}, {"size": 0}, {"size": 1 << 32}])
def test_head_refuses_redirects_errors_and_unusable_media(settings, monkeypatch, options):
    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com",))
    requests = stub_connection(monkeypatch, b"test", **options)
    with pytest.raises(MediaError):
        extract_media(URL, approved)
    assert len(requests) == 1


def test_short_body_cannot_be_delivered(settings, monkeypatch, tmp_path):
    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com",), ffmpeg="not-called", ffprobe="not-called")
    stub_connection(monkeypatch, b"short", size=100)
    with pytest.raises(MediaError, match="media engine|extractor"):
        download_media(URL, owner_copy.OPTION_ID, tmp_path, settings=approved)
    assert not list(tmp_path.iterdir())


def test_owner_copy_control_preserves_bytes_and_probes_real_mp4(settings, monkeypatch, tmp_path):
    if not settings.has_ffmpeg:
        pytest.skip("real ffprobe required")
    mp4 = FIXTURE.read_bytes()
    requests = stub_connection(monkeypatch, mp4)
    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com",))
    media = extract_media(URL, approved)
    assert [(f["id"], f["sizeBytes"]) for f in media["formats"]] == [(owner_copy.OPTION_ID, len(mp4))]
    outcome = download_media(URL, owner_copy.OPTION_ID, tmp_path, settings=approved)
    assert Path(outcome["storedPath"]).read_bytes() == mp4
    assert outcome["mimeType"] == "video/mp4"
    assert outcome["outputInfo"]["hasVideo"] and outcome["outputInfo"]["detectedContainer"] == "mp4"
    assert [request[0] for request in requests] == ["HEAD", "GET"]


def test_owner_copy_normalizes_exact_host_and_only_allows_explicit_custom_port(settings):
    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com:8443",), extra_hosts=())
    assert normalize_url("https://MEDIA.EXAMPLE.COM.:8443/video.mp4", approved).url == "https://media.example.com:8443/video.mp4"
    for url in (URL, "https://media.example.com:9443/video.mp4", "https://sub.media.example.com:8443/video.mp4",
                "https://@media.example.com:8443/video.mp4", "https://media.example.com:0/video.mp4"):
        with pytest.raises(MediaError):
            normalize_url(url, approved)


@pytest.mark.parametrize("blocked", ["10.0.0.1", "169.254.169.254", "224.0.0.1", "::1", "fe80::1", "fd00::1", "ff02::1"])
def test_owner_copy_rejects_all_mixed_dns_answers(settings, monkeypatch, blocked):
    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com",))
    monkeypatch.setattr(urlguard, "_resolve", lambda *_: ["93.184.216.34", blocked])
    with pytest.raises(MediaError) as failure:
        owner_copy._connect("media.example.com", approved.socket_timeout_seconds)
    assert failure.value.code == ErrorCode.BLOCKED_HOST


def test_connect_revalidates_pinned_address(settings, monkeypatch):
    monkeypatch.setattr(owner_copy, "public_addresses", lambda *_: ["169.254.169.254"])
    connection = owner_copy._connect("media.example.com", settings.socket_timeout_seconds)
    monkeypatch.setattr(socket, "socket", lambda *_: pytest.fail("must reject before opening a socket"))
    with pytest.raises(MediaError) as failure:
        connection._create_connection((connection.host, connection.port), 1, None)
    assert failure.value.code == ErrorCode.BLOCKED_HOST


def test_non_mp4_magic_is_rejected_before_probe(settings, monkeypatch, tmp_path):
    from media_core import ffmpeg

    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com",), ffmpeg="unused", ffprobe="unused")
    stub_connection(monkeypatch, b"not a video")
    monkeypatch.setattr(ffmpeg, "probe", lambda *_a, **_kw: pytest.fail("invalid magic must fail before ffprobe"))
    with pytest.raises(MediaError) as failure:
        download_media(URL, owner_copy.OPTION_ID, tmp_path, settings=approved)
    assert failure.value.code == ErrorCode.UNSUPPORTED_CONTENT
    assert not list(tmp_path.iterdir())


def test_owner_copy_probe_timeout_removes_partial_job_output(settings, monkeypatch, tmp_path):
    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com",), ffmpeg="unused", ffprobe="unused")
    stub_connection(monkeypatch, FIXTURE.read_bytes())

    def timed_out(args, **kwargs):
        assert kwargs["timeout"] == 15
        raise subprocess.TimeoutExpired(args, kwargs["timeout"])

    monkeypatch.setattr(subprocess, "run", timed_out)
    with pytest.raises(MediaError) as failure:
        download_media(URL, owner_copy.OPTION_ID, tmp_path, settings=approved)
    assert failure.value.code == ErrorCode.TIMEOUT
    assert not list(tmp_path.iterdir())


def test_owner_copy_never_retries_youtube(settings, monkeypatch, tmp_path):
    from yt_dlp import YoutubeDL
    from yt_dlp.utils import DownloadError

    if not settings.has_ffmpeg:
        pytest.skip("real ffprobe required")
    events = []
    refused_url = "https://youtu.be/orTONwA-PuI"
    mp4 = FIXTURE.read_bytes()
    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com",))

    def refuse(_ydl, url, **_kwargs):
        assert url.endswith("watch?v=orTONwA-PuI")
        raise DownloadError("Sign in to confirm you’re not a bot")

    with monkeypatch.context() as initial:
        initial.setattr(YoutubeDL, "extract_info", refuse)
        with pytest.raises(MediaError) as failure:
            extract_media(refused_url, approved)
    assert failure.value.code == ErrorCode.CONTENT_UNAVAILABLE
    assert not failure.value.retryable

    # The real adapters run after refusal. Record and deny every HTTP destination
    # other than the fixture. Deny socket connects too, to catch another transport.
    def request(connection, method, path, **_kwargs):
        events.append((method, connection.host, path))
        assert connection.host == "media.example.com", events

    def deny(*args, **_kwargs):
        pytest.fail(f"unexpected outbound transport: {args!r}")

    monkeypatch.setattr(http.client.HTTPConnection, "request", request)
    monkeypatch.setattr(http.client.HTTPConnection, "getresponse", lambda _connection: Response(mp4))
    monkeypatch.setattr(YoutubeDL, "urlopen", deny)
    monkeypatch.setattr(socket.socket, "connect", deny)
    monkeypatch.setattr(socket.socket, "connect_ex", deny)
    data = extract_media(URL, approved)
    result = download_media(URL, data["formats"][0]["id"], tmp_path, settings=approved)
    assert result["sourceSha256"] == hashlib.sha256(Path(result["storedPath"]).read_bytes()).hexdigest()
    assert events == [("HEAD", "media.example.com", "/video.mp4"), ("GET", "media.example.com", "/video.mp4")]


def test_owner_copy_cancellation_discards_partial_bytes(settings, monkeypatch, tmp_path):
    approved = dataclasses.replace(settings, owner_copy_hosts=("media.example.com",), ffmpeg="unused", ffprobe="unused")
    stub_connection(monkeypatch, FIXTURE.read_bytes())

    def cancel(_event):
        raise MediaError(ErrorCode.JOB_CANCELLED)

    with pytest.raises(MediaError) as failure:
        download_media(URL, owner_copy.OPTION_ID, tmp_path, settings=approved, progress=cancel)
    assert failure.value.code == ErrorCode.JOB_CANCELLED
    assert not list(tmp_path.iterdir())


def test_owner_configuration_normalizes_authorities_and_excludes_provider_hosts(monkeypatch):
    from media_core.config import Settings

    monkeypatch.setenv("MEDIA_OWNER_COPY_HOSTS", "MEDIA.EXAMPLE.COM.:443,media.example.com:8443,*.example.com,cdn.googlevideo.com,www.youtube.com,v.googleusercontent.com,youtu.be,bad.example.com:65536")
    assert Settings.from_env().owner_copy_hosts == ("media.example.com", "media.example.com:8443")
