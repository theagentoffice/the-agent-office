<p align="center">
  <img src=".github/assets/logo.png" width="96" height="96" alt="The Agent Office logo">
</p>

<h1 align="center">The Agent Office</h1>

<p align="center">
  Run many coding agents at once, from one office on your Mac or your phone.<br>
  <a href="https://theagentoffice.app">Website</a> · <a href="https://theagentoffice.app/download/mac.dmg">Download for Mac</a> · <a href="https://theagentoffice.app/releases">What's new</a>
</p>

You're the manager; your agents do the work. Pull in your tickets, put a worker on each one, and watch them work side by side. Each worker is a coding agent you already use, at its own desk, in its own git worktree, on its own branch. When one needs you, a hand goes up.

<p align="center">
  <img src=".github/assets/office.webp" width="900" alt="The office: workers at desks, each on a ticket, with bubbles like Working, In review and Needs you. One asks to run npm install date-fns.">
  <br><em>The office: every worker at a desk, on its own ticket.</em>
</p>

<p align="center">
  <img src=".github/assets/classic.webp" width="900" alt="Classic: a list of workers with their tickets and status on the left, and one worker's chat on the right, asking to approve npm install date-fns.">
  <br><em>Classic: a plainer, IDE-style view of the same office, with the workers on one side and the chat on the other.</em>
</p>

## Features

- **Many agents in parallel.** One worker per ticket, each in its own worktree, so nobody works in your checkout. Ticket in, PR out.
- **Works with your agents.** Claude Code, Codex, Copilot and Cursor, signed in the way you already use them. No API keys stored.
- **Tickets from Jira or Linear,** or just type what you want done. Marking a ticket done posts the PR and a summary to it.
- **Pick your office.** Six rooms and a manga mode built in, or describe the office you want and it gets built for you. Prefer something plainer? Classic is a three-pane, IDE-style view that sits next to your editor.
- **The office in your pocket.** Approve plans and pushes, answer questions, hire for a ticket and chat with any worker from your phone, with a notification when someone needs you. End-to-end encrypted between your Mac and your phone.
- **Stepping away.** Keep the Mac awake while you're gone, from the desktop or your phone.
- **Auto mode, or approve everything.** Workers go ahead on their own by default. Turn auto mode off, and pushes, installs, deletes, network calls and anything outside the worktree wait for you to approve.
- **Pam, your office secretary.** Ask her to change a setting, manage spaces or say what's new. She watches your PRs for conflicts, failing checks and new comments while you're away.
- **Office Memory.** When a review states a rule for the repo, the worker saves it, and the next worker on that code is briefed with it.
- **Plan on the corkboard.** A Planner reads your code and drafts the ticket, and one click files it.
- **Talk instead of type.** Hold Right Option to dictate. Speech is transcribed on your Mac.
- **Share an agent or a skill** with a teammate by username. Secrets are stripped before it leaves.

Your code, tickets, chats and sign-ins stay on your Mac, in `~/.agent-office`. Your agents talk to their own AI services, the same as in your terminal.

## Install

[Download the Mac app](https://theagentoffice.app/download/mac.dmg) (Apple Silicon), open it and drag The Agent Office to Applications. It's signed and notarized, and updates itself.

On Linux (x64), use the [AppImage](https://theagentoffice.app/download/linux.AppImage) or the [.deb](https://theagentoffice.app/download/linux.deb). On Windows 11, the Linux app runs in WSL.

You need git and a coding agent you've already signed in to. The app is free; your agent's own plan covers the AI.

## Packages

| Package | What it is |
|---|---|
| `packages/server` | The local office server: runners, tickets, workers, Office Memory |
| `packages/ui` | The office UI (3D scene and panels) |
| `packages/desktop` | The Electron app for macOS and Linux |
| `packages/extension` | The Chrome extension for QA bug reports |

## Develop

```sh
npm ci
npm run dev        # server + UI
npm run desktop    # the Electron app
npm test
```

Node 22.13 or later.

## Release

1. Bump `version` in `packages/desktop/package.json` and write `releases/<version>.md` (see `releases/_README.md`). Merge.
2. Tag `v<version>` on `main` and push the tag. The Desktop release workflow builds, signs and notarizes the Mac app, builds the Linux app, publishes both as a release in this repo, and sends the release email: a test to the internal list, then to everyone, with no approval step.

## Free, open source, and how we keep the lights on

The app is free, and its core is open source. To keep the project going, some extras will cost a small fee later, mostly features that run on our servers, like the phone connection and Slack beyond a basic level. Companies will get paid plans with team features and support. The code in this repo stays open under its license either way.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to file a good issue or pull request; contributors sign a [CLA](CLA.md) once. Report vulnerabilities privately, as [SECURITY.md](SECURITY.md) says.

## License

[Fair Core License 1.0](LICENSE) (FCL-1.0-ALv2): use, modify and share it for anything except a competing product or service. Each version becomes Apache 2.0 two years after its release.
