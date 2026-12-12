# Contributing

Thanks for helping make The Agent Office better.

## Issues

Bugs, ideas and questions are all welcome as [issues](https://github.com/theagentoffice/the-agent-office/issues). You can also ask Pam in the app to send feedback.

**Before you open one,** search the open and closed issues, in case it's already there.

**For a bug,** include:

- The app version and your OS: macOS on Apple Silicon, Linux (which distro) or Windows 11 with WSL
- Which coding agent the worker used: Claude Code, Codex, Copilot or Cursor
- What you did, what you expected, and what happened instead
- Any error text, exactly as shown

**For an idea,** say what you're trying to do and what gets in the way, not only the feature you have in mind.

**Leave out anything private:** API keys, tokens, passwords, customer data, and code you can't share. Logs in `~/.agent-office/logs` can hold paths and repo names, so check them before you paste.

## Security

Don't report a vulnerability in a public issue. See [SECURITY.md](SECURITY.md).

## Pull requests

Pull requests are welcome.

1. **Open an issue first** for anything bigger than a small fix, so we can agree on the approach before you write it. Small fixes (typos, an obvious bug) can go straight to a pull request.
2. **Keep it to one change.** A focused pull request gets reviewed sooner. Leave unrelated refactors and formatting out.
3. **Add or update tests** for what you change, and run `npm test` (and `npm run typecheck` where a package has it). Run `npm run lint` too, here for every package or in one package for just that one; the rules are in `eslint.config.mjs`. CI runs the same checks, and they must pass.
4. **Describe what changed and why,** and how you checked it. Screenshots help for anything visual.
5. **Sign the CLA.** On your first pull request, the CLA Assistant bot asks you to sign the [Contributor License Agreement](CLA.md) with Six One Inc. It takes one click, and you keep your copyright. We can't merge until it's signed.

Workflows on pull requests from new contributors run once a maintainer approves them, so CI may wait a little. We may ask for changes, or close a pull request that doesn't fit the project; it's nothing personal.

## Forks and the license

The code is under the [Fair Core License](LICENSE) (FCL-1.0-ALv2). You can use, modify and share it, and run your own build, for anything except a product or service that competes with The Agent Office. Each version becomes Apache 2.0 two years after its release.

## Be kind

Assume good intent, keep it about the work, and be patient with people new to coding agents. We'll lock or remove threads that don't.
