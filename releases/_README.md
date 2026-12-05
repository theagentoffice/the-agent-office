# Writing release notes

Each desktop release has one file here, `<version>.md` (`0.6.30.md`). It becomes a section of
[theagentoffice.app/releases](https://theagentoffice.app/releases) (`/releases#0.6.30`) and the
release notes on GitHub. CI refuses to publish a release without it, so write it in the PR that
bumps `packages/desktop/package.json`. The website reads these files too.

```md
---
version: 0.6.30
date: 2026-10-22
title: Signed and notarized
---
- The Mac app now opens without security warnings when you download it in a browser.
- New DMG download: open it and drag The Agent Office to Applications.
```

- `version` must match the file name and look like `1.2.3`. `date` is the release day, `YYYY-MM-DD`.
  `title` is a few words on the headline change.
- Write for users, not engineers: what changed for them, one sentence each.
- No personal names, emails, PR numbers or internal tooling. The page is public.
- With more than one item, group them under `**New**`, `**Improved**` and `**Fixed**` (skip empty groups).
- A new user-facing feature? Its line on the website's feature list is updated in the website's repo.
- Files starting with `_`, like this one, are skipped.

## A notice

When every reader must do something, such as download the app again, add one front matter line:

```md
notice: Download this version from [theagentoffice.app](https://theagentoffice.app) and replace the app you have.
```

It shows as "Action needed" in a highlighted box at the top of the release email (with a Download button and as the inbox preview), on the releases page, and as the first line of the GitHub release notes. Inline `code`, **bold** and [links](https://…) work. Leave it out for a normal release.

## An image or GIF

Add two front matter lines to show a picture under the title, on the releases page and in the
release email:

```md
image: /releases/0.7.14.gif
image-alt: Picking a worker's permission level on the hire card
```

- The file goes in the website's `public/releases/` folder (the website's repo), before the tag. The site build fails if it's missing.
- GIF, PNG, JPEG or WebP. Keep it about 600px wide and under 2 MB.
- Outlook shows only a GIF's first frame, so make that frame make sense on its own.
- The email loads it from theagentoffice.app, so the site must be deployed with it before the tag.
