export type FaqEntry = { question: string; answer: string };

export const FAQ: FaqEntry[] = [
  {
    question: "Which links can MediaLift actually process?",
    answer:
      "Public YouTube videos, Shorts and playlists; public Instagram Reels, video posts, image posts and carousels; Pinterest image or video Pins; public Facebook videos, Reels and posts; and public LinkedIn posts. The link is validated against a strict host allowlist before any request is made, and every redirect is re-validated.",
  },
  {
    question: "Why does an Instagram link say it needs a login?",
    answer:
      "Instagram increasingly serves posts only to signed-in sessions. We never ask for passwords and never reuse browser cookies, so when Instagram demands a session we stop and tell you. That is a platform restriction, not a bug we hide.",
  },
  {
    question: "Does it convert everything to MP4 or MP3?",
    answer:
      "No. By default the file keeps the container and codecs the source published, and separate video and audio streams are merged with FFmpeg using stream copy. Conversion happens only when you pick an option that is explicitly labelled “Converted”.",
  },
  {
    question: "Why do some formats say “size unknown”?",
    answer:
      "The extractor only reports sizes it was given. Where a source omits them we say “size unknown” instead of guessing. Estimated sizes are marked with a tilde.",
  },
  {
    question: "Do Facebook photos and LinkedIn posts work?",
    answer:
      "They work when the platform serves the page to a signed-out visitor. Videos and Reels are handled by the maintained yt-dlp extractors; photo and text posts are read from the link-preview metadata the public page publishes. Both platforms frequently hide non-video content behind a sign-in wall — when that happens we say so instead of asking for an account or cookies.",
  },
  {
    question: "Are lnkd.in short links supported?",
    answer:
      "Public LinkedIn /p/ post short links are resolved with bounded redirects, and every destination is revalidated. Other lnkd.in forms are not supported. If a post requires a session or the short link cannot be resolved, open it in your browser and paste its full linkedin.com /posts/… or /feed/update/urn:li:activity:… URL instead.",
  },
  {
    question: "Can I download a whole playlist or a private video?",
    answer:
      "Playlists are listed as bounded entries and each entry can be opened as a single video. Private, members-only, age-restricted or region-blocked content is refused — we do not bypass access controls.",
  },
  {
    question: "How long do my files stay on the server?",
    answer:
      "Each job has an expiry (15 minutes by default). When it passes, the temporary directory is deleted and the link returns an expiration error. You can also cancel a job yourself to delete its files immediately.",
  },
  {
    question: "Do you keep records of what I download?",
    answer:
      "We store the job id, the normalized source URL, the status and technical metadata until cleanup. We do not store the media itself in the database, and we never store your IP address — only a salted hash used for rate limiting.",
  },
  {
    question: "Is it legal to download this media?",
    answer:
      "Downloading is only appropriate for content you own, public-domain or openly licensed media, or content whose owner has given permission. Platform terms and local copyright law still apply. See the copyright and removal policy for details.",
  },
];
