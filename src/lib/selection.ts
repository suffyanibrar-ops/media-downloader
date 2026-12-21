import type { FormatOption, JobDto } from "@/lib/api-client";

export const KIND_ORDER = ["video", "audio", "image"] as const;
export type FormatKind = FormatOption["kind"];

export const KIND_LABELS: Record<FormatKind, string> = {
  video: "Video",
  audio: "Audio",
  image: "Image",
};

export function isSelectionLocked(
  phase: "extracting" | "ready" | "downloading" | "completed" | "error",
  status: JobDto["status"],
): boolean {
  return (
    phase === "downloading" ||
    phase === "completed" ||
    status === "downloading" ||
    status === "processing" ||
    status === "completed"
  );
}

export type SelectionState = {
  kinds: FormatKind[];
  activeKind: FormatKind;
  visible: FormatOption[];
  selectedId: string | null;
  selected: FormatOption | null;
};

/**
 * Resolve the visible format list and the effective selection in one pure step.
 *
 * Doing this during render (instead of syncing state in effects) means there is
 * never an intermediate frame where the selected option is not part of the
 * visible group, and the rules are unit-testable without a DOM.
 */
export function resolveSelection(
  formats: FormatOption[],
  kindChoice: FormatKind,
  selectedId: string | null,
): SelectionState {
  const kinds = KIND_ORDER.filter((kind) => formats.some((option) => option.kind === kind));
  const activeKind = kinds.includes(kindChoice) ? kindChoice : (kinds[0] ?? "video");
  const visible = formats.filter((option) => option.kind === activeKind);
  const kept = selectedId && visible.some((option) => option.id === selectedId) ? selectedId : null;
  // Default to the "best available" option for the active kind, else the first.
  const fallback = visible.find((option) => option.id.endsWith("best")) ?? visible[0] ?? null;
  const selected = (kept && visible.find((option) => option.id === kept)) || fallback;
  return { kinds, activeKind, visible, selectedId: selected?.id ?? null, selected };
}
