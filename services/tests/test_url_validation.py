from __future__ import annotations

import pytest

from media_core.errors import ErrorCode, MediaError
from media_core.platforms import Platform, normalize_url


@pytest.mark.parametrize(
    ("raw", "expected", "kind"),
    [
        ("https://www.youtube.com/watch?v=abcdefghijk", "https://www.youtube.com/watch?v=abcdefghijk", "video"),
        ("https://youtu.be/e5ExoaAJtxc?si=uizdfYYGg7RmSupG", "https://www.youtube.com/watch?v=e5ExoaAJtxc", "video"),
        ("https://youtu.be/abcdefghijk", "https://www.youtube.com/watch?v=abcdefghijk", "video"),
        ("https://www.youtube.com/shorts/abcdefghijk?feature=share", "https://www.youtube.com/watch?v=abcdefghijk", "short"),
        ("https://m.youtube.com/watch?v=abcdefghijk&list=PLabcdefghijklmnop", "https://www.youtube.com/watch?v=abcdefghijk", "video"),
        ("https://www.youtube.com/live/abcdefghijk", "https://www.youtube.com/watch?v=abcdefghijk", "video"),
        ("https://www.youtube.com/embed/abcdefghijk", "https://www.youtube.com/watch?v=abcdefghijk", "video"),
        ("youtube.com/watch?v=abcdefghijk", "https://www.youtube.com/watch?v=abcdefghijk", "video"),
        ("https://www.youtube.com/playlist?list=PLabcdefghijklmnop", "https://www.youtube.com/playlist?list=PLabcdefghijklmnop", "playlist"),
        ("https://www.instagram.com/reel/AbCdEf12345/?igsh=xyz", "https://www.instagram.com/reel/AbCdEf12345/", "video"),
        ("https://www.instagram.com/p/AbCdEf12345/", "https://www.instagram.com/p/AbCdEf12345/", "post"),
        ("https://www.pinterest.com/pin/123456789012345678/", "https://www.pinterest.com/pin/123456789012345678/", "pin"),
        ("https://de.pinterest.com/pin/1234567890/", "https://www.pinterest.com/pin/1234567890/", "pin"),
        ("https://pinterest.co.uk/pin/1234567890/", "https://www.pinterest.com/pin/1234567890/", "pin"),
        (
            "https://www.pinterest.com/pin/blue-lagoon--2885187256207927/",
            "https://www.pinterest.com/pin/2885187256207927/",
            "pin",
        ),
        # --- Facebook ---
        ("https://www.facebook.com/watch/?v=10153231379946729", "https://www.facebook.com/watch/?v=10153231379946729", "video"),
        ("https://www.facebook.com/watch?v=10153231379946729&ref=sharing", "https://www.facebook.com/watch/?v=10153231379946729", "video"),
        ("https://www.facebook.com/reel/1943984979901727", "https://www.facebook.com/reel/1943984979901727/", "video"),
        ("https://m.facebook.com/reel/1943984979901727/?ref=1", "https://www.facebook.com/reel/1943984979901727/", "video"),
        ("https://fb.watch/abc123XYZ/", "https://fb.watch/abc123XYZ/", "video"),
        ("https://www.facebook.com/share/r/AbCd1234/", "https://www.facebook.com/share/r/AbCd1234/", "video"),
        ("https://www.facebook.com/share/p/1Mgke8vaG8/", "https://www.facebook.com/share/p/1Mgke8vaG8/", "post"),
        ("https://www.facebook.com/share/v/AbCd1234/", "https://www.facebook.com/share/v/AbCd1234/", "video"),
        ("https://www.facebook.com/reel.php?v=1943984979901727", "https://www.facebook.com/reel/1943984979901727/", "video"),
        ("https://www.facebook.com/nasa/videos/10153231379946729/", "https://www.facebook.com/nasa/videos/10153231379946729/", "video"),
        ("https://m.facebook.com/nasa/videos/pcb.1234567890/10153231379946729/?ref=share", "https://www.facebook.com/nasa/videos/pcb.1234567890/10153231379946729/", "video"),
        ("https://www.facebook.com/nasa/videos/pfbid0AbCdEf12345/", "https://www.facebook.com/nasa/videos/pfbid0AbCdEf12345/", "video"),
        (
            "https://www.facebook.com/lidlbulgaria/posts/pfbid0MW5S6ETQoHH2i63SNLUwdG7SoeKyrQvvHz1zh4MyGKxzgR3RwHepLS43wVPeS49Rl?rdid=1",
            "https://www.facebook.com/lidlbulgaria/posts/pfbid0MW5S6ETQoHH2i63SNLUwdG7SoeKyrQvvHz1zh4MyGKxzgR3RwHepLS43wVPeS49Rl/",
            "post",
        ),
        ("https://www.facebook.com/photo/?fbid=1580109494162175&set=a.123&id=100000000000000&type=3&utm_source=share", "https://www.facebook.com/photo/?fbid=1580109494162175&id=100000000000000&set=a.123&type=3", "post"),
        ("https://www.facebook.com/photo.php?fbid=1580109494162175", "https://www.facebook.com/photo/?fbid=1580109494162175", "post"),
        (
            "https://www.facebook.com/permalink.php?story_fbid=1234567890&id=100000000000000",
            "https://www.facebook.com/permalink.php?story_fbid=1234567890&id=100000000000000",
            "post",
        ),
        (
            "https://m.facebook.com/story.php?story_fbid=1234567890&id=100000000000000&substory_index=2&ref=share",
            "https://www.facebook.com/story.php?story_fbid=1234567890&id=100000000000000&substory_index=2",
            "post",
        ),
        # --- LinkedIn ---
        (
            "https://www.linkedin.com/posts/jane-doe_product-launch-activity-7215634000000000000-AbCd?utm_source=share",
            "https://www.linkedin.com/feed/update/urn:li:activity:7215634000000000000/",
            "post",
        ),
        (
            "https://www.linkedin.com/posts/nasa_the-universe-is-calling-apply-to-be-a-nasa-activity-7170837163293532160-KxO-",
            "https://www.linkedin.com/feed/update/urn:li:activity:7170837163293532160/",
            "post",
        ),
        (
            "https://www.linkedin.com/posts/frequently-asked-questions-1-share-7536459797425164288-Jk1z/?utm_source=share",
            "https://www.linkedin.com/posts/frequently-asked-questions-1-share-7536459797425164288-Jk1z/",
            "post",
        ),
        (
            "https://www.linkedin.com/feed/update/urn:li:activity:7215634000000000000/?utm_source=share&utm_medium=ios",
            "https://www.linkedin.com/feed/update/urn:li:activity:7215634000000000000/",
            "post",
        ),
        (
            "https://www.linkedin.com/feed/update/urn:li:ugcPost:7215634000000000000/",
            "https://www.linkedin.com/feed/update/urn:li:ugcPost:7215634000000000000/",
            "post",
        ),
        (
            "https://www.linkedin.com/events/7215634000000000000/comments/",
            "https://www.linkedin.com/events/7215634000000000000/",
            "post",
        ),
    ],
)
def test_supported_urls_are_normalized(settings, raw, expected, kind):
    result = normalize_url(raw, settings)
    assert result.url == expected
    assert result.kind == kind


def test_original_linkedin_activity_url_uses_native_extractor_canonical_form(settings):
    from yt_dlp.extractor.linkedin import LinkedInIE

    original = (
        "https://www.linkedin.com/posts/nasa_the-universe-is-calling-apply-to-be-a-nasa-"
        "activity-7170837163293532160-KxO-"
    )
    result = normalize_url(original, settings)
    assert result.original == original
    assert result.url == "https://www.linkedin.com/feed/update/urn:li:activity:7170837163293532160/"
    assert LinkedInIE.suitable(result.url)
    assert not LinkedInIE.suitable(original)


@pytest.mark.parametrize(
    ("raw", "code"),
    [
        ("file:///etc/passwd", ErrorCode.INVALID_URL),
        ("javascript:alert(1)", ErrorCode.INVALID_URL),
        ("ftp://youtube.com/watch?v=abcdefghijk", ErrorCode.INVALID_URL),
        ("https://user:pass@www.youtube.com/watch?v=abcdefghijk", ErrorCode.INVALID_URL),
        ("http://127.0.0.1/watch?v=abcdefghijk", ErrorCode.BLOCKED_HOST),
        ("http://169.254.169.254/latest/meta-data/", ErrorCode.BLOCKED_HOST),
        ("http://[::1]/watch?v=abcdefghijk", ErrorCode.BLOCKED_HOST),
        ("https://www.youtube.com:8443/watch?v=abcdefghijk", ErrorCode.BLOCKED_HOST),
        ("https://www.youtube.com.evil.com/watch?v=abcdefghijk", ErrorCode.UNSUPPORTED_PLATFORM),
        ("https://evil.example.com/watch?v=abcdefghijk", ErrorCode.UNSUPPORTED_PLATFORM),
        ("https://www.youtube.com/channel/UCabcdefghijk", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://www.youtube.com/results?search_query=test", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://www.instagram.com/", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://www.instagram.com/stories/someone/123/", ErrorCode.LOGIN_REQUIRED),
        ("https://www.pinterest.com/board/abc/", ErrorCode.UNSUPPORTED_CONTENT),
        ("", ErrorCode.INVALID_URL),
        ("not a url", ErrorCode.INVALID_URL),
        ("https://www.youtube.com/" + "a" * 3000, ErrorCode.INVALID_URL),
        # Facebook: profiles, groups, bare watch pages and NaN ids are not media links
        ("https://www.facebook.com/nasa", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://www.facebook.com/groups/123456789", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://www.facebook.com/watch/", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://www.facebook.com/reel/not-a-number", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://www.facebook.com/photo/", ErrorCode.UNSUPPORTED_CONTENT),
        # LinkedIn: profiles, company pages, malformed posts, session-gated short links
        ("https://www.linkedin.com/in/jane-doe", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://www.linkedin.com/company/acme/", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://www.linkedin.com/posts/johndoe", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://www.linkedin.com/feed/update/urn:li:share:123/", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://lnkd.in/AbCdEfG", ErrorCode.UNSUPPORTED_CONTENT),
    ],
)
def test_unsafe_or_unsupported_urls_are_rejected(settings, raw, code):
    with pytest.raises(MediaError) as excinfo:
        normalize_url(raw, settings)
    assert excinfo.value.code == code


@pytest.mark.parametrize("host", ["intranet.youtube.com", "metadata.pinterest.com", "loopback.instagram.com"])
def test_ssrf_dns_rebinding_hosts_are_blocked(settings, host):
    with pytest.raises(MediaError) as excinfo:
        normalize_url(f"https://{host}/watch?v=abcdefghijk", settings)
    assert excinfo.value.code == ErrorCode.BLOCKED_HOST


def test_pin_it_short_links_are_resolved_and_revalidated(settings, monkeypatch):
    from media_core import platforms

    monkeypatch.setattr(
        platforms,
        "resolve_redirects",
        lambda url, is_allowed_host, max_hops=5: "https://www.pinterest.com/pin/987654321098765432/",
    )
    result = normalize_url("https://pin.it/AbCdEf123", settings)
    assert result.platform is Platform.PINTEREST
    assert result.url == "https://www.pinterest.com/pin/987654321098765432/"


@pytest.mark.parametrize("code", ["AbCdEf123", "L5_GtHW", "abc-def12"])
def test_pin_it_short_link_code_shapes(settings, monkeypatch, code):
    from media_core import platforms

    monkeypatch.setattr(
        platforms,
        "resolve_redirects",
        lambda url, is_allowed_host, max_hops=5: "https://www.pinterest.com/pin/987654321098765432/",
    )
    result = normalize_url(f"https://pin.it/{code}", settings)
    assert result.url == "https://www.pinterest.com/pin/987654321098765432/"


@pytest.mark.parametrize("code", ["abc", "abc!", "AbCdEf123/extra"])
def test_invalid_pin_it_codes_are_rejected_before_network(settings, monkeypatch, code):
    from media_core import platforms

    def unexpected_network(*args, **kwargs):
        raise AssertionError("invalid short codes must not reach the network")

    monkeypatch.setattr(platforms, "resolve_redirects", unexpected_network)
    with pytest.raises(MediaError) as excinfo:
        normalize_url(f"https://pin.it/{code}", settings)
    assert excinfo.value.code == ErrorCode.INVALID_URL


def test_unresolved_pin_it_link_has_an_actionable_error(settings, monkeypatch):
    from media_core import platforms

    monkeypatch.setattr(
        platforms,
        "resolve_redirects",
        lambda url, is_allowed_host, max_hops=5: url,
    )
    with pytest.raises(MediaError) as excinfo:
        normalize_url("https://pin.it/AbCdEf123", settings)
    assert excinfo.value.code == ErrorCode.CONTENT_UNAVAILABLE
    assert "full pinterest.com/pin" in excinfo.value.to_public_dict()["message"]


def test_extra_allowlisted_hosts_use_the_generic_adapter(settings):
    result = normalize_url("https://media.example.com/watch/123?x=1", settings)
    assert result.platform is Platform.GENERIC
    assert result.url == "https://media.example.com/watch/123?x=1"


@pytest.mark.parametrize("short_code", ["deVC9aDa", "gmVX-B74", "dU_hfctq"])
def test_lnkd_post_short_link_is_resolved_and_revalidated(settings, monkeypatch, short_code):
    from media_core import platforms

    canonical = "https://www.linkedin.com/posts/frequently-asked-questions-1-share-7536459797425164288-Jk1z/"
    calls = []

    def fake_resolve(url, *, is_allowed_host, stop_when, max_hops=5):
        calls.append((url, is_allowed_host, stop_when, max_hops))
        assert stop_when(canonical)
        return canonical

    monkeypatch.setattr(platforms, "resolve_redirects", fake_resolve)
    original = f"https://lnkd.in/p/{short_code}?utm_source=share"
    result = normalize_url(original, settings)
    assert result.platform is Platform.LINKEDIN
    assert result.url == canonical
    assert result.original == original
    assert result.kind == "post"
    assert len(calls) == 1
    called_url, is_allowed_host, stop_when, max_hops = calls[0]
    assert called_url == f"https://lnkd.in/p/{short_code}"
    assert max_hops == 5
    assert is_allowed_host("www.linkedin.com")
    assert is_allowed_host("lnkd.in")
    assert not is_allowed_host("www.youtube.com")
    assert not is_allowed_host("linkedin.com.evil.example")
    assert not stop_when("https://lnkd.in/p/anotherCode")


def test_lnkd_short_link_integration_uses_the_real_guarded_resolver(settings, monkeypatch):
    from media_core import urlguard

    canonical = "https://www.linkedin.com/posts/frequently-asked-questions-1-share-7536459797425164288-Jk1z/"
    probes = []

    def fake_probe(url, timeout=8.0):
        probes.append(url)
        return canonical

    monkeypatch.setattr(urlguard, "_request_redirect", fake_probe)
    result = normalize_url("https://lnkd.in/p/deVC9aDa", settings)
    assert result.url == canonical
    from yt_dlp.extractor.linkedin import LinkedInIE

    assert LinkedInIE.suitable(result.url)
    # stop_at_public_post avoids a second request to the canonical destination.
    assert probes == ["https://lnkd.in/p/deVC9aDa"]


def test_lnkd_short_link_login_redirect_is_not_followed(settings, monkeypatch):
    from media_core import urlguard

    probes = []

    def fake_probe(url, timeout=8.0):
        probes.append(url)
        return "https://www.linkedin.com/uas/login?session_redirect=%2Ffeed%2F"

    monkeypatch.setattr(urlguard, "_request_redirect", fake_probe)
    with pytest.raises(MediaError) as excinfo:
        normalize_url("https://lnkd.in/p/deVC9aDa", settings)
    assert excinfo.value.code == ErrorCode.LOGIN_REQUIRED
    assert "signed-in" in excinfo.value.to_public_dict()["message"]
    assert probes == ["https://lnkd.in/p/deVC9aDa"]


def test_lnkd_short_link_off_site_redirect_is_blocked(settings, monkeypatch):
    from media_core import urlguard

    monkeypatch.setattr(
        urlguard,
        "_request_redirect",
        lambda url, timeout=8.0: "https://www.youtube.com/watch?v=abcdefghijk",
    )
    with pytest.raises(MediaError) as excinfo:
        normalize_url("https://lnkd.in/p/deVC9aDa", settings)
    assert excinfo.value.code == ErrorCode.BLOCKED_HOST


def test_lnkd_short_link_must_resolve_to_a_public_post(settings, monkeypatch):
    from media_core import platforms

    monkeypatch.setattr(
        platforms,
        "resolve_redirects",
        lambda url, *, is_allowed_host, stop_when, max_hops=5: url,
    )
    with pytest.raises(MediaError) as excinfo:
        normalize_url("https://lnkd.in/p/deVC9aDa", settings)
    assert excinfo.value.code == ErrorCode.CONTENT_UNAVAILABLE
    assert "could not resolve" in excinfo.value.to_public_dict()["message"].lower()


@pytest.mark.parametrize(
    ("raw", "code"),
    [
        ("https://lnkd.in/AbCdEfG", ErrorCode.UNSUPPORTED_CONTENT),
        ("https://lnkd.in/p/", ErrorCode.INVALID_URL),
        ("https://lnkd.in/p/bad!", ErrorCode.INVALID_URL),
        ("https://lnkd.in/p/deVC9aDa/extra", ErrorCode.INVALID_URL),
        ("https://lnkd.in/p/" + "a" * 65, ErrorCode.INVALID_URL),
    ],
)
def test_invalid_lnkd_short_links_remain_rejected(settings, raw, code):
    with pytest.raises(MediaError) as excinfo:
        normalize_url(raw, settings)
    assert excinfo.value.code == code


def test_facebook_and_linkedin_platforms_are_identified(settings):
    assert normalize_url("https://www.facebook.com/reel/1943984979901727", settings).platform is Platform.FACEBOOK
    assert normalize_url("https://fb.watch/abc123XYZ/", settings).platform is Platform.FACEBOOK
    assert (
        normalize_url("https://www.linkedin.com/feed/update/urn:li:activity:7215634000000000000/", settings).platform
        is Platform.LINKEDIN
    )
