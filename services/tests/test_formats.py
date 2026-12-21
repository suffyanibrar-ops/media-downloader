from __future__ import annotations

import dataclasses

from media_core.formats import build_formats, find_option, is_valid_selector


def with_ffmpeg(settings):
    """Format-only fixture: no subprocess is executed by build_formats."""
    return dataclasses.replace(settings, ffmpeg="/test/ffmpeg", ffprobe="/test/ffprobe")


def test_only_reported_formats_become_options(sample_info, settings):
    options = build_formats(sample_info, with_ffmpeg(settings))
    ids = [option["id"] for option in options]
    assert ids[0] == "best"
    assert {"v1080", "v720", "p18", "a-m4a", "a-opus", "a-mp3"} <= set(ids)
    assert not any("sb0" in option.get("selector", "") for option in options)
    assert all(is_valid_selector(option["selector"]) for option in options)


def test_merged_resolution_options_use_concrete_stream_ids(sample_info, settings):
    options = build_formats(sample_info, with_ffmpeg(settings))
    v1080 = find_option(options, "v1080")
    assert v1080 is not None
    assert v1080["selector"] == "137+140"
    assert v1080["kind"] == "video"
    assert v1080["container"] == "mp4"
    assert v1080["requiresMerge"] is True
    assert v1080["requiresTranscode"] is False
    # 137 has an exact size and 140 an exact size -> labelled as an estimate anyway.
    assert v1080["sizeBytes"] == 43_000_000
    assert v1080["sizeIsEstimate"] is True

    v720 = find_option(options, "v720")
    assert v720 is not None and v720["selector"] == "136+140"


def test_progressive_option_needs_no_processing(sample_info, settings):
    p18 = find_option(build_formats(sample_info, settings), "p18")
    assert p18 is not None
    assert p18["requiresMerge"] is False and p18["requiresTranscode"] is False
    assert p18["container"] == "mp4"
    assert p18["sizeBytes"] == 6_000_000
    assert p18["sizeIsEstimate"] is False


def test_audio_options_and_mp3_requires_ffmpeg(sample_info, settings, settings_no_ffmpeg):
    ffmpeg_options = build_formats(sample_info, with_ffmpeg(settings))
    assert find_option(ffmpeg_options, "a-m4a")["selector"] == "140"
    assert find_option(ffmpeg_options, "a-opus")["selector"] == "251"
    mp3 = find_option(ffmpeg_options, "a-mp3")
    assert mp3 is not None
    assert mp3["requiresTranscode"] is True and mp3["convertTo"] == "mp3"
    assert mp3["labelKind"] == "converted"
    assert "MP3" in mp3["label"] and "converted" in mp3["label"].lower()

    without_ffmpeg = build_formats(sample_info, settings_no_ffmpeg)
    assert find_option(without_ffmpeg, "a-mp3") is None
    assert find_option(without_ffmpeg, "a-m4a") is not None


def test_merge_options_are_not_offered_without_ffmpeg(sample_info, settings_no_ffmpeg):
    options = build_formats(sample_info, settings_no_ffmpeg)
    assert find_option(options, "v1080") is None
    assert find_option(options, "p18") is not None
    assert all(not option["requiresMerge"] for option in options)


def test_height_cap_is_respected(sample_info, settings):
    capped = dataclasses.replace(settings, max_height=480)
    options = build_formats(sample_info, capped)
    assert find_option(options, "v1080") is None
    assert find_option(options, "v720") is None
    assert find_option(options, "best")["height"] == 480 or find_option(options, "best")["height"] == 360


def test_image_formats_are_offered_as_source_images(settings):
    info = {
        "title": "Pin",
        "formats": [
            {"format_id": "0", "ext": "jpg", "width": 1200, "height": 1800, "filesize": 250_000},
            {"format_id": "1", "ext": "jpg", "width": 600, "height": 900, "filesize": 90_000},
        ],
    }
    options = build_formats(info, settings)
    assert [option["kind"] for option in options] == ["image", "image"]
    assert options[0]["label"].startswith("1200 × 1800")
    assert options[0]["container"] == "jpg"


def test_gallery_item_options_are_prefixed_and_addressable(sample_info, settings):
    info = {
        "title": "Carousel",
        "formats": [
            {"format_id": "0", "ext": "jpg", "width": 1080, "height": 1350, "filesize": 200_000},
        ],
    }
    options = build_formats(info, settings, item_index=2)
    assert options[0]["id"] == "e2-img-0"
    assert options[0]["itemIndex"] == 2


def test_selector_validation_rejects_shell_metacharacters():
    assert is_valid_selector("137+140") is True
    assert is_valid_selector("bestvideo[height<=1080]+bestaudio") is True
    assert is_valid_selector("137; rm -rf /") is False
    assert is_valid_selector("$(whoami)") is False
    assert is_valid_selector("") is False


def test_best_option_selector_matches_its_displayed_streams(sample_info, settings):
    option = find_option(build_formats(sample_info, with_ffmpeg(settings)), "best")

    assert option["selector"] == "137+140"
    assert option["container"] == "mp4"
    assert option["sizeBytes"] == 43_000_000
    assert option["requiresMerge"] is True
    assert "H.264" in option["codecs"] and "AAC" in option["codecs"]


def test_opus_only_merge_uses_the_actual_audio_stream_and_container(sample_info, settings):
    sample_info["formats"] = [
        fmt for fmt in sample_info["formats"] if fmt["format_id"] in ("137", "251")
    ]
    options = build_formats(sample_info, with_ffmpeg(settings))

    for option_id in ("best", "v1080"):
        option = find_option(options, option_id)
        assert option["selector"] == "137+251"
        assert option["container"] == "mkv"
        assert option["sizeBytes"] == 44_000_000
        assert "Opus" in option["codecs"]


def test_best_option_supports_a_progressive_source_without_dimensions(settings):
    options = build_formats(
        {
            "formats": [
                {
                    "format_id": "hd",
                    "url": "https://video.xx.fbcdn.net/public.mp4",
                    "ext": "mp4",
                    "vcodec": "avc1",
                    "acodec": "mp4a",
                }
            ]
        },
        with_ffmpeg(settings),
    )

    option = find_option(options, "best")
    assert option["selector"] == "hd"
    assert option["container"] == "mp4"
    assert option["height"] is None
    assert option["requiresMerge"] is False
    assert "AAC" in option["codecs"]


def test_display_cap_preserves_every_audio_option(settings):
    formats = [
        {
            "format_id": f"v{height}",
            "ext": "mp4",
            "vcodec": "avc1",
            "acodec": "none",
            "height": height,
            "tbr": 1_000,
        }
        for height in (2160, 1440, 1080, 720, 480, 360)
    ]
    formats.extend(
        {
            "format_id": f"p{height}",
            "ext": "mp4",
            "vcodec": "avc1",
            "acodec": "mp4a",
            "height": height,
            "tbr": 500,
        }
        for height in (720, 480, 360)
    )
    formats.extend(
        [
            {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128},
            {"format_id": "251", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": 160},
        ]
    )

    options = build_formats({"formats": formats}, with_ffmpeg(settings))
    ids = {option["id"] for option in options}

    assert len(options) == 12
    assert {"a-m4a", "a-opus", "a-mp3"} <= ids
    assert "pp360" not in ids
