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
