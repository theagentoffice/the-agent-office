---
name: release
description: Cut a desktop release of The Agent Office. Bump the version, write the user-facing notes in releases/<version>.md (they become the theagentoffice.app/releases What's new page, the GitHub release notes, the in-app update modal and the release email), show them to the user for approval, then tag and watch CI. Use when asked to release, cut, ship or bump the desktop app, or to write or fix release notes.
---

# Cut a desktop release

Releases are cut from this repo. A `v*` tag runs `.github/workflows/desktop-release.yml`, which builds, signs and notarizes the Mac app, builds the Linux app, and publishes both as a release in this repo. Installed apps check this repo's latest release for updates (`UPDATE_FEED` in `packages/desktop/src/main.ts`).

One file holds a release's notes, `releases/<version>.md`, and three places show it:

1. **theagentoffice.app/releases**, one section per version at `/releases#<version>`. The website is built from its own repo, which reads this repo's `releases/` folder from `main`. A change to `releases/` on `main` starts the website's deploy (`.github/workflows/site-deploy.yml`).
2. **The GitHub release.** The *Write release notes* step strips the front matter, then adds a link to `/releases#<version>` and the install lines.
3. **The update modal** in installed apps (`packages/ui/src/ui/update.ts`). The app reads the GitHub release body (cut at 1,500 characters in `packages/desktop/src/main.ts`) and shows its group labels and bullets. It leaves out the "Read it on …" line and the install section, and adds its own "See what's new in <version>" link.

So write the notes once, in the version-bump PR, and all three stay in step.

## 1. Pick the version

It must be higher than the latest release, or installed apps won't offer it. Compare as numbers: `0.10.0` is newer than `0.9.0`.

```bash
gh release list --repo theagentoffice/the-agent-office --limit 3
node -p "require('./packages/desktop/package.json').version"
```

Then decide which number to raise from what the notes say, highest rule first:

- **Major** (`1.4.2` → `2.0.0`): users must do something, or lose something, to keep working. A feature removed, a required migration or re-sign-in, a dropped macOS version, settings or data that don't carry over.
- **Minor** (`0.7.16` → `0.8.0`): the notes have a `**New**` group, meaning something users can do that they couldn't before.
- **Patch** (`0.8.0` → `0.8.1`): only `**Improved**` and `**Fixed**`.

Raising a number resets the ones after it to `0`. Say which rule applied, and why, in the PR description.

## 2. Bump it and write the notes, in one PR

On a branch off `main`:

- Set `version` in `packages/desktop/package.json` and the root `package.json`, then run `npm install --package-lock-only` so `package-lock.json` follows.
- Add `releases/<version>.md`:

  ```md
  ---
  version: 0.6.35
  date: 2026-10-27
  title: A few words on the headline change
  ---
  **New**

  - What you can do now, in one sentence.

  **Improved**

  - What works better.

  **Fixed**

  - What was broken and works now.
  ```

### Writing the notes

Start from what changed since the last tag: `git log --oneline v<last>..origin/main` and the PRs merged since then. Then rewrite it for users:

- **For users, not engineers.** Say what changed for them, one sentence per bullet. Use the app's own words ("hire card", "Ask chat", "Update and restart"), not module names.
- **Only changes users notice in the desktop app.** Leave out tests, CI, docs, and anything else that isn't an update or fix to the app. Read each change before deciding, because a title doesn't always show what changed.
- **The page is public.** No personal names, emails, PR or issue numbers, ticket keys, internal tools, or customer names.
- **Group** under `**New**`, `**Improved**` and `**Fixed**` when there's more than one item, and skip empty groups. A single change can be one bullet with no label.
- **Keep it short.** The modal shows only the first 1,500 characters of the published notes, and the "Read it on" link and install lines count toward that. Aim for about 8 bullets at most and link the page for the rest.
- **Markdown the modal understands:** `**Label**` on its own line, `- ` bullets, `` `code` ``, `**bold**` and `[links](https://…)`. Tables, images, nested lists and raw HTML won't show properly in the modal.
- **A notice** for something every reader must do, like downloading the app again: `notice: …` in the front matter. It leads the email in a highlighted box, the releases page and the GitHub notes. Leave it out for a normal release.
- **An image or GIF of the headline change** is optional: `image: /releases/<version>.gif` and `image-alt: …` in the front matter. The file goes in the website's repo, not this one (see `releases/_README.md`), and must be deployed before the tag.
- `version` must match the file name and look like `x.y.z`. `date` is the release day as `YYYY-MM-DD`. Files starting with `_` (like `_README.md`) are skipped.

### Tell Pam what's new

Pam finds settings and answers "what's new?" from her list in `packages/server/src/capabilities.ts`. In the same PR, check each **New** bullet, and any **Improved** one that adds a setting or screen, against that list:

- Already covered: leave it, or fix its `description` if the change altered what it does.
- Not covered: add an entry. A Settings card is `kind: 'setting'` with its `tab` and `cardId`. Anything used where it is, like the space strip, is `kind: 'feature'` with no tab. Give it the words a user would say as `synonyms`.
- Set `since: '<version>'` on every entry you add. Pam's `what_is_new` lists the last three releases that have one.
- A new setting the office saves (not one saved in the browser, a connector, a repo or the account) can also get `change: 'yes'`, or `change: 'confirm'` if the office must show the user an Approve / Deny card first. That needs an entry in `pamSettings` (`packages/server/src/http/office-settings.ts`) too, with a `check` for a `confirm` one, or `pam-settings-tools.test.ts` fails.

Then run `npx tsx --test src/ui/capabilities.test.ts` in `packages/ui`. It fails when a Settings card has no entry.

### Show the user the notes and wait for their OK

Before you open the PR, show the user the release notes exactly as they'll be published, and wait for them to approve them. Don't open, merge or tag until they say so. Merging puts the notes on the website, and the tag sends the email to every user with no other approval step, so this is the last chance to change them.

Show, in your reply:

- The version and why it's that number (which rule from step 1 applied).
- The email's subject line: `The Agent Office <version>: <title>`.
- The `notice`, if there is one.
- The full notes body, as it will read: groups and bullets.

Then ask plainly, for example: "Publish these notes for 0.20.0?" If they ask for changes, make them and show the whole notes again; don't publish on an earlier approval after the text changed.

Once they've approved, open the PR, get it reviewed, and merge it to `main`.

## 3. Get the notes onto the website before tagging

The release email and the "Read it on" link both point at `theagentoffice.app/releases#<version>`. Merging the PR runs the Site deploy workflow, which starts the website's deploy; the notes are usually live a few minutes later. Check before tagging:

```bash
curl -s https://theagentoffice.app/releases | grep -c "id=\"$version\""   # 1 once it's live
```

If they don't show up, check that the Site deploy run passed, or run it again from the Actions tab (`gh workflow run site-deploy.yml --ref main`).

## 4. Tag `main`

The tag must be `v` plus the exact version. The tag message isn't used.

```bash
git fetch origin
version=0.6.35
git tag -a "v$version" origin/main -m "The Agent Office $version"
git push origin "v$version"
```

## 5. Watch the build and check the release

It takes about 5–15 minutes for the Mac release, most of it notarization. The Linux job adds its files after, and runs longer.

```bash
gh run watch "$(gh run list --repo theagentoffice/the-agent-office --workflow desktop-release.yml --limit 1 --json databaseId --jq '.[0].databaseId')" --repo theagentoffice/the-agent-office
gh release view "v$version" --repo theagentoffice/the-agent-office
```

The release should list `The-Agent-Office-mac-arm64.zip` and `.dmg`, and, once the Linux job finishes, the AppImage, `.deb` and `latest-linux.yml`. Its notes should be your bullets followed by the "Read it on theagentoffice.app/releases" link and the install section. The email goes out on its own: the test to the internal list, then the send to every user right after, with no approval step. Get the notes right before you tag, because there's no chance to stop the email once the Mac release publishes. To stop a release's email, cancel the run before the Mac job finishes.

## When it fails

- **"Missing release notes: write releases/<version>.md":** the notes file isn't on `main`. Add it in a PR, choose a new higher version, and tag that.
- **"Tag vX does not match … version":** fix the version on `main`, choose a new higher version, and tag that.
- **Notes need fixing after a release:** edit `releases/<version>.md` in a PR (merging it redeploys the site). For GitHub and the modal, ask the user first, because it changes a public page. Then:

  ```bash
  awk 'NR == 1 && $0 == "---" { fm = 1; next } fm && $0 == "---" { fm = 0; next } !fm' releases/$version.md > /tmp/notes.md
  # add the "Read it on" and install lines from desktop-release.yml, then:
  gh release edit "v$version" --repo theagentoffice/the-agent-office --notes-file /tmp/notes.md
  ```

## If you change how notes are shown

The notes file format, the website's renderer, the workflow's awk step and `noteBlocks()` in `packages/ui/src/ui/update.ts` all depend on the same shape. If you change one, update the others, plus `releases/_README.md` and this skill. Tests: `packages/ui/src/ui/update.test.ts`, and the website's own.
