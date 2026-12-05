---
name: backend
description: Design and implement reliable backend changes with clear boundaries, validation, safe errors, tests, and focused verification.
---

# Backend development

Use this skill for server routes, services, workers, persistence, integrations, configuration, authentication, and data-flow changes.

## Before coding

- Trace the request from its public boundary through validation, business logic, persistence, and emitted or returned data.
- Read nearby tests, types, error conventions, configuration, and package scripts.
- Identify compatibility constraints, authentication or authorization requirements, retries, timeouts, and side effects.

## Implementation standards

- Keep transport, domain logic, and persistence responsibilities separate.
- Validate untrusted input at the boundary and use shared schemas or types where available.
- Make errors explicit, actionable, and safe; never leak secrets or internal credentials.
- Prefer idempotent operations for retries and make state transitions observable.
- Reuse existing data-access, logging, configuration, and error helpers.
- Follow DRY for business rules and shared contracts, while avoiding speculative frameworks or abstractions.
- Protect backwards compatibility for API responses, persisted data, and CLI behavior unless a breaking change is intentional.
- Keep secrets out of source, logs, fixtures, and error messages.

## Verification

- Add focused unit or integration tests for the changed behavior and important failure paths.
- Test malformed input, missing resources, permission failures, retries, and boundary conditions when relevant.
- Run the narrowest relevant test suite, typecheck, and build; inspect the final diff for accidental schema or lockfile changes.
- Call out environment-dependent checks, migrations, or deployment steps that could not be run locally.
