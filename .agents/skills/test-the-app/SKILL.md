---
name: test-the-app
description: Test an Agent Office change for real, step by step - pick unit tests, a sandbox office or screenshots, start a sandbox on a free port, click through it with the Preview tools, fake data for screenshots, check an API, then clean up. Use when asked to test, screenshot or check a change in the running app.
---

# Test the app

Step 1 says which steps your change needs. Do those in order, then step 6. Do not skip one of them because it looks obvious.

## Ground rules

- **Never touch the real office.** It runs on port 4317 with its state in `~/.agent-office`. Do not open, restart, kill or change it. The sandbox script refuses that port and folder.
- **Never use your own HOME for a sandbox that signs in.** Signing in installs skills and personas into the real `~/.claude`. Give the sandbox a throwaway `HOME`.
- **Stay in your worktree.** Build and run from it, and put scratch files in `/tmp` or your scratchpad.

## 1. Pick the kind of check

| The change | Check with | Steps |
| --- | --- | --- |
| Logic only: server code, a pure function | Unit tests: `npm test --workspace @agent-office/<server\|ui>` | none |
| A screen with real data you can make by clicking | A sandbox | 2, 3, 6 |
| A screen that needs many workers, a long chat or a state that is hard to reach | A throwaway end-to-end test | 4, 6 |
| An API endpoint | A sandbox, then `check_api` | 2, 5, 6 |

Run the unit tests and `npm run typecheck --workspace @agent-office/<package>` for the package you changed in every case. A change can need more than one row; do the steps of each.

## 2. Start your own sandbox

A new worktree has no `node_modules`. If yours has none, do not install; link the main checkout's (`git worktree list` shows it first), and write down that you made the link, so step 6 removes only that:

```bash
ln -s <main checkout>/node_modules node_modules
```

Other workers may have sandboxes running. Find a free port first:

```bash
lsof -nP -iTCP -sTCP:LISTEN | grep -E ':43[0-9]{2} '
```

Pick a port from 4318 to 4399 that is not listed, here 4321. Give the sandbox its own state folder and home, named after the port, and run it in the background:

```bash
mkdir -p /tmp/ao-sb-4321/home
AGENT_OFFICE_PORT=4321 AGENT_OFFICE_HOME=/tmp/ao-sb-4321/state HOME=/tmp/ao-sb-4321/home npm run sandbox
```

- The first run builds the app, which takes a minute or two. Add `-- --no-build` when nothing changed since the last build, and `-- --fresh` to wipe the sandbox state.
- Wait for the `Sandbox office:` line. It prints the address and a `curl` line with the session token.
- With a throwaway home, workers cannot use the signed-in CLIs, so the office says Claude is not signed in. That is expected. Use step 4 instead of hiring real workers.

To stop it: `kill $(lsof -tiTCP:4321 -sTCP:LISTEN)`. Killing only the `npm` process leaves the server running.

## 3. Click through it with Preview

1. `preview_start` with `url` set to `http://localhost:4321`.
2. `preview_snapshot` to read the page. It lists what is on it with numbers.
3. Close the popups that cover the screen, in this order: the morning recap (its close button, `.standup-close`), the setup checklist (its Skip button, `.guide-skip`), then Home (its "Close home" button, `#closeHome`). Escape does not close the recap. Take a new snapshot after each.
4. Drive the change as a person would: `preview_click` and `preview_type` with the numbers from the latest snapshot, `preview_press` for keys. Snapshot numbers go stale after any change, so snapshot again before the next click.
5. `preview_screenshot`, then `share_screenshot` with its path and a one-line caption saying what it shows.
6. `preview_console` for errors the page logged.

If the page shows the sign-in screen, the sandbox cannot get past it on its own. Use step 4.

## 4. Screenshots with fake data

For a screen with many workers, a chat with messages, or any state that is slow to reach, write a throwaway end-to-end test. It starts its own server on a free port with its own temp state folder and HOME, so it cannot touch the real office or another sandbox.

1. If your worktree has no `node_modules`, link it as in step 2. You do not need a sandbox.
2. Copy a nearby spec in `packages/ui/e2e` as `packages/ui/e2e/zz-shot.spec.ts`. `withWorkers()` in `workers-by-space.spec.ts` and `open()` in `classic.spec.ts` fake the sign-in and the office state. Push fake workers into the state and fake chat lines into `snapshot.messages`.
3. Pick the view with `localStorage` `agent-office.view` before the page loads.
4. Close `.standup-close`, then `.guide-skip`, then `#closeHome`, each only if it is visible, as they do not always show. `open()` in `classic.spec.ts` closes the first two for you.
5. Save each picture in a folder of your own, named after your worktree folder so other workers' pictures never mix with yours: `page.screenshot({ path: '/tmp/ao-shots-<worktree folder>/<name>.png' })`.
6. The test run rewrites `packages/ui/test-results/.last-run.json`, which is tracked. Save a copy first: `mkdir -p /tmp/ao-shots-<worktree folder>`, then `cp packages/ui/test-results/.last-run.json /tmp/ao-shots-<worktree folder>/last-run.json`.
7. Build, then run only that spec:

   ```bash
   npm run build
   npm run test:e2e --workspace @agent-office/ui -- zz-shot
   ```

8. `share_screenshot` each picture.
9. Delete the spec, and put the saved copy back: `cp /tmp/ao-shots-<worktree folder>/last-run.json packages/ui/test-results/.last-run.json`.

404 errors for `/api/agents/<id>/usage` or `/files` come from the fake workers, not the app.

## 5. Check an API

1. Start a sandbox as in step 2.
2. Read its token: `cat /tmp/ao-sb-4321/state/session-token`.
3. `check_api` with `base_url` `http://localhost:4321` and the header `x-agent-office-token` set to that token. Put the token in directly; `${env:NAME}` only works for secrets the user saved.
4. Send at least one good request and one bad one: a missing field, a wrong type or an unknown id. Set `expect_status` on each, such as 200 and 400.

## Traps

- **Popups:** the morning recap opens on load and again after a hire, over the left edge of an open chat. Close it right before every screenshot. Home opens on startup too and covers the workers.
- **Escape** closes the open panel or chat, not only menus. Click a close button instead when you want the panel to stay.
- **Personal details:** hide names, emails, avatars and home folder paths before a screenshot. Use made-up names in fake data, and set the chat's Notes path (`#aPlace .mono`) to a made-up path. Do not share a picture with real details in it.
- **Fake workers** cause harmless 404s and console errors for their usage and files. Mention them, do not fix them.
- **Stale build:** the sandbox and the end-to-end tests serve the built app. Build again after every change, or you are testing old code.

## 6. Clean up and report

- Stop every sandbox you started, and check its port is free with `lsof`.
- Remove only what you made: your `/tmp/ao-sb-<port>`, your `/tmp/ao-shots-<worktree folder>`, your throwaway spec, and the `node_modules` link if step 2 or step 4 made it.
- `git status` should show only your real change.
- Report, in this order: what you checked and how, what worked, what broke and why, and what you did not check.
