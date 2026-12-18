const STEPS = [
  {
    step: "01",
    title: "Paste a public link",
    body: "The scheme, host and destination are validated against a strict allowlist — including every redirect a short link takes. Private and unsupported links never reach the extractor.",
  },
  {
    step: "02",
    title: "The engine reads real formats",
    body: "A pinned yt-dlp extractor returns the actual streams, resolutions, codecs and sizes the page exposes. Nothing is invented, and a failure is reported as a failure.",
  },
  {
    step: "03",
    title: "Pick a format, start a job",
    body: "The download runs as a queued job with real stage progress. Separate video and audio streams are merged with FFmpeg using stream copy; conversion happens only when you choose it.",
  },
  {
    step: "04",
    title: "Take the file, then it disappears",
    body: "The finished file is verified with ffprobe and streamed to you once. When the job expires, its temporary directory and metadata are removed.",
  },
];

export function HowItWorks() {
  return (
    <ol className="grid gap-x-8 gap-y-8 sm:grid-cols-2">
      {STEPS.map((item) => (
        <li key={item.step} className="border-l-2 border-primary/25 pl-4">
          <span className="font-mono text-[0.6875rem] tracking-[0.16em] text-primary">{item.step}</span>
          <h3 className="type-h3 mt-2 text-foreground">{item.title}</h3>
          <p className="mt-2 max-w-[46ch] text-sm leading-relaxed text-muted-foreground">{item.body}</p>
        </li>
      ))}
    </ol>
  );
}
