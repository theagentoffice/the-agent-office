# The Agent Office

A gamified office for your AI coding agents. Each agent is a worker at a desk: hire them onto tickets, watch them work, and run the office from your phone.

Website: https://theagentoffice.app

## Packages

| Package | What it is |
|---|---|
| `packages/server` | The local office server: runners, tickets, workers, Office Memory |
| `packages/ui` | The office UI (3D scene and panels) |
| `packages/desktop` | The Electron app for macOS |
| `packages/extension` | The Chrome extension for QA bug reports |

## Develop

```sh
npm ci
npm run dev        # server + UI
npm run desktop    # the Electron app
npm test
```

Node 20 or later.

## Release

1. Bump `version` in `packages/desktop/package.json` and write `releases/<version>.md` (see `releases/_README.md`). Merge.
2. Tag `v<version>` on `main` and push the tag. The Desktop release workflow builds, signs and notarizes the Mac app, builds the Linux app, publishes both as releases here and in [theagentoffice/releases](https://github.com/theagentoffice/releases) (which apps up to 0.17.0 check for updates), and sends the release email (the send to everyone waits for approval).

## License

[Fair Core License 1.0](LICENSE) (FCL-1.0-ALv2): use, modify and share it for anything except a competing product or service. Each version becomes Apache 2.0 two years after its release.

Pull requests aren't open yet; issues and feedback are welcome.
