# Security

If you find a security issue in The Agent Office, please report it privately, not in a public issue.

**[Report a vulnerability](https://github.com/theagentoffice/the-agent-office/security/advisories/new)** (GitHub's private vulnerability reporting). Only the maintainers see it.

Include what you found, how to reproduce it, the app version and your OS, and what an attacker could do with it. We'll reply, keep you posted while we fix it, and credit you in the advisory if you'd like.

We're especially interested in anything that could:

- Let a worker act outside its git worktree, or past an approval, with auto mode off
- Expose sign-ins, tokens or `~/.agent-office` data
- Break the end-to-end encryption between the Mac and the phone, or let someone else pair with an office
- Run code from a shared agent, skill or office without the user choosing it

Only the latest release gets security fixes.
