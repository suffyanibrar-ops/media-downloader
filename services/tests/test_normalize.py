from __future__ import annotations

import copy
import dataclasses

import pytest

from media_core.errors import ErrorCode, MediaError
from media_core.normalize import normalize_media, safe_https_url, safe_text
from media_core.platforms import Platform


def test_metadata_is_sanitized(sample_info, settings, validated):
    media = normalize_media(sample_info, Platform.YOUTUBE, validated, settings)
    assert "<script>" not in media["title"]
    assert "\x07" not in media["title"]
    assert media["title"].startswith("Test Video")
    assert media["creator"] == "Test Channel"
    assert media["durationSeconds"] == 212
    assert media["thumbnailUrl"].startswith("https://i.ytimg.com/")
    assert media["kind"] == "video"
    assert media["isPlaylist"] is False


def test_safe_text_and_url_helpers():
    assert safe_text("  hello \n world  ") == "hello world"
    assert safe_text("<b>bold</b>") == "bold"
    assert safe_text(None) is None
    assert safe_text("x" * 400)[:1] == "x" and len(safe_text("x" * 400)) == 300
    assert safe_https_url("javascript:alert(1)") is None
    assert safe_https_url("http://127.0.0.1/steal") is None
    assert safe_https_url("https://i.ytimg.com/vi/x/hq.jpg") == "https://i.ytimg.com/vi/x/hq.jpg"
    assert safe_https_url(None) is None


def test_safe_text_enforces_javascript_utf16_limits_without_splitting_emoji():
    result = safe_text("🤹" * 301, limit=600)
    assert result == "🤹" * 300
    assert len(result.encode("utf-16-le")) // 2 == 600
    assert safe_text("aaa🤹x", limit=4) == "aaa"


def test_safe_text_removes_lone_surrogates_before_cross_runtime_transport():
    assert safe_text("ok\ud800x") == "okx"


def test_live_streams_are_rejected(sample_info, settings, validated):
    info = copy.deepcopy(sample_info)
    info["live_status"] = "is_live"
    with pytest.raises(MediaError) as excinfo:
        normalize_media(info, Platform.YOUTUBE, validated, settings)
    assert excinfo.value.code == ErrorCode.UNSUPPORTED_CONTENT


def test_duration_limit_is_enforced(sample_info, settings, validated):
    info = copy.deepcopy(sample_info)
    info["duration"] = 99_999
    with pytest.raises(MediaError) as excinfo:
        normalize_media(info, Platform.YOUTUBE, validated, settings)
    assert excinfo.value.code == ErrorCode.DURATION_LIMIT


def test_playlist_is_bounded_and_entries_link_back(settings, validated):
    info = {
        "_type": "playlist",
        "title": "My playlist",
        "playlist_count": 250,
        "entries": [
            {"id": "abcdefghijk", "title": "One", "duration": 100, "url": "abcdefghijk"},
            {"id": "bcdefghijkl", "title": "Two", "duration": 200, "url": "bcdefghijkl"},
        ]
        + [{"id": "cdefghijklm", "title": f"N{i}", "duration": 10, "url": "cdefghijklm"} for i in range(200)],
    }
    media = normalize_media(info, Platform.YOUTUBE, validated, settings)
    assert media["isPlaylist"] is True
    assert media["itemCount"] == 250
    assert media["unavailableItemCount"] == 250 - settings.max_playlist_items
    assert len(media["items"]) == settings.max_playlist_items
    assert media["items"][0]["entryUrl"] == "https://www.youtube.com/watch?v=abcdefghijk"
    assert media["formats"] == []


def test_gallery_items_keep_their_own_formats(settings, validated):
    info = {
        "title": "Carousel post",
        "entries": [
            {"title": "Image 1", "formats": [{"format_id": "0", "ext": "jpg", "width": 1080, "height": 1350, "filesize": 200_000}]},
            {
                "title": "Video 2",
                "duration": 12,
                "formats": [
                    {"format_id": "v", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a", "height": 720, "width": 1280, "filesize": 2_000_000}
                ],
            },
        ],
    }
    media = normalize_media(info, Platform.INSTAGRAM, validated, settings)
    assert media["kind"] == "gallery"
    assert media["itemCount"] == 2
    assert media["formats"] == []
    assert media["items"][0]["kind"] == "image"
    assert media["items"][0]["formats"][0]["id"] == "e0-img-0"
    assert media["items"][1]["kind"] == "video"
    video_ids = [option["id"] for option in media["items"][1]["formats"]]
    assert "e1-best" in video_ids and "e1-pv" in video_ids
    progressive = next(option for option in media["items"][1]["formats"] if option["id"] == "e1-pv")
    assert progressive["requiresMerge"] is False and progressive["height"] == 720


def test_gallery_omits_unavailable_entries_and_preserves_audio_and_indexes(settings, validated):
    info = {
        "title": "Mixed carousel",
        "entries": [
            {"title": "Unavailable", "formats": []},
            {
                "title": "Audio item",
                "formats": [
                    {"format_id": "a", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128}
                ],
            },
            {
                "title": "Image item",
                "formats": [{"format_id": "i", "ext": "jpg", "width": 1080, "height": 1350}],
            },
        ],
    }
    media = normalize_media(info, Platform.INSTAGRAM, validated, settings)
    assert media["kind"] == "gallery"
    assert [item["index"] for item in media["items"]] == [1, 2]
    assert [item["kind"] for item in media["items"]] == ["audio", "image"]
    assert media["items"][0]["formats"][0]["itemIndex"] == 1
    assert media["itemCount"] == 3
    assert media["unavailableItemCount"] == 1
    assert all(item["formats"] for item in media["items"])


def test_null_gallery_entries_do_not_compact_original_indexes(settings, validated):
    media = normalize_media(
        {
            "title": "Carousel with unavailable source positions",
            "entries": [
                None,
                {
                    "title": "Audio item",
                    "formats": [
                        {"format_id": "a", "ext": "m4a", "vcodec": "none", "acodec": "mp4a"}
                    ],
                },
                None,
                {
                    "title": "Image item",
                    "formats": [{"format_id": "i", "ext": "jpg", "width": 800, "height": 600}],
                },
            ],
        },
        Platform.INSTAGRAM,
        validated,
        settings,
    )
    assert [item["index"] for item in media["items"]] == [1, 3]
    assert media["items"][0]["formats"][0]["id"].startswith("e1-")
    assert media["items"][1]["formats"][0]["id"].startswith("e3-")
    assert media["itemCount"] == 4
    assert media["unavailableItemCount"] == 2


def test_gallery_detection_looks_beyond_first_three_entries(settings, validated):
    entries = [{"title": f"Unavailable {index}", "formats": []} for index in range(3)]
    entries.append(
        {
            "title": "Later image",
            "formats": [{"format_id": "i", "ext": "jpg", "width": 800, "height": 600}],
        }
    )
    media = normalize_media({"title": "Delayed gallery", "entries": entries}, Platform.PINTEREST, validated, settings)
    assert media["kind"] == "gallery"
    assert media["isPlaylist"] is False
    assert [item["index"] for item in media["items"]] == [3]
    assert media["unavailableItemCount"] == 3


def test_direct_cdn_url_does_not_turn_an_empty_gallery_into_a_playlist(settings, validated):
    with pytest.raises(MediaError) as excinfo:
        normalize_media(
            {
                "title": "Unavailable image post",
                "entries": [{"title": "Gone", "url": "https://i.pinimg.com/originals/gone.jpg"}],
            },
            Platform.PINTEREST,
            validated,
            settings,
        )
    assert excinfo.value.code == ErrorCode.UNSUPPORTED_CONTENT


def test_gallery_with_no_usable_entries_is_rejected(settings, validated):
    with pytest.raises(MediaError) as excinfo:
        normalize_media(
            {"title": "Empty gallery", "entries": [{"title": "One", "formats": []}]},
            Platform.INSTAGRAM,
            validated,
            settings,
        )
    assert excinfo.value.code == ErrorCode.UNSUPPORTED_CONTENT


def test_empty_formats_raise_unsupported_content(settings, validated):
    info = {"title": "Nothing here", "formats": [{"format_id": "x", "ext": "mhtml", "vcodec": "none", "acodec": "none"}]}
    with pytest.raises(MediaError) as excinfo:
        normalize_media(info, Platform.PINTEREST, validated, settings)
    assert excinfo.value.code == ErrorCode.UNSUPPORTED_CONTENT
