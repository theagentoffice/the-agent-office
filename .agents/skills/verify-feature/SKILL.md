---
name: verify-feature
description: Verify an Agent Office feature end to end in the sandbox office on port 4318, never the user's running app, then fix what breaks with regression tests. Use when asked to check the latest PRs, test a feature in the running app, or verify and fix a feature.
---

# Verify a feature, then fix it

Unit tests passed on every bug this skill was written from. Running the feature for real is what found them, so do that before trusting a PR.

## Ground rules

- **Test only in the sandbox office** (`npm run sandbox`, port 4318). Do not run `npm run desktop`, kill Electron, or touch anything on port 4317: that is the user's own office, with their workers in it. Restart it only if the user asks.
- **Leave `~/.agent-office` alone.** The sandbox has its own state folder with its own config, database and session token. Change settings in the sandbox's `config.json`, never the real one.
- **Hire workers only on a scratch repo** whose `origin` is a local bare folder, so nothing can be pushed to GitHub or open a real PR.

## 1. Read the change

```bash
gh pr list --state all --limit 8
gh pr view <number>
git show <merge-commit> --stat
```

Write down what the feature adds: new statuses, endpoints, config keys, office tools, UI buttons and the condition each one shows on, files that are not TypeScript, and defaults that depend on something being installed or signed in.

## 2. Start the sandbox

Run it in the background. Building is safe: the desktop app runs from its own staged copy.

```bash
npm run sandbox                  # build web and server, serve on http://localhost:4318
npm run sandbox -- --no-build    # serve what is already built
npm run sandbox -- --fresh       # wipe the sandbox state first
```

Wait for the `Sandbox office:` line. Then define these helpers in the shell:

```bash
SB="${AGENT_OFFICE_HOME:-$(node -p "require('os').tmpdir()")/agent-office-sandbox}"
api() { curl -s -H "x-agent-office-token: $(cat "$SB/session-token")" -H 'content-type: application/json' "http://127.0.0.1:${AGENT_OFFICE_PORT:-4318}$@"; }
api /api/state | python3 -m json.tool | head -40
```

The sandbox copies only the real office's runner choice, so its workers use the same signed-in CLI. Its log goes to the terminal it runs in, not `~/.agent-office/logs/desktop.log`.

To stop it, use Ctrl+C or `kill $(lsof -tiTCP:4318 -sTCP:LISTEN)`. Killing only the `npm` process leaves the server running.

## 3. Make a scratch repo

```bash
rm -rf /tmp/ao-verify /tmp/ao-verify-origin.git
git init -q --bare -b main /tmp/ao-verify-origin.git
mkdir -p /tmp/ao-verify && cd /tmp/ao-verify && git init -q -b main
echo '{ "name": "ao-verify", "type": "module", "scripts": { "test": "node --test" } }' > package.json
git add -A && git commit -qm init && git remote add origin /tmp/ao-verify-origin.git && git push -q origin main
```

Add whatever files the feature reacts to. For example, paths under `src/auth/` and `*.test.js` files trigger the reviewer.

## 4. Drive every path

- **Hire:** `api /api/agents -d '{"task":"…","repo":"/tmp/ao-verify","baseBranch":"main","permission":"auto","name":"Rita"}'`. An `ask` worker plans first and only gets a branch once its plan starts, which happens straight away with `auto`.
- **Wait:** poll `/api/state` until that worker's own status leaves `starting` or `working`. Match on its id or status, not on bubble text, which can contain any words.
- **Read the chat:** the database is locked while the sandbox runs, so copy it first:

  ```bash
  mkdir -p /tmp/sbdb && cp "$SB"/office.db* /tmp/sbdb/
  sqlite3 -separator ' | ' /tmp/sbdb/office.db "select m.id, a.name, m.role, substr(m.text,1,400) from messages m join agents a on a.id=m.agent_id order by m.id desc limit 20;"
  ```

  If someone signed in through the sandbox UI, the database is `$SB/accounts/<user-id>/office.db` instead.
- **Cover each branch:** take every outcome of the feature's state machine once. Plant a real bug when the feature reviews or reacts to code, give instructions that force each outcome, and send the user's side of the conversation with `POST /api/agents/<id>/messages`.
- **Call endpoints directly** when a button would not show yet, and write down that it would not show. That is often a bug in itself.
- **Visual checks:** follow the `test-the-app` skill to open the sandbox in Preview, take screenshots and share them.

## 5. What unit tests miss

Check each of these explicitly:

- **Files that are not TypeScript:** `tsc` only emits `.js`. After a build, check that skills, templates and prompts are in `packages/server/dist`, and look for `Missing …` lines in the sandbox log.
- **Defaults that need something installed or signed in:** run `command -v codex claude copilot agent`. A feature defaulting to a runner the user doesn't have fails on first use.
- **A way out of every new state:** for each new status, find a button or an automatic step that leaves it. A worker stuck at "In review" with no exit is a bug.
- **Reachable buttons:** for each new button, confirm its condition is true at some point in a real flow.
- **Sentinel values** like `deskIndex: -1`, a `null` branch or a `null` PR, as they reach the scene, cards and labels. In JavaScript `-1 % 16` is `-1`.
- **Statuses that are never set:** grep `setStatus(` for every new status. A label nobody sets is dead code.
- **Restart:** restart the sandbox with `--no-build` and check that the workers come back sensibly.

## 6. Fix

- Work on a branch, `git checkout -b fix/<feature>`, and follow the `backend` and `frontend` skills.
- Add a regression test for every bug, in the package's existing tests:
  - Server: `packages/server/src/agents/manager.test.ts` has an `office()` harness with `FakeRunner`. Stub `manager['makeRunner']` to see which runner a worker is built on, because `view().runnerMode` reports the fake's own mode.
  - Web: tests run without a DOM, so pull the decision out of the UI code into a pure exported function and test that.
- Prove each test works: break the fix, watch its test fail, then restore the fix.
- Check:
  - `npm run typecheck --workspace @agent-office/<server|ui|desktop|extension>`.
  - `npm test --workspace @agent-office/server` and `npm test --workspace @agent-office/ui`.
- Rebuild the sandbox, stop it, then run `npm run sandbox`, and re-run the paths that were broken.

## 7. Clean up and report

- Stop the sandbox, and remove `/tmp/ao-verify*` and `/tmp/sbdb`. The sandbox state folder can stay; `--fresh` wipes it next time.
- Report, in this order:
  - what works
  - each bug found, with its cause
  - the fix and the test that guards it
  - anything not verified, such as visual checks, with what the user should look at
