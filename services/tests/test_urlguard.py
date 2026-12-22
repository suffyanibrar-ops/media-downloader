from __future__ import annotations

import socket

import pytest

from media_core import urlguard
from media_core.errors import ErrorCode, MediaError
from media_core.platforms import detect_platform, normalize_url


class FakeResponse:
    def __init__(self, status: int, location: str | None):
        self.status = status
        self.location = location
        self.closed = False

    def getheader(self, name: str):
        return self.location if name.lower() == "location" else None

    def read(self, *_args):
        return b""

    def close(self):
        self.closed = True


class FakeConnection:
    def __init__(self, outcome):
        self.outcome = outcome
        self.method: str | None = None
        self.response: FakeResponse | None = None
        self.closed = False

    def request(self, method, _target, headers=None):
        self.method = method
        if self.outcome[0] == "error":
            raise self.outcome[1]

    def getresponse(self):
        if self.outcome[0] == "error":
            raise self.outcome[1]
        self.response = FakeResponse(self.outcome[1], self.outcome[2])
        return self.response

    def close(self):
        self.closed = True


def install_connections(monkeypatch, outcomes):
    connections: list[FakeConnection] = []

    def factory(_host, _port, timeout=8.0):
        assert timeout > 0
        outcome = outcomes[len(connections)]
        connection = FakeConnection(outcome)
        connections.append(connection)
        return connection

    monkeypatch.setattr(urlguard.http.client, "HTTPSConnection", factory)
    return connections


def response(status: int, location: str | None = None):
    return ("response", status, location)


@pytest.mark.parametrize(
    "raw",
    [
        "http://www.youtube.com/watch?v=abcdefghijk",
        "http://www.youtube.com:80/watch?v=abcdefghijk",
        "https://www.youtube.com/watch?v=abcdefghijk",
        "https://www.youtube.com:443/watch?v=abcdefghijk",
    ],
)
def test_scheme_default_ports_are_accepted(raw):
    assert urlguard.check_url(raw, resolve_dns=False).scheme in ("http", "https")


@pytest.mark.parametrize(
    "raw",
    [
        "http://www.youtube.com:443/watch?v=abcdefghijk",
        "https://www.youtube.com:80/watch?v=abcdefghijk",
        "http://media.example.com:443/watch/123",
        "https://media.example.com:80/watch/123",
    ],
)
def test_cross_scheme_ports_are_rejected_before_dns(raw):
    with pytest.raises(MediaError) as excinfo:
        urlguard.check_url(raw, resolve_dns=False)
    assert excinfo.value.code == ErrorCode.BLOCKED_HOST


def test_redirect_target_cannot_use_a_cross_scheme_port(settings, monkeypatch):
    monkeypatch.setattr(
        urlguard,
        "_request_redirect",
        lambda _url, timeout=8.0: "http://www.pinterest.com:443/pin/123456789/",
    )
    with pytest.raises(MediaError) as excinfo:
        urlguard.resolve_redirects(
            "https://pin.it/AbCdEf123",
            is_allowed_host=lambda host: detect_platform(host, settings) is not None,
        )
    assert excinfo.value.code == ErrorCode.BLOCKED_HOST


def test_head_response_does_not_skip_get_redirect_fallback(monkeypatch):
    connections = install_connections(
        monkeypatch,
        [response(200), response(302, "https://api.pinterest.com/url_shortener/AbCdEf123/redirect/")],
    )

    location = urlguard._request_redirect("https://pin.it/AbCdEf123")

    assert location == "https://api.pinterest.com/url_shortener/AbCdEf123/redirect/"
    assert [connection.method for connection in connections] == ["HEAD", "GET"]
    assert len(connections) == 2, "each attempt must use a fresh connection"
    assert all(connection.closed for connection in connections)
    assert all(connection.response and connection.response.closed for connection in connections)


def test_get_fallback_uses_a_fresh_connection_after_head_network_error(monkeypatch):
    connections = install_connections(
        monkeypatch,
        [("error", OSError("HEAD failed")), response(302, "/pin/987654321098765432/")],
    )

    assert urlguard._request_redirect("https://pin.it/AbCdEf123") == "/pin/987654321098765432/"
    assert [connection.method for connection in connections] == ["HEAD", "GET"]
    assert len(connections) == 2
    assert all(connection.closed for connection in connections)


@pytest.mark.parametrize(
    ("error", "expected_code"),
    [
        (OSError("TLS connection closed"), ErrorCode.SERVICE_UNAVAILABLE),
        (socket.timeout("timed out"), ErrorCode.TIMEOUT),
    ],
)
def test_redirect_network_failures_are_not_reported_as_invalid_urls(monkeypatch, error, expected_code):
    install_connections(monkeypatch, [("error", error), ("error", error)])

    with pytest.raises(MediaError) as excinfo:
        urlguard._request_redirect("https://pin.it/AbCdEf123")

    assert excinfo.value.code == expected_code
    assert excinfo.value.retryable is True


@pytest.mark.parametrize(
    ("status", "expected_code", "expected_attempts"),
    [
        (401, ErrorCode.LOGIN_REQUIRED, 1),
        (403, ErrorCode.CONTENT_UNAVAILABLE, 2),
        (404, ErrorCode.CONTENT_UNAVAILABLE, 1),
        (429, ErrorCode.RATE_LIMITED, 1),
        (500, ErrorCode.SERVICE_UNAVAILABLE, 1),
    ],
)
def test_redirect_http_refusals_have_specific_errors(monkeypatch, status, expected_code, expected_attempts):
    connections = install_connections(monkeypatch, [response(status), response(status)])

    with pytest.raises(MediaError) as excinfo:
        urlguard._request_redirect("https://pin.it/AbCdEf123")

    assert excinfo.value.code == expected_code
    assert len(connections) == expected_attempts


def test_pin_it_two_hop_chain_resolves_to_canonical_pin(settings, monkeypatch):
    short = "https://pin.it/L5_GtHW"
    handoff = "https://api.pinterest.com/url_shortener/L5_GtHW/redirect/"
    canonical = "https://www.pinterest.com/pin/987654321098765432/"
    redirects = {short: handoff, handoff: canonical, canonical: None}
    calls: list[str] = []

    def fake_probe(url, timeout=8.0):
        assert timeout > 0
        calls.append(url)
        return redirects[url]

    monkeypatch.setattr(urlguard, "_request_redirect", fake_probe)
    result = normalize_url(short, settings)

    assert result.url == canonical
    assert calls == [short, handoff, canonical]


def test_redirect_host_allowlist_is_checked_before_dns(settings, monkeypatch, deterministic_dns):
    monkeypatch.setattr(
        urlguard,
        "_request_redirect",
        lambda _url, timeout=8.0: "https://evil.example.com/pin/123456789/",
    )

    def guarded_resolve(host, port):
        if host == "evil.example.com":
            raise AssertionError("disallowed redirect host reached DNS")
        return deterministic_dns(host, port)

    monkeypatch.setattr(urlguard, "_resolve", guarded_resolve)
    with pytest.raises(MediaError) as excinfo:
        urlguard.resolve_redirects(
            "https://pin.it/AbCdEf123",
            is_allowed_host=lambda host: detect_platform(host, settings) is not None,
        )

    assert excinfo.value.code == ErrorCode.BLOCKED_HOST


def test_redirect_stop_hook_returns_validated_target_without_probing_it(settings, monkeypatch):
    short = "https://pin.it/AbCdEf123"
    canonical = "https://www.pinterest.com/pin/987654321098765432/"
    calls: list[str] = []

    def fake_probe(url, timeout=8.0):
        calls.append(url)
        return canonical

    monkeypatch.setattr(urlguard, "_request_redirect", fake_probe)
    result = urlguard.resolve_redirects(
        short,
        is_allowed_host=lambda host: detect_platform(host, settings) is not None,
        stop_when=lambda candidate: candidate == canonical,
    )

    assert result == canonical
    assert calls == [short]


def test_redirect_stop_hook_still_rejects_non_public_target_dns(settings, monkeypatch):
    monkeypatch.setattr(
        urlguard,
        "_request_redirect",
        lambda _url, timeout=8.0: "https://metadata.pinterest.com/pin/123456789/",
    )

    with pytest.raises(MediaError) as excinfo:
        urlguard.resolve_redirects(
            "https://pin.it/AbCdEf123",
            is_allowed_host=lambda host: detect_platform(host, settings) is not None,
            stop_when=lambda _candidate: True,
        )
    assert excinfo.value.code == ErrorCode.BLOCKED_HOST
