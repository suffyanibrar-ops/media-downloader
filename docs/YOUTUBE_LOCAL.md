# MediaLift Desktop

## User flow and release status

1. Paste a single YouTube video or Shorts link on MediaLift and choose **Use MediaLift Desktop**, then **Open MediaLift Desktop**. The browser may ask permission to open the installed app.
2. Review the video ID in the desktop window, choose a quality or audio-only, choose a destination, and approve. The app ships its own media tools; users do not install runtime dependencies separately.
3. Progress, cancellation, errors, completed file location, Open File, and Show in Folder are in the desktop window. History is **session-only**. Close the app to end the session. To uninstall, use the operating system's application removal flow; saved downloads are not app data.
4. For a playlist, select an individual video first. To opt in to a signed-out Render request instead, choose **Get formats on server**. Verification, login, or inaccessible media are not bypassed.

**This is not a published desktop release.** MediaLift shows installer links only for configured, versioned assets in this repository. A missing link means there is no installer offered by this deployment. A browser cannot reliably tell whether the protocol is installed, whether the app received the request, or whether it downloaded a file. The website does not say “connected,” infer installation from a timer, or show local progress. If a browser does not launch external protocols, use a browser that supports them or explicitly choose the existing server fallback. There is currently no direct desktop URL entry or pairing channel.

## Architecture and trust boundary

Electron was selected over Tauri for this implementation because the same bundled Node runtime can host the desktop controller and provide yt-dlp's JS runtime without requiring a user's Python or Node installation. The cost is a larger installer. The Windows, macOS (Intel / Apple silicon), and Debian/Ubuntu x64 targets are package **candidates**, not a compatibility guarantee. The existing Render app, queue, and SQLite storage remain unchanged.

A website can ask the OS to open `medialift://download/<11-character YouTube video ID>`. This protocol cannot authenticate a calling origin. **It conveys no authority:** it can only display a pending approval, does not auto-download, and cannot alter an active or pending job. Native approval is required before each transfer. No network listener, remote IPC token, remotely accessible file endpoint, or website access to native status is implemented. This intentionally trades away bidirectional browser progress for a smaller trust boundary. Full website progress would need a separately reviewed authenticated bidirectional bridge and supported-browser permission model.

- One allowlisted action and a reconstructed YouTube watch URL. No generic URL, playlist batch, caller arguments, or caller paths. No shell. The app ignores user yt-dlp config and user plugins; it does not fetch remote executable components or harvest credentials.
- The renderer is local-only, sandboxed, context-isolated, denies navigation/window opening and permissions, and has a restrictive CSP. IPC handlers check the local top-level frame, and expose only named actions. External websites cannot post progress or completion events.
- The native folder picker determines the destination. A private attempt folder, final-output hook, nonzero regular-file check, restricted FFprobe input, and no-overwrite save sit on the publication path. Opening or revealing uses session-owned file identifiers, not arbitrary paths.
- Cancel and exit request process-tree termination and attempt cleanup. Simultaneous open requests cannot launch simultaneous jobs. Neither raw subprocess stderr nor cookies are returned to the website. Platform-specific installer, process-tree, and OS-protocol behavior still require OS smoke testing.

## Release checklist (maintainers)

The `Desktop installer candidates` workflow installs lockfile-pinned dependencies, obtains known toolkit versions with checked SHA-256 digests, checks executables can launch, and places packages into workflow artifacts. It does not publish them. This workflow produces **unsigned or ad-hoc development candidates**; never instruct users to bypass OS security prompts.

Before publishing: review Electron/build-tool audit results, verify the bundled yt-dlp version/EJS with the packaged Electron runtime, review FFmpeg security updates and satisfy all redistributor license/source obligations, sign Windows installers, sign and notarize macOS builds using authorized credentials, test install/uninstall and browser protocol launch on every advertised OS, and verify a real authorized YouTube download plus cancellation. Verify Linux package dependencies and protocol registration on the supported distribution. Upload only verified installers to a versioned `desktop-vX.Y.Z` GitHub release. No automatic updater is implemented; replace older versions with a verified newer signed installer from the same release channel. No tools update themselves at runtime.

Configure the corresponding **build-time** environment variables on the website only after checking the assets: `NEXT_PUBLIC_DESKTOP_WINDOWS_URL`, `NEXT_PUBLIC_DESKTOP_MAC_ARM64_URL`, `NEXT_PUBLIC_DESKTOP_MAC_X64_URL`, `NEXT_PUBLIC_DESKTOP_LINUX_URL`. Each must be an actual `https://github.com/suffyanibrar-ops/media-downloader/releases/download/desktop-vX.Y.Z/MediaLift-…` installer URL with its expected extension. Redeploy Render without changing its storage or extraction configuration. Validate keyboard accessibility, protocol handoff, rejected/approved requests, destination semantics, and actual file integrity before public rollout.
