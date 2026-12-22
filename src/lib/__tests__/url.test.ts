import { describe, expect, it } from "vitest";

import { detectPlatform, peekPlatform, validateMediaUrl } from "@/lib/url";

function normalized(raw: string): string {
  const result = validateMediaUrl(raw);
  if (!result.ok) throw new Error(`expected valid url, got ${result.code}: ${result.message}`);
  return result.value.normalizedUrl;
}

describe("platform detection", () => {
  it("recognises allowlisted hosts and rejects lookalikes", () => {
    expect(detectPlatform("www.youtube.com")).toBe("youtube");
    expect(detectPlatform("youtu.be")).toBe("youtube");
    expect(detectPlatform("m.youtube.com")).toBe("youtube");
    expect(detectPlatform("www.instagram.com")).toBe("instagram");
    expect(detectPlatform("de.pinterest.com")).toBe("pinterest");
    expect(detectPlatform("pin.it")).toBe("pinterest");
    expect(detectPlatform("www.facebook.com")).toBe("facebook");
    expect(detectPlatform("fb.watch")).toBe("facebook");
    expect(detectPlatform("m.facebook.com")).toBe("facebook");
    expect(detectPlatform("www.linkedin.com")).toBe("linkedin");
    expect(detectPlatform("lnkd.in")).toBe("linkedin");
    expect(detectPlatform("www.youtube.com.evil.com")).toBeNull();
    expect(detectPlatform("notyoutube.com")).toBeNull();
    expect(detectPlatform("localhost")).toBeNull();
    expect(detectPlatform("www.facebook.com.evil.com")).toBeNull();
    expect(detectPlatform("notlinkedin.com")).toBeNull();
    expect(detectPlatform("cdn.example.com")).toBeNull();
  });

  it("supports opt-in extra hosts", () => {
    expect(detectPlatform("media.example.com")).toBeNull();
    expect(detectPlatform("media.example.com", ["media.example.com"])).toBe("generic");
  });
});

describe("browser-deferred host authorization", () => {
  const browserOptions = { deferHostAuthorization: true } as const;

  it("lets an unlisted public host reach the authoritative API", () => {
    expect(validateMediaUrl("https://vimeo.com/123456789")).toMatchObject({
      ok: false,
      code: "UNSUPPORTED_PLATFORM",
    });
    expect(validateMediaUrl("https://media.example.org/watch?id=42", [], browserOptions)).toMatchObject({
      ok: true,
      value: {
        platform: "generic",
        normalizedUrl: "https://media.example.org/watch?id=42",
      },
    });
  });

  it("still rejects credential, IP, localhost and port ambiguity locally", () => {
    for (const raw of [
      "https://user:secret@media.example.org@evil.test/watch",
      "http://127.0.0.1:3000/internal",
      "http://[::1]/internal",
      "https://localhost/internal",
      "https://media.example.org:8443/watch",
    ]) {
      expect(validateMediaUrl(raw, [], browserOptions).ok).toBe(false);
    }
  });

  it("does not relax validation for recognized platforms", () => {
    expect(validateMediaUrl("https://www.youtube.com/", [], browserOptions)).toMatchObject({
      ok: false,
      code: "UNSUPPORTED_CONTENT",
    });
  });
});

describe("URL normalization", () => {
  it("normalizes every supported YouTube form to a watch URL", () => {
    const expected = "https://www.youtube.com/watch?v=abcdefghijk";
    for (const raw of [
      "https://www.youtube.com/watch?v=abcdefghijk",
      "https://youtu.be/abcdefghijk?t=42",
      "https://www.youtube.com/shorts/abcdefghijk?feature=share",
      "https://m.youtube.com/watch?v=abcdefghijk&list=PL1234567890abcdef",
      "https://www.youtube.com/live/abcdefghijk",
      "https://www.youtube.com/embed/abcdefghijk",
      "youtube.com/watch?v=abcdefghijk",
      "  https://www.youtube.com/watch?v=abcdefghijk  ",
    ]) {
      expect(normalized(raw)).toBe(expected);
    }
  });

  it("preserves the YouTube video ID and drops the share tracking parameter", () => {
    expect(normalized("https://youtu.be/e5ExoaAJtxc?si=uizdfYYGg7RmSupG")).toBe(
      "https://www.youtube.com/watch?v=e5ExoaAJtxc",
    );
  });

  it("keeps playlists addressable", () => {
    expect(normalized("https://www.youtube.com/playlist?list=PL1234567890abcdef")).toBe(
      "https://www.youtube.com/playlist?list=PL1234567890abcdef",
    );
    expect(validateMediaUrl("https://www.youtube.com/playlist?list=PL1234567890abcdef")).toMatchObject({
      ok: true,
      value: { kind: "playlist" },
    });
  });

  it("normalizes Instagram posts and Reels", () => {
    expect(normalized("https://www.instagram.com/reel/AbCdEf12345/?igsh=abc")).toBe(
      "https://www.instagram.com/reel/AbCdEf12345/",
    );
    expect(normalized("https://instagram.com/p/AbCdEf12345")).toBe(
      "https://www.instagram.com/p/AbCdEf12345/",
    );
    expect(validateMediaUrl("https://www.instagram.com/p/AbCdEf12345/")).toMatchObject({
      ok: true,
      value: { kind: "post" },
    });
  });

  it("normalizes Facebook videos, Reels, short links and posts", () => {
    expect(normalized("https://www.facebook.com/watch/?v=10153231379946729")).toBe(
      "https://www.facebook.com/watch/?v=10153231379946729",
    );
    expect(normalized("https://www.facebook.com/watch?v=10153231379946729&ref=sharing")).toBe(
      "https://www.facebook.com/watch/?v=10153231379946729",
    );
    expect(normalized("https://www.facebook.com/reel/1943984979901727")).toBe(
      "https://www.facebook.com/reel/1943984979901727/",
    );
    expect(normalized("https://fb.watch/abc123XYZ/")).toBe("https://fb.watch/abc123XYZ/");
    expect(normalized("https://www.facebook.com/share/r/AbCd1234/")).toBe(
      "https://www.facebook.com/share/r/AbCd1234/",
    );
    expect(normalized("https://www.facebook.com/share/p/1Mgke8vaG8/")).toBe(
      "https://www.facebook.com/share/p/1Mgke8vaG8/",
    );
    expect(normalized("https://www.facebook.com/share/v/AbCd1234/")).toBe(
      "https://www.facebook.com/share/v/AbCd1234/",
    );
    expect(normalized("https://www.facebook.com/reel.php?v=1943984979901727")).toBe(
      "https://www.facebook.com/reel/1943984979901727/",
    );
    expect(normalized("https://www.facebook.com/nasa/videos/10153231379946729/")).toBe(
      "https://www.facebook.com/nasa/videos/10153231379946729/",
    );
    expect(
      normalized("https://m.facebook.com/nasa/videos/pcb.1234567890/10153231379946729/?ref=share"),
    ).toBe("https://www.facebook.com/nasa/videos/pcb.1234567890/10153231379946729/");
    expect(normalized("https://www.facebook.com/nasa/videos/pfbid0AbCdEf12345/")).toBe(
      "https://www.facebook.com/nasa/videos/pfbid0AbCdEf12345/",
    );
    expect(
      normalized("https://www.facebook.com/photo/?fbid=1580109494162175&set=a.123&id=100000000000000&type=3&utm_source=share"),
    ).toBe("https://www.facebook.com/photo/?fbid=1580109494162175&id=100000000000000&set=a.123&type=3");
    expect(normalized("https://www.facebook.com/photo.php?fbid=1580109494162175")).toBe(
      "https://www.facebook.com/photo/?fbid=1580109494162175",
    );
    expect(
      normalized("https://www.facebook.com/permalink.php?story_fbid=1234567890&id=100000000000000"),
    ).toBe("https://www.facebook.com/permalink.php?story_fbid=1234567890&id=100000000000000");
    expect(
      normalized("https://m.facebook.com/story.php?story_fbid=1234567890&id=100000000000000&substory_index=2&ref=share"),
    ).toBe("https://www.facebook.com/story.php?story_fbid=1234567890&id=100000000000000&substory_index=2");
    expect(
      normalized(
        "https://www.facebook.com/lidlbulgaria/posts/pfbid0MW5S6ETQoHH2i63SNLUwdG7SoeKyrQvvHz1zh4MyGKxzgR3RwHepLS43wVPeS49Rl?rdid=1",
      ),
    ).toBe(
      "https://www.facebook.com/lidlbulgaria/posts/pfbid0MW5S6ETQoHH2i63SNLUwdG7SoeKyrQvvHz1zh4MyGKxzgR3RwHepLS43wVPeS49Rl/",
    );
  });

  it("normalizes LinkedIn posts and feed updates", () => {
    expect(
      normalized("https://www.linkedin.com/feed/update/urn:li:activity:7215634000000000000/?utm_source=share"),
    ).toBe("https://www.linkedin.com/feed/update/urn:li:activity:7215634000000000000/");
    expect(normalized("https://www.linkedin.com/feed/update/urn:li:ugcPost:7215634000000000000/")).toBe(
      "https://www.linkedin.com/feed/update/urn:li:ugcPost:7215634000000000000/",
    );
    expect(
      normalized(
        "https://www.linkedin.com/posts/jane-doe_product-launch-activity-7215634000000000000-AbCd?utm_source=share",
      ),
    ).toBe("https://www.linkedin.com/feed/update/urn:li:activity:7215634000000000000/");
    expect(
      normalized(
        "https://www.linkedin.com/posts/nasa_the-universe-is-calling-apply-to-be-a-nasa-activity-7170837163293532160-KxO-",
      ),
    ).toBe("https://www.linkedin.com/feed/update/urn:li:activity:7170837163293532160/");
    expect(
      normalized(
        "https://www.linkedin.com/posts/frequently-asked-questions-1-share-7536459797425164288-Jk1z/?utm_source=share",
      ),
    ).toBe("https://www.linkedin.com/posts/frequently-asked-questions-1-share-7536459797425164288-Jk1z/");
    expect(normalized("https://lnkd.in/p/deVC9aDa?utm_source=share")).toBe("https://lnkd.in/p/deVC9aDa");
    expect(normalized("https://lnkd.in/p/gmVX-B74/")).toBe("https://lnkd.in/p/gmVX-B74");
    expect(normalized("https://lnkd.in/p/dU_hfctq")).toBe("https://lnkd.in/p/dU_hfctq");
    expect(validateMediaUrl("https://www.linkedin.com/feed/update/urn:li:activity:7215634000000000000/")).toMatchObject({
      ok: true,
      value: { platform: "linkedin", kind: "post" },
    });
  });

  it("preserves the complete validated query for opt-in generic media", () => {
    expect(
      validateMediaUrl("https://media.example.com/watch/123?video=abc&utm_source=share", ["media.example.com"]),
    ).toMatchObject({
      ok: true,
      value: {
        platform: "generic",
        normalizedUrl: "https://media.example.com/watch/123?video=abc&utm_source=share",
      },
    });
  });

  it("normalizes Pinterest Pins across regional hosts", () => {
    expect(normalized("https://www.pinterest.com/pin/123456789012345678/")).toBe(
      "https://www.pinterest.com/pin/123456789012345678/",
    );
    expect(normalized("https://de.pinterest.com/pin/1234567890/?nic=1")).toBe(
      "https://www.pinterest.com/pin/1234567890/",
    );
    expect(normalized("https://pin.it/AbCdEf123")).toBe("https://pin.it/AbCdEf123");
    expect(normalized("https://pin.it/L5_GtHW")).toBe("https://pin.it/L5_GtHW");
    expect(normalized("https://pin.it/abc-def12")).toBe("https://pin.it/abc-def12");
    expect(normalized("https://www.pinterest.com/pin/blue-lagoon--2885187256207927/")).toBe(
      "https://www.pinterest.com/pin/2885187256207927/",
    );
    expect(normalized("https://pinterest.co.uk/pin/1234567890/")).toBe(
      "https://www.pinterest.com/pin/1234567890/",
    );
  });
});

describe("rejection of unsafe or unsupported input", () => {
  it.each([
    ["", "INVALID_URL"],
    ["   ", "INVALID_URL"],
    ["not a url", "INVALID_URL"],
    ["javascript:alert(1)", "INVALID_URL"],
    ["data:text/html;base64,PHNjcmlwdD4=", "INVALID_URL"],
    ["file:///etc/passwd", "INVALID_URL"],
    ["ftp://www.youtube.com/watch?v=abcdefghijk", "INVALID_URL"],
    ["https://user:pass@www.youtube.com/watch?v=abcdefghijk", "INVALID_URL"],
    ["http://127.0.0.1/watch?v=abcdefghijk", "BLOCKED_HOST"],
    ["http://169.254.169.254/latest/meta-data/", "BLOCKED_HOST"],
    ["http://[::1]:3000/", "BLOCKED_HOST"],
    ["http://localhost:3000/", "BLOCKED_HOST"],
    ["https://www.youtube.com:8443/watch?v=abcdefghijk", "BLOCKED_HOST"],
    ["http://www.youtube.com:443/watch?v=abcdefghijk", "BLOCKED_HOST"],
    ["https://www.youtube.com:80/watch?v=abcdefghijk", "BLOCKED_HOST"],
    ["http://media.example.com:443/watch/123", "BLOCKED_HOST"],
    ["https://media.example.com:80/watch/123", "BLOCKED_HOST"],
    ["http://metadata.google.internal/computeMetadata/v1/", "BLOCKED_HOST"],
    ["https://www.youtube.com.evil.com/watch?v=abcdefghijk", "UNSUPPORTED_PLATFORM"],
    ["https://vimeo.com/123456789", "UNSUPPORTED_PLATFORM"],
    ["https://www.youtube.com/channel/UCabcdefghijk", "UNSUPPORTED_CONTENT"],
    ["https://www.youtube.com/results?search_query=music", "UNSUPPORTED_CONTENT"],
    ["https://www.instagram.com/", "UNSUPPORTED_CONTENT"],
    ["https://www.instagram.com/stories/someone/123/", "LOGIN_REQUIRED"],
    ["https://www.pinterest.com/board/my-board/", "UNSUPPORTED_CONTENT"],
    ["https://pin.it/abc", "INVALID_URL"],
    ["https://pin.it/abc!", "INVALID_URL"],
    ["https://pin.it/AbCdEf123/extra", "INVALID_URL"],
    ["https://www.facebook.com/nasa", "UNSUPPORTED_CONTENT"],
    ["https://www.facebook.com/groups/123456789", "UNSUPPORTED_CONTENT"],
    ["https://www.facebook.com/watch/", "UNSUPPORTED_CONTENT"],
    ["https://www.facebook.com/photo/", "UNSUPPORTED_CONTENT"],
    ["https://www.linkedin.com/in/jane-doe", "UNSUPPORTED_CONTENT"],
    ["https://www.linkedin.com/company/acme/", "UNSUPPORTED_CONTENT"],
    ["https://www.linkedin.com/posts/johndoe", "UNSUPPORTED_CONTENT"],
    ["https://lnkd.in/AbCdEfG", "UNSUPPORTED_CONTENT"],
    ["https://lnkd.in/p/", "INVALID_URL"],
    ["https://lnkd.in/p/bad!", "INVALID_URL"],
    ["https://lnkd.in/p/deVC9aDa/extra", "INVALID_URL"],
    [`https://lnkd.in/p/${"a".repeat(65)}`, "INVALID_URL"],
  ])("rejects %j with %s", (raw, code) => {
    const result = validateMediaUrl(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe(code);
    expect(peekPlatform(raw)).toBeNull();
  });

  it("rejects oversized input", () => {
    const result = validateMediaUrl(`https://www.youtube.com/watch?v=${"a".repeat(3000)}`);
    expect(result.ok).toBe(false);
  });

  it("peeks the platform of a valid link", () => {
    expect(peekPlatform("https://www.youtube.com/watch?v=abcdefghijk")).toBe("youtube");
  });
});
