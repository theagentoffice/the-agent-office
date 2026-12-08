---
name: office-review
description: The Agent Office's own review checklist. Use when reviewing a change to this repo, as the repo's Review skill in Settings → Repos, or before asking for a review.
---

# Reviewing a change to The Agent Office

Use this on top of the office's own review task, which already covers requirements, callers, tests, `AGENTS.md`, scope and general security. These are the design checks and the checks specific to this repo. Each one names what goes wrong, so a finding can name the concrete case.

Report each breach as a finding: `error` when it breaks behaviour, data or a promise to users, `warning` otherwise. Start standards findings with `Standards:`. Required checks go in the requirements checklist (see the end).

## 1. Design and code

The repo's rules for writing code are in `.claude/skills/coding-principles/SKILL.md`. Read it and judge the change by it; the points below are where changes here most often go wrong.

- **Each piece is in the right place.** Most changes belong to one package under `packages/` (`server`, `ui`, `desktop` or `extension`). What the server and the app both use (types, and helpers such as `reviewActions`) lives in `packages/server/src/protocol.ts`, which the app imports as `@shared`. Case: the same rule written once in the server and again in the UI, so the two drift apart.
- **Input is checked where it arrives.** A route checks its body before anything else runs, as `automationPatch` in `http/server.ts` does. Code further in can trust what it gets. Case: a value that is only checked deep in a service, so a bad one is half saved first.
- **Settings are read through their helpers.** Use `repoAutomation`, `reviewsBeforePr`, `resolveEditor` and the like, never `cfg.…` fields raw where a helper exists. Case: a raw read of a value edited by hand that the helper would have refused.
- **It reuses what the repo has.** Screens are built from `el`, `dropdown` and `bindLive` (`ui/dom.ts`, `ui/offices.ts`) and from `settingCard` and `subSetting` (`ui/setting-card.ts`). Skills are listed through `skillsFor` in `skills/sync.ts`. An existing helper is extended rather than copied. Case: a second skill list that orders its layers differently from the first.
- **It is as simple as the job.** No options, layers or general-purpose helpers that nothing asked for, no handling for cases that can't happen, and no new dependency. Case: a setting no screen or user can change.
- **It is surgical.** Every changed line traces to the ticket. Nearby code, comments and formatting are left alone. Code the change made unused is removed, and code that was already unused is left. Case: a reformatted file that hides the real change in the diff.
- **It reads like the code around it**: the same naming, comment style and idiom. A comment says why, not what, and names the issue when one explains it (`(issue #36)`).
- **Errors and edge cases are handled on purpose.** A missing file, an offline service or an empty list has a stated outcome, and a test for it, rather than an exception that stops a worker. Case: a skill deleted between saving and reviewing, which crashes the review instead of running it without.
- **Two files don't import each other.** Shared low-level code goes in a module of its own, as `git/scan.ts` did for `config.ts` and `git/repos.ts`.

## 2. Saved settings (`packages/server/src/config.ts`)

- **A changed default reaches existing offices only through a migration.** First launch writes every default into `config.json`, so changing `DEFAULT_CONFIG` alone does nothing for anyone who already has a file. A changed or moved default needs a step in `migrateConfig` and a raised `CONFIG_VERSION`. Case: a default flipped to on, and every existing office stays off.
- **A migration keeps what each office chose.** It only changes what it has to, reads the raw file rather than the merged config, and has a test from the version before. If it moves a setting elsewhere, it keeps the old keys readable for one release.
- **Saves write fields, not sections.** Use `saveConfigFields`, `saveReviewFields` or `saveRepoAutomation`. Writing a whole section pins every default in it and undoes edits made since start.
- **Values edited by hand are checked when read.** A switch only counts when it is a real boolean; anything else falls back to its default. So a real `true` turns on a switch that defaults off (`qa`, `autoDev`), and a real `false` turns off one that defaults on (`review`), as `repoAutomation` reads them. Case: `review === true`, which turns review off for every repo whose saved settings have no `review` key.

## 3. Settings routes and Pam

- **A setting changed on a Settings card and by Pam goes through the same code.** That code is `officeSettings` in `http/office-settings.ts`. Case: a route that saves directly, so Pam's `set_setting` and the card behave differently.
- **Every capability marked `change` in `capabilities.ts` has a `pamSettings` entry, and only those.** A test checks this. A risky change is marked `confirm` and has a `check` that refuses bad values before the Approve card shows.
- **A route refuses a bad value with 400 and the field name in the message, and leaves the setting unchanged.** A config file it can't save is a 500, not a 400.
- **A setting removed from the UI is also removed from its route, `Settings` in `protocol.ts`, `net/client.ts`, capabilities and the e2e specs.**

## 4. Shared types and the phone

- **Types and helpers that the server, the Mac UI and the phone share live in `packages/server/src/protocol.ts`.** Case: a Watch PR state or review action worked out in `ui/worker.ts`, so the phone (`remote/bridge.ts`) never shows it. Use or extend `canWatchPr`, `prWatchLine` or `reviewActions` instead.
- **A new field on a view type is filled in everywhere that type is built.** That includes test fixtures and `RepoAutomationView`-style views in both packages.

## 5. Workers, reviewers and messages

- **Anything meant to react only to the user typing is gated on `fromUser`.** `AgentManager.sendMessage` also carries the office's own nudges (review passed, screenshot nudge, PR fix notes, automation).
- **A rule that depends on the worker's repo reads the worker's repo.** Examples are `reviewsBeforePr(cfg, repoPath)`, `repoAutomation(cfg, repoPath)` and `houseRules(cfg, repoPath)`. Case: an office-wide read that changes one repo's behaviour in another.
- **Text added to a worker's or reviewer's brief has a test** asserting where it appears, and one asserting the brief is unchanged when the feature is off.
- **GitHub writes (opening, commenting on and merging PRs) use only the repo's own accounts** (`RepoGitHub.tokenFor`'s first four). Other `gh` logins are for reading. That is a security rule (ASK-342).

## 6. What people see

- **The people using the office don't read code.** Text in the UI, toasts, chat lines and Pam's replies uses everyday words: it names screens and features, not files, functions or config keys. Case: a toast saying `review.beforePr is false`.
- **The UI says what will happen, including when a switch is off.** Each state the change adds (empty, missing, error, off) has its own text, and a unit test in `packages/ui/src/ui/*.test.ts`.
- **A control has an `aria-label` or visible label** that the tests and Playwright specs use to find it.
- **A visible change has screenshots** in the PR, with personal details hidden.

## 7. Tests in this repo

- **Server tests that touch the skills library, MCP configs or anything under the home folder set their own `HOME` or `AGENT_OFFICE_HOME`** before importing, in a file of their own. Case: a test in `manager.test.ts`, which sets neither, reading or writing the real `~/.agent-office`.
- **Nothing runs against the real office:** port 4317 or `~/.agent-office`. Use the sandbox (`npm run sandbox`, port 4318) or the e2e config.
- **Tests that make real worktrees give each hire its own task text and a temporary worktrees folder.** Otherwise two tests make the same branch and the second `git worktree add` fails.
- **Playwright runs leave `test-results/` behind.** It must not be committed.

## 8. Release-sensitive paths

Read `APPROVAL_POLICY.md`. A change under `.github/`, `packages/desktop/scripts/`, `packages/desktop/electron-builder.yml`, `releases/`, anything `*auth*`, `legal.ts`, `package.json` or `package-lock.json` needs a closer look. Say so in a finding when such a change isn't clearly asked for. A new dependency needs the user's say-so: report one added without it.

## 9. The pull request

- **The description ends with the Risk Assessment table from `AGENTS.md`** (Blast radius, User impact, Complexity, Reversibility, Test coverage) and an `Overall Risk` line, filled in even when everything is Low. It also has `Fixes <issue>` when there is an issue.
- **An endpoint change was checked against a running server with bad input**, and the PR says how.
- **A change people can see or use was tried for real in the sandbox office**, as `.agents/skills/verify-feature/SKILL.md` describes (port 4318, never the user's own office), and the PR says what was tried. Don't run it yourself: check the PR's account of it. Case: a new button whose unit tests pass, but which never shows because the state it waits for never happens.

## Required checks for the requirements checklist

Add these lines to the checklist for every review, each `met`, `partly_met` or `missing`, with evidence:

- `Design`: the change is in the right place, reuses existing helpers, and adds nothing the ticket doesn't need.
- `Config migration`: any changed or moved default has a `migrateConfig` step and a test, or the change has none.
- `Pam and Settings agree`: settings changes go through `officeSettings`, and capabilities match `pamSettings`.
- `Plain words`: new text people see is in everyday words.
- `Tests isolated`: new tests don't touch the real home folder or the real office.
