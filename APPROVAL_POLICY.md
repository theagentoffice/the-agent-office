# Approval policy

How The Agent Office decides whether a worker's pull request can merge without a person (#654). Change it by pull request like any other file.

A worker's PR merges by itself only when all of these hold:

- Auto-merge is on for this repo in the office's settings.
- CI is green, GitHub can merge it, and it targets the branch it was started from.
- A reviewer approved its latest commit. A push after the approval waits for a new review.
- No review comment is open and nobody requested changes.
- It is low risk under the rules below.

Anything else waits for a person, and the office says why on the PR. In a repo without this file, the office auto-merges nothing: only the repo knows which of its paths are risky. The office reads this file from the base branch, so a PR can't loosen the rules it is judged by, and a change to this file always needs a person.

## Never auto-merge

- `.github/` (CI and the release workflow)
- `packages/desktop/scripts/` (packaging and release)
- `packages/desktop/electron-builder.yml`
- `releases/` (release notes)

## High risk

- `*auth*` (sign-in, tokens and permissions)
- `legal.ts` (the privacy page and terms)
- `package.json` (dependencies and versions)
- `package-lock.json`

## Size

Low risk is at most 300 changed lines. A PR that changes code with no test changed is not low risk.

## How patterns work

A pattern ending in `/` is a folder and everything in it. One with no `/` is a file name anywhere in the repo. Anything else is matched against the whole path, where `*` stays within a folder and `**` crosses folders.
