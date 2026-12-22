from __future__ import annotations

import dataclasses
import io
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

    def connect(host, timeout):
        assert host == "media.example.com"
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
