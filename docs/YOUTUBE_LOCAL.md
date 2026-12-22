# YouTube: run yt-dlp locally

For a supported YouTube link, **Use local tool** opens a manual command without submitting the link to the job API. **Get formats on server** is a separate opt-in that uses the existing signed-out server workflow. Other platforms continue to use the existing API. Opening an item from a YouTube playlist brings it back to the local workflow; the local command accepts one video, not a whole playlist.

## Install and run

1. Install a current [official yt-dlp release](https://github.com/yt-dlp/yt-dlp#installation) for Windows, macOS, or Linux. Add its executable to `PATH`. Follow the upstream [EJS runtime instructions](https://github.com/yt-dlp/yt-dlp/wiki/EJS) for a supported JavaScript runtime and locally installed EJS components. Install FFmpeg and ffprobe for merging and inspection. The generated command will not fetch executable remote components.
2. Open a terminal in a directory where you want the media saved. In MediaLift, paste a public, authorized video and choose **Use local tool**. Review the command, then copy and run it yourself. Its input is a canonical single-video URL; it ignores yt-dlp configuration files and does not load user plugins or request cookies.
3. Read progress and errors in the terminal. If yt-dlp succeeds, open the nonempty output in a media player or inspect it with `ffprobe`. MediaLift cannot inspect your local filesystem or confirm local success. If the provider requires verification or login, stop; use an official download option or an authorized copy instead.
4. There is nothing to pair or uninstall from MediaLift. Remove the manually installed tools using their original installation method if no longer needed.

## Why not an in-page extractor or local daemon?

An ordinary MediaLift tab cannot read arbitrary cross-origin YouTube player responses or media data unless the provider allows those reads. An embed or watch link plays a video but does not give the site a readable stream. Blob APIs do not bypass that restriction. A loopback daemon would add a local HTTP trust boundary, browser local-network permissions, pairing, and another update surface. A browser extension would add installation and privileged permissions without establishing provider access. This implementation uses neither: the website hands off a command, the user executes it, and files remain local.

No Render setting, package change, storage mount, or database migration is needed for this UI change. A website release should verify that the local action makes no extraction POST and that choosing the server action makes exactly one. Run a separate real download on an authorized user network; a passing UI test is not proof of YouTube delivery.
