import { ImageResponse } from "next/og";
import { PLATFORM_LIST } from "@/lib/platforms";

export const alt = "MediaLift — download public video, audio and images";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Branded Open Graph card rendered at build time (no runtime cost). */
export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px",
          backgroundColor: "#F8F8F5",
          color: "#171A22",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: 18,
              border: "2px solid #5146E5",
              background: "#EFEDFF",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#5146E5",
              fontSize: 34,
              fontWeight: 700,
            }}
          >
            ↓
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              fontSize: 34,
              fontWeight: 700,
              letterSpacing: "-0.02em",
            }}
          >
            <span>Media</span>
            <span style={{ color: "#5146E5" }}>Lift</span>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          <div
            style={{
              fontSize: 74,
              lineHeight: 1.03,
              letterSpacing: "-0.035em",
              fontWeight: 700,
              maxWidth: 900,
            }}
          >
            Real formats. Real files. Nothing faked.
          </div>
          <div style={{ fontSize: 28, lineHeight: 1.4, color: "#58606F", maxWidth: 820 }}>
            {`Public ${PLATFORM_LIST.map((platform) => platform.name).join(", ")} media — extracted by a pinned yt-dlp engine, merged with FFmpeg, verified with ffprobe, deleted automatically.`}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 14,
            fontSize: 22,
            color: "#58606F",
            borderTop: "1px solid #E5E7EB",
            paddingTop: 26,
          }}
        >
          <span style={{ width: 10, height: 10, borderRadius: 5, background: "#16865B" }} />
          No accounts · No cookies · Temporary storage only
        </div>
      </div>
    ),
    size,
  );
}
