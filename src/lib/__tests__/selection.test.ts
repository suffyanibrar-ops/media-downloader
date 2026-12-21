import { describe, expect, it } from "vitest";

import type { FormatOption } from "@/lib/api-client";
import { isSelectionLocked, resolveSelection } from "@/lib/selection";

const video: FormatOption[] = [
  { id: "best", label: "Best available quality", kind: "video", container: "mp4" },
  { id: "p18", label: "360p · MP4 · one file", kind: "video", container: "mp4" },
];
const audio: FormatOption[] = [
  { id: "a-m4a", label: "Audio only · M4A", kind: "audio", container: "m4a" },
  { id: "a-mp3", label: "Audio only · MP3 (converted)", kind: "audio", container: "mp3" },
];
const image: FormatOption[] = [{ id: "img-0", label: "Source image", kind: "image", container: "jpg" }];

describe("resolveSelection", () => {
  it("handles media without any formats", () => {
    const state = resolveSelection([], "video", null);
    expect(state.kinds).toEqual([]);
    expect(state.visible).toEqual([]);
    expect(state.selected).toBeNull();
    expect(state.selectedId).toBeNull();
  });

  it("defaults to the best available option for the active kind", () => {
    const state = resolveSelection([...audio, ...video], "video", null);
    expect(state.kinds).toEqual(["video", "audio"]);
    expect(state.activeKind).toBe("video");
    expect(state.visible.map((option) => option.id)).toEqual(["best", "p18"]);
    expect(state.selectedId).toBe("best");
  });

  it("falls back to the first option when no 'best' option exists", () => {
    const state = resolveSelection([...video, ...audio], "audio", null);
    expect(state.activeKind).toBe("audio");
    expect(state.selectedId).toBe("a-m4a");
  });

  it("drops a selection that does not belong to the active kind", () => {
    const state = resolveSelection([...video, ...audio], "audio", "best");
    expect(state.selectedId).toBe("a-m4a");
    expect(state.selected?.kind).toBe("audio");
  });

  it("keeps a selection that is still visible", () => {
    const state = resolveSelection([...video, ...audio], "video", "p18");
    expect(state.selectedId).toBe("p18");
  });

  it("ignores a kind choice that has no options", () => {
    const state = resolveSelection(image, "audio", null);
    expect(state.kinds).toEqual(["image"]);
    expect(state.activeKind).toBe("image");
    expect(state.selectedId).toBe("img-0");
  });

  it("is stable when called repeatedly with its own output", () => {
    const first = resolveSelection([...video, ...audio], "audio", null);
    const second = resolveSelection([...video, ...audio], first.activeKind, first.selectedId);
    expect(second).toEqual(first);
  });

  it("drops the previous gallery item selection and keeps original item indexes", () => {
    const firstItem: FormatOption[] = [
      { id: "e1-a128", label: "Source audio", kind: "audio", container: "m4a", itemIndex: 1 },
    ];
    const secondItem: FormatOption[] = [
      { id: "e2-f720", label: "Source video", kind: "video", container: "mp4", itemIndex: 2 },
    ];
    const first = resolveSelection(firstItem, "video", null);
    expect(first.selected?.id).toBe("e1-a128");

    const second = resolveSelection(secondItem, first.activeKind, first.selectedId);
    expect(second.activeKind).toBe("video");
    expect(second.selected).toMatchObject({ id: "e2-f720", itemIndex: 2 });
    expect(second.selectedId).not.toBe(first.selectedId);
  });
});

describe("isSelectionLocked", () => {
  it("allows selection only while the job is ready and unchanged", () => {
    expect(isSelectionLocked("ready", "ready")).toBe(false);
  });

  it.each([
    ["downloading", "ready"],
    ["ready", "downloading"],
    ["ready", "processing"],
    ["ready", "completed"],
    ["completed", "completed"],
  ] as const)("locks phase %s with job status %s", (phase, status) => {
    expect(isSelectionLocked(phase, status)).toBe(true);
  });
});
