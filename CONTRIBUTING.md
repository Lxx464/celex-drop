# Contributing to Celex Drop

Issues and pull requests are welcome. Use English for user-facing text, documentation, issue descriptions, commit messages and pull requests.

## Design goals

- Keep the service lightweight and self-contained.
- Prefer the Node.js standard library, SQLite and the existing plain HTML/CSS/JavaScript frontend over additional runtime dependencies.
- Maintain the Celex design tokens, local assets, responsive layout and keyboard access.
- Preserve the distinction between public transfer links and privileged administration. Never weaken file isolation, expiry, quotas or authorization for convenience.

## Changes

1. Open an issue for significant design or behavior changes.
2. Use Node.js 24.15+ and run `npm test`. For UI changes, also run the Playwright smoke test documented in the README.
3. Add regression tests for changed behavior. Keep the change focused, and update the README and changelog where needed.
4. Open a pull request describing what changed, testing performed and any limitations.

Use synthetic test files. Never commit `.env`, real credentials, file data, private URLs or active transfer tokens. Report security issues as described in [SECURITY.md](SECURITY.md), not in public issues.
