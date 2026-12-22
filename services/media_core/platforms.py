"""Platform registry: strict host allowlist, detection and URL normalization."""
from __future__ import annotations

import re
from dataclasses import dataclass
from enum import Enum
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit

from .config import Settings, get_settings
from .errors import ErrorCode, MediaError
from .owner_copy import is_owner_copy, validate_owner_copy
from .urlguard import assert_public_host, check_url, resolve_redirects

_YT_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
_YT_LIST = re.compile(r"^[A-Za-z0-9_-]{10,64}$")
_IG_CODE = re.compile(r"^[A-Za-z0-9_-]{5,32}$")
_PIN_SHORT_CODE = re.compile(r"^[A-Za-z0-9_-]{4,32}$")
_PIN_PATH_ID = re.compile(r"^(?:[\w-]+--)?(?P<id>\d{5,25})$")
_FB_ID = re.compile(r"^\d{5,25}$")
_FB_CODE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")
_FB_TOKEN = re.compile(r"^[A-Za-z0-9_-]{8,120}$")
_LI_URN = re.compile(r"^urn:li:(activity|ugcPost):\d{10,25}$")
_LI_ACTIVITY = re.compile(r"activity-(?P<id>\d{10,25})")
_LI_SHARE_POST = re.compile(r"-share-\d{10,25}-\w{4}$")
_LI_SHORT_CODE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_TIKTOK_ID = re.compile(r"^\d{5,25}$")
_TIKTOK_USER = re.compile(r"^@[A-Za-z0-9._-]{1,64}$")

# Official Pinterest URL hosts recognized by the maintained yt-dlp extractor.
# Keep this explicit: a suffix lookalike such as pinterest.com.evil.example is
# never accepted. Subdomains such as www, de and api remain covered per domain.
_PINTEREST_DOMAINS = (
    "pinterest.com",
    "pinterest.fr",
    "pinterest.de",
    "pinterest.ch",
    "pinterest.jp",
    "pinterest.cl",
    "pinterest.ca",
    "pinterest.it",
    "pinterest.co.uk",
    "pinterest.nz",
    "pinterest.ru",
    "pinterest.com.au",
    "pinterest.at",
    "pinterest.pt",
    "pinterest.co.kr",
    "pinterest.es",
    "pinterest.com.mx",
    "pinterest.dk",
    "pinterest.ph",
    "pinterest.th",
    "pinterest.com.uy",
    "pinterest.co",
    "pinterest.nl",
    "pinterest.info",
    "pinterest.kr",
    "pinterest.ie",
    "pinterest.vn",
    "pinterest.com.vn",
    "pinterest.ec",
    "pinterest.mx",
    "pinterest.in",
    "pinterest.pe",
    "pinterest.co.at",
    "pinterest.hu",
    "pinterest.co.in",
    "pinterest.co.nz",
    "pinterest.id",
    "pinterest.com.ec",
    "pinterest.com.py",
    "pinterest.tw",
    "pinterest.be",
    "pinterest.uk",
    "pinterest.com.bo",
    "pinterest.com.pe",
)


class Platform(str, Enum):
    YOUTUBE = "youtube"
    INSTAGRAM = "instagram"
    PINTEREST = "pinterest"
    FACEBOOK = "facebook"
    LINKEDIN = "linkedin"
    TIKTOK = "tiktok"
    GENERIC = "generic"


PLATFORM_LABELS = {
    Platform.YOUTUBE: "YouTube",
    Platform.INSTAGRAM: "Instagram",
    Platform.PINTEREST: "Pinterest",
    Platform.FACEBOOK: "Facebook",
    Platform.LINKEDIN: "LinkedIn",
    Platform.TIKTOK: "TikTok",
    Platform.GENERIC: "Supported site",
}


@dataclass(frozen=True)
class ValidatedUrl:
    platform: Platform
    url: str
    kind: str  # video | short | playlist | post | pin | media
    original: str


def _host_matches(host: str, suffix: str) -> bool:
    return host == suffix or host.endswith(f".{suffix}")


def _youtube_hosts() -> tuple[str, ...]:
    return ("youtube.com", "youtu.be", "youtube-nocookie.com")


def detect_platform(host: str, settings: Settings | None = None) -> Platform | None:
    settings = settings or get_settings()
    host = host.lower().rstrip(".")
    if any(_host_matches(host, suffix) for suffix in _youtube_hosts()):
        return Platform.YOUTUBE
    if _host_matches(host, "instagram.com"):
        return Platform.INSTAGRAM
    if host == "pin.it" or any(_host_matches(host, domain) for domain in _PINTEREST_DOMAINS):
        return Platform.PINTEREST
    if (
        _host_matches(host, "facebook.com")
        or _host_matches(host, "fb.watch")
        or _host_matches(host, "fb.com")
        or host == "fb.me"
    ):
        return Platform.FACEBOOK
    if _host_matches(host, "linkedin.com") or _host_matches(host, "lnkd.in"):
        return Platform.LINKEDIN
    if _host_matches(host, "tiktok.com"):
        return Platform.TIKTOK
    for extra in settings.extra_hosts:
        if _host_matches(host, extra):
            return Platform.GENERIC
    return None


def is_allowed_host(host: str, settings: Settings | None = None) -> bool:
    return detect_platform(host, settings) is not None


def _clean(url: str) -> str:
    parts = urlsplit(url)
    path = parts.path or "/"
    return urlunsplit((parts.scheme, parts.netloc, path, parts.query, ""))


def _normalize_youtube(url: str, original: str) -> ValidatedUrl:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    path = parts.path or "/"
    query = parse_qs(parts.query)
    segments = [seg for seg in path.split("/") if seg]

    def watch_url(video_id: str) -> str:
        if not _YT_ID.match(video_id):
            raise MediaError(ErrorCode.INVALID_URL, message="That YouTube video ID is not valid.", detail=f"bad id: {video_id!r}")
        return f"https://www.youtube.com/watch?v={video_id}"

    if host.endswith("youtu.be"):
        if not segments:
            raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail="youtu.be without video id")
        return ValidatedUrl(Platform.YOUTUBE, watch_url(segments[0]), "video", original)

    if segments[:1] == ["watch"]:
        video_ids = query.get("v") or []
        if video_ids:
            return ValidatedUrl(Platform.YOUTUBE, watch_url(video_ids[0]), "video", original)
        list_ids = query.get("list") or []
        if list_ids and _YT_LIST.match(list_ids[0]):
            return ValidatedUrl(Platform.YOUTUBE, f"https://www.youtube.com/playlist?list={list_ids[0]}", "playlist", original)
        raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail="watch url without v or list")

    if segments[:1] == ["playlist"]:
        list_ids = query.get("list") or []
        if list_ids and _YT_LIST.match(list_ids[0]):
            return ValidatedUrl(Platform.YOUTUBE, f"https://www.youtube.com/playlist?list={list_ids[0]}", "playlist", original)
        raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail="playlist url without list id")

    if segments[:1] == ["shorts"] and len(segments) >= 2:
        return ValidatedUrl(Platform.YOUTUBE, watch_url(segments[1]), "short", original)
    if segments[:1] == ["live"] and len(segments) >= 2:
        return ValidatedUrl(Platform.YOUTUBE, watch_url(segments[1]), "video", original)
    if segments[:1] in (["embed"], ["v"], ["e"]) and len(segments) >= 2:
        return ValidatedUrl(Platform.YOUTUBE, watch_url(segments[1]), "video", original)

    raise MediaError(
        ErrorCode.UNSUPPORTED_CONTENT,
        message="Paste a link to a single YouTube video, Short or playlist — channels, search and clip pages are not supported.",
        detail=f"unsupported youtube path: {path}",
    )


def _normalize_instagram(url: str, original: str) -> ValidatedUrl:
    parts = urlsplit(url)
    segments = [seg for seg in (parts.path or "/").split("/") if seg]
    if segments[:1] == ["stories"]:
        raise MediaError(
            ErrorCode.LOGIN_REQUIRED,
            message="Instagram Stories need a signed-in session, which we never collect.",
            detail="stories are not accessible without login",
        )
    if len(segments) >= 2 and segments[0] in ("p", "reel", "reels", "tv"):
        code = segments[1]
        if not _IG_CODE.match(code):
            raise MediaError(ErrorCode.INVALID_URL, detail=f"bad instagram code: {code!r}")
        base = "reel" if segments[0] in ("reel", "reels") else segments[0]
        kind = "video" if base in ("reel", "tv") else "post"
        return ValidatedUrl(Platform.INSTAGRAM, f"https://www.instagram.com/{base}/{code}/", kind, original)
    raise MediaError(
        ErrorCode.UNSUPPORTED_CONTENT,
        message="Paste a link to an Instagram post, Reel or carousel — profile and explore pages are not supported.",
        detail=f"unsupported instagram path: {parts.path}",
    )


def _normalize_pinterest(url: str, original: str, settings: Settings) -> ValidatedUrl:
    current = url
    parts = urlsplit(current)
    host = (parts.hostname or "").lower()
    segments = [seg for seg in (parts.path or "/").split("/") if seg]

    if host == "pin.it":
        # Shared Pin codes can contain letters, digits, underscores and hyphens.
        # Validate before any network request and discard tracking query params.
        if len(segments) != 1 or not _PIN_SHORT_CODE.fullmatch(segments[0]):
            raise MediaError(
                ErrorCode.INVALID_URL,
                message="That Pinterest short link is not valid.",
                detail=f"bad pin.it code: {parts.path!r}",
            )
        current = f"https://pin.it/{segments[0]}"
        current = resolve_redirects(current, is_allowed_host=lambda h: is_allowed_host(h, settings))
        parts = urlsplit(current)
        host = (parts.hostname or "").lower()
        segments = [seg for seg in (parts.path or "/").split("/") if seg]

    if host == "pin.it" or (host == "api.pinterest.com" and segments[:1] == ["url_shortener"]):
        raise MediaError(
            ErrorCode.CONTENT_UNAVAILABLE,
            message=(
                "We could not resolve that Pinterest short link to a public Pin. "
                "Open it in your browser and copy the full pinterest.com/pin/... URL instead."
            ),
            detail="pin.it did not produce a canonical Pin URL",
        )

    pin_index = segments.index("pin") if "pin" in segments else -1
    if pin_index == -1 or len(segments) <= pin_index + 1:
        raise MediaError(
            ErrorCode.UNSUPPORTED_CONTENT,
            message="Paste a link to a Pinterest Pin — boards and profile pages are not supported.",
            detail=f"unsupported pinterest path: {parts.path}",
        )
    pin_value = segments[pin_index + 1]
    match = _PIN_PATH_ID.fullmatch(pin_value)
    if not match:
        raise MediaError(ErrorCode.INVALID_URL, detail=f"bad pinterest pin id: {pin_value!r}")
    pin_id = match.group("id")
    return ValidatedUrl(Platform.PINTEREST, f"https://www.pinterest.com/pin/{pin_id}/", "pin", original)


_FB_UNSUPPORTED = (
    "Paste a link to a single Facebook video, Reel, photo or post — profile, page and group "
    "pages are not supported."
)
_LI_UNSUPPORTED = (
    "Paste a link to a single LinkedIn post — profile, company and feed pages are not supported."
)


def _fb_query_value(query: dict[str, list[str]], *keys: str) -> str | None:
    for key in keys:
        values = query.get(key) or []
        if values and values[0].strip():
            return values[0].strip()
    return None


def _fb_query_string(query: dict[str, list[str]], fields: tuple[tuple[str, str], ...]) -> str:
    """Retain only validated, meaningful Facebook parameters in a stable order."""
    retained: list[tuple[str, str]] = []
    for key, pattern in fields:
        value = _fb_query_value(query, key)
        if value and re.fullmatch(pattern, value):
            retained.append((key, value))
    return urlencode(retained)


def _normalize_facebook(url: str, original: str) -> ValidatedUrl:
    """Canonicalize the public Facebook URL shapes we can act on."""
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    segments = [seg for seg in (parts.path or "/").split("/") if seg]
    query = parse_qs(parts.query)

    if _host_matches(host, "fb.watch") or host == "fb.me":
        if not segments or not _FB_CODE.match(segments[0]):
            raise MediaError(ErrorCode.INVALID_URL, message="That Facebook short link is not valid.", detail="bad fb.watch code")
        return ValidatedUrl(Platform.FACEBOOK, f"https://fb.watch/{segments[0]}/", "video", original)

    if segments[:1] == ["watch"]:
        video_id = _fb_query_value(query, "v")
        if video_id and _FB_ID.match(video_id):
            return ValidatedUrl(Platform.FACEBOOK, f"https://www.facebook.com/watch/?v={video_id}", "video", original)
        raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message=_FB_UNSUPPORTED, detail="watch url without a video id")

    if segments[:1] in (["reel"], ["reel.php"]):
        reel_id = segments[1] if segments[:1] == ["reel"] and len(segments) >= 2 else _fb_query_value(query, "v")
        if reel_id and _FB_ID.fullmatch(reel_id):
            return ValidatedUrl(Platform.FACEBOOK, f"https://www.facebook.com/reel/{reel_id}/", "video", original)
        raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message=_FB_UNSUPPORTED, detail="reel url without a numeric id")

    if segments[:1] == ["share"] and len(segments) >= 3:
        code = segments[2]
        kind = "post" if segments[1] == "p" else "video"
        if segments[1] in ("v", "r", "p", "video") and _FB_CODE.match(code):
            return ValidatedUrl(Platform.FACEBOOK, f"https://www.facebook.com/share/{segments[1]}/{code}/", kind, original)
        raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message=_FB_UNSUPPORTED, detail="unsupported share link shape")

    if "videos" in segments:
        index = segments.index("videos")
        value = segments[index + 1] if index + 1 < len(segments) else ""
        end = index + 1
        if value.startswith("pcb.") and index + 2 < len(segments):
            # Album/video permalinks such as /user/videos/pcb.<post>/<video>/.
            if _FB_ID.fullmatch(value[4:]) and _FB_ID.fullmatch(segments[index + 2]):
                end = index + 2
            else:
                value = ""
        elif not (_FB_ID.fullmatch(value) or re.fullmatch(r"pfbid[A-Za-z0-9]+", value)):
            value = ""
        if value:
            path = "/".join(segments[: end + 1])
            return ValidatedUrl(Platform.FACEBOOK, f"https://www.facebook.com/{path}/", "video", original)

    if segments[:1] in (["photo"], ["photo.php"]):
        photo_id = _fb_query_value(query, "fbid")
        if photo_id and _FB_ID.fullmatch(photo_id):
            # set/id/type identify the album, owner and presentation. Tracking
            # parameters are deliberately excluded; invalid values are not copied.
            extra = _fb_query_string(
                query,
                (("id", r"\d{5,25}"), ("set", r"[A-Za-z0-9_.-]{1,120}"), ("type", r"\d{1,3}")),
            )
            query_string = f"fbid={photo_id}" + (f"&{extra}" if extra else "")
            return ValidatedUrl(Platform.FACEBOOK, f"https://www.facebook.com/photo/?{query_string}", "post", original)
        raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message=_FB_UNSUPPORTED, detail="photo url without fbid")

    if segments[:1] in (["permalink.php"], ["story.php"]):
        story_id = _fb_query_value(query, "story_fbid")
        owner_id = _fb_query_value(query, "id")
        if story_id and _FB_TOKEN.fullmatch(story_id) and owner_id and _FB_ID.fullmatch(owner_id):
            extra = _fb_query_string(query, (("substory_index", r"\d{1,10}"),))
            query_string = f"story_fbid={story_id}&id={owner_id}" + (f"&{extra}" if extra else "")
            return ValidatedUrl(
                Platform.FACEBOOK,
                f"https://www.facebook.com/{segments[0]}?{query_string}",
                "post",
                original,
            )
        raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message=_FB_UNSUPPORTED, detail="permalink without story id")

    if "posts" in segments:
        index = segments.index("posts")
        if index + 1 < len(segments) and _FB_TOKEN.match(segments[index + 1]):
            path = "/".join(segments[: index + 2])
            return ValidatedUrl(Platform.FACEBOOK, f"https://www.facebook.com/{path}/", "post", original)

    raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message=_FB_UNSUPPORTED, detail=f"unsupported facebook path: {parts.path}")


def _normalize_linkedin(url: str, original: str, settings: Settings) -> ValidatedUrl:
    """Canonicalize public LinkedIn posts and guarded `/p/` short links."""
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    segments = [seg for seg in (parts.path or "/").split("/") if seg]

    if _host_matches(host, "lnkd.in"):
        if segments[:1] != ["p"]:
            raise MediaError(
                ErrorCode.UNSUPPORTED_CONTENT,
                message=(
                    "Only LinkedIn /p/ post short links are supported. Open the post in a browser "
                    "and copy its full linkedin.com URL instead."
                ),
                detail="unsupported lnkd.in path",
            )
        if len(segments) != 2 or not _LI_SHORT_CODE.fullmatch(segments[1]):
            raise MediaError(
                ErrorCode.INVALID_URL,
                message="That LinkedIn /p/ short link is not valid.",
                detail=f"bad lnkd.in post code: {parts.path!r}",
            )

        short_url = f"https://lnkd.in/p/{segments[1]}"

        def stop_at_public_post(candidate: str) -> bool:
            candidate_parts = urlsplit(candidate)
            candidate_path = (candidate_parts.path or "").lower()
            if any(marker in candidate_path for marker in ("/login", "/checkpoint", "/authwall")):
                raise MediaError(
                    ErrorCode.LOGIN_REQUIRED,
                    message=(
                        "LinkedIn shows this post only to signed-in visitors. Only public posts can be "
                        "processed, and we never collect accounts or session cookies."
                    ),
                    detail="LinkedIn short-link redirect returned a sign-in wall; no bypass attempted",
                )
            candidate_segments = [seg for seg in candidate_path.split("/") if seg]
            is_post = candidate_segments[:1] == ["posts"] and len(candidate_segments) >= 2
            is_feed_update = candidate_segments[:2] == ["feed", "update"] and len(candidate_segments) >= 3
            return is_post or is_feed_update

        resolved = resolve_redirects(
            short_url,
            is_allowed_host=lambda candidate_host: detect_platform(candidate_host, settings) is Platform.LINKEDIN,
            stop_when=stop_at_public_post,
        )
        resolved_host = (urlsplit(resolved).hostname or "").lower()
        if _host_matches(resolved_host, "lnkd.in"):
            raise MediaError(
                ErrorCode.CONTENT_UNAVAILABLE,
                message=(
                    "We could not resolve that LinkedIn short link to a public post. Open it in your "
                    "browser and copy the full linkedin.com URL instead."
                ),
                detail="lnkd.in did not produce a canonical LinkedIn post URL",
            )
        # Re-run the same canonical post validation as a directly pasted URL.
        # The resolver has already revalidated every redirect host and address.
        url = resolved
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        segments = [seg for seg in (parts.path or "/").split("/") if seg]

    if segments[:2] == ["feed", "update"] and len(segments) >= 3:
        urn = segments[2]
        if _LI_URN.match(urn):
            return ValidatedUrl(Platform.LINKEDIN, f"https://www.linkedin.com/feed/update/{urn}/", "post", original)
        raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message=_LI_UNSUPPORTED, detail="unsupported linkedin urn")

    if segments[:1] == ["posts"] and len(segments) >= 2:
        slug = segments[1]
        if _LI_SHARE_POST.search(slug):
            # New LinkedIn Copy Link destinations use -share-<id>-<suffix>.
            # Preserve this native yt-dlp form; the numeric share id is not
            # necessarily an activity URN and must not be rewritten as one.
            return ValidatedUrl(Platform.LINKEDIN, f"https://www.linkedin.com/posts/{slug}/", "post", original)
        activity = _LI_ACTIVITY.search(slug)
        if activity:
            # Canonicalize to the activity URN supported by yt-dlp's native
            # LinkedIn extractor. Some public /posts/ slugs have a short or
            # trailing suffix that its /posts/ matcher does not accept; leaving
            # those URLs unchanged silently falls through to Generic extraction
            # and can fail again when the download phase refreshes media URLs.
            urn = f"urn:li:activity:{activity.group('id')}"
            return ValidatedUrl(
                Platform.LINKEDIN,
                f"https://www.linkedin.com/feed/update/{urn}/",
                "post",
                original,
            )
        raise MediaError(
            ErrorCode.UNSUPPORTED_CONTENT,
            message=_LI_UNSUPPORTED,
            detail="linkedin post url without a supported activity or share id",
        )

    if segments[:1] == ["events"] and len(segments) >= 2 and _FB_ID.match(segments[1]):
        return ValidatedUrl(Platform.LINKEDIN, f"https://www.linkedin.com/events/{segments[1]}/", "post", original)

    if segments[:1] == ["pulse"] and len(segments) >= 2 and _FB_CODE.match(segments[1]):
        return ValidatedUrl(Platform.LINKEDIN, f"https://www.linkedin.com/pulse/{segments[1]}/", "post", original)

    raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message=_LI_UNSUPPORTED, detail=f"unsupported linkedin path: {parts.path}")


def _normalize_tiktok(url: str, original: str) -> ValidatedUrl:
    """Canonicalize one public TikTok video; do not resolve short links."""
    parts = urlsplit(url)
    segments = [segment for segment in (parts.path or "/").split("/") if segment]
    if (
        len(segments) >= 3
        and _TIKTOK_USER.fullmatch(segments[0])
        and segments[1] == "video"
        and _TIKTOK_ID.fullmatch(segments[2])
    ):
        canonical = f"https://www.tiktok.com/{segments[0]}/video/{segments[2]}/"
        return ValidatedUrl(Platform.TIKTOK, canonical, "video", original)
    raise MediaError(
        ErrorCode.UNSUPPORTED_CONTENT,
        message=(
            "Paste a link to a single TikTok video — profiles, photos, LIVE and short links "
            "are not supported."
        ),
        detail=f"unsupported tiktok path: {parts.path}",
    )


def normalize_url(raw: str, settings: Settings | None = None) -> ValidatedUrl:
    """Validate and normalize a user-supplied media URL.

    Raises MediaError with a structured code for anything unsupported or unsafe.
    """
    settings = settings or get_settings()
    # Structural validation first (no network), then the host allowlist, and only
    # then DNS — so arbitrary user-supplied hosts are never resolved.
    checked = check_url(raw, resolve_dns=False, owner_authorities=settings.owner_copy_hosts)
    platform = detect_platform(checked.host, settings)
    if platform in (None, Platform.GENERIC) and is_owner_copy(checked.url, settings):
        url = validate_owner_copy(checked.url, settings)
        assert_public_host(checked.host, urlsplit(url).port or 443)
        return ValidatedUrl(Platform.GENERIC, url, "media", raw.strip())
    if urlsplit(checked.url).port not in (None, 443 if checked.scheme == "https" else 80):
        raise MediaError(ErrorCode.BLOCKED_HOST, detail="non-default port outside owner copy")
    if platform is None:
        raise MediaError(
            ErrorCode.UNSUPPORTED_PLATFORM,
            detail=f"host not allowlisted: {checked.host}",
        )
    assert_public_host(checked.host, 443 if checked.scheme == "https" else 80)
    original = raw.strip()
    if platform is Platform.YOUTUBE:
        return _normalize_youtube(checked.url, original)
    if platform is Platform.INSTAGRAM:
        return _normalize_instagram(checked.url, original)
    if platform is Platform.PINTEREST:
        return _normalize_pinterest(checked.url, original, settings)
    if platform is Platform.FACEBOOK:
        return _normalize_facebook(checked.url, original)
    if platform is Platform.LINKEDIN:
        return _normalize_linkedin(checked.url, original, settings)
    if platform is Platform.TIKTOK:
        return _normalize_tiktok(checked.url, original)
    # Generic allowlisted host (opt-in via MEDIA_EXTRA_HOSTS).
    return ValidatedUrl(Platform.GENERIC, _clean(checked.url), "media", original)
