# MediaLift Desktop

## User flow and release status

The website uses its normal server-side format and download flow for YouTube, just as it does for other supported platforms. It does not launch or require the desktop companion. The desktop implementation and installer-candidate workflow remain separate, experimental source. No public installer is offered by the website. Provider verification is not bypassed by either architecture.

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

This project does not expose a desktop launcher or installer link in the web downloader. Publish or integrate the companion separately only after verifying the native release. Deploy the web downloader without changing its storage or extraction configuration.
