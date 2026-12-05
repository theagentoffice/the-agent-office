# The Agent Office

Your coding agents get a desk. Every ticket becomes a little voxel worker in a
3D office: hire one with a click, watch them hammer away, chat when they get
stuck, sign off on anything risky, and pop open their worktree in your IDE
whenever you want a closer look.

This repo holds the desktop app's releases only.

## Install or update on a Mac

Apple Silicon only. Download
[The-Agent-Office-mac-arm64.dmg](https://theagentoffice.app/download/mac.dmg),
open it and drag The Agent Office to Applications.

Then open The Agent Office from Applications. After that it updates itself:
when a new version is out, an **Update** button appears in the lower-left
corner. Version 0.1.0 can only point you to the download, so update from it with
the DMG above.
The app downloads only the parts of an update that changed, using
`The-Agent-Office-mac-arm64.manifest.json` and the `framework-`, `modules-` and
`app-<hash>.zip` assets beside the full zip; installs and older apps use the full zip.

The app is signed with a Developer ID and notarized by Apple.

## Install or update on Linux

64-bit Intel and AMD (x64) only. Pick one:

- **AppImage**, for any distro: download
  [The-Agent-Office-linux-x64.AppImage](https://theagentoffice.app/download/linux.AppImage),
  make it executable and run it:

  ```sh
  chmod +x The-Agent-Office-linux-x64.AppImage
  ./The-Agent-Office-linux-x64.AppImage
  ```

  Keep it in a folder you own, such as `~/Applications`: it updates itself in
  place there, with no password. Where the system blocks Chromium's sandbox
  for apps it hasn't installed, as Ubuntu 24.04 does, the AppImage runs
  without it; the .deb keeps it.
- **.deb**, for Ubuntu, Debian and their relatives: download
  [The-Agent-Office-linux-x64.deb](https://theagentoffice.app/download/linux.deb)
  and install it with `sudo apt install ./The-Agent-Office-linux-x64.deb`.
  Updates ask for your password once, to install the new package.

When a new version is out, an **Update** button appears in the lower-left
corner, as on a Mac. Updates download the whole new AppImage or .deb, checked
against `latest-linux.yml` in the release.

## What it needs

- `git`
- At least one engine CLI, signed in: Claude Code, Cursor (`agent`), Codex or
  GitHub Copilot

## Found a bug?

File an issue in the [feedback repo](https://github.com/theagentoffice/feedback/issues/new?template=bug_report.yml). Include your app version (Settings → Version) and what happened.

For feedback with logs or sensitive details, use the in-app Feedback form (Settings → Feedback).
