---
name: frontend
description: Build and review accessible, responsive frontend changes with the repo's existing UI patterns and focused verification.
---

# Frontend development

Use this skill for changes to web or desktop UI, components, views, styling, client state, or browser interactions.

## Before coding

- Identify the owning package, entry point, component or view, state flow, and nearby tests.
- Read the existing styles, design tokens, layout primitives, and interaction patterns before adding new ones.
- Check the actual package scripts and use the repository's established build and test commands.

## Implementation standards

- Prefer existing components, helpers, and tokens over parallel implementations.
- Keep rendering, state transitions, and side effects separated and easy to follow.
- Make interactive controls keyboard accessible with visible focus states and sensible labels.
- Preserve responsive behavior at narrow and wide sizes; avoid fixed dimensions that break content.
- Represent loading, empty, error, disabled, and success states deliberately.
- Keep user-facing text clear and avoid putting business logic into presentation-only code.
- Follow DRY without creating generic components whose behavior is harder to understand than the duplication.
- Avoid unnecessary dependencies and broad style overrides.

## Verification

- Add or update focused tests for state and interaction behavior where the project supports them.
- Run the narrowest relevant typecheck, test, and build.
- For visual changes, check the affected view at desktop and mobile widths and inspect keyboard focus.
- Report anything that requires a real browser or desktop smoke test.
