# Project guidance

This Pi extension connects Pi to one CLIProxyAPI (CPA) server using one API key. It discovers available models, syncs their capabilities, and routes each model through a native protocol.

## Implementation

- The package ships TypeScript source directly. Use strict TypeScript, ESM, explicit `.ts` extensions on relative imports and type-only imports.
- Prefer Pi’s documented APIs and built-in protocol handling. Limit adapters to problems reproduced in Pi’s outgoing requests.
- Validate external data at the boundary. Surface failures and avoid speculative compatibility branches.

## Provider behavior

- Honor model overrides and send the original CPA ID, including aliases. Never retry a failed request through a different protocol.
- Treat `owned_by` and model family as routing hints only. Never infer token limits, inputs or reasoning from name similarity.
- Save keys only in Pi’s credential store. The configured `baseUrl` determines where the saved key is sent. Keep keys out of logs, diagnostics and caches.
- Keep browsing and diagnostics local. Reuse recent results for automatic refreshes and fetch a fresh CPA list on manual refresh. Only the latest refresh may update active or saved models.

## Interface and tests

- Keep `/cpa` commands and panel actions consistent. Show outcomes in summaries and explain exclusions and remedies in model details.
- Keep search and paging usable on narrow terminals. Show IDs to distinguish models with the same name.
- Use `node:test`, synthetic responses and isolated Pi directories. Live service calls require explicit authorization.
- Test observable behavior and contracts: request payloads and counts, saved state, ordering and the information users need to act. Assert exact wording only when callers depend on it, not explanatory or help text.
- Prefer positive assertions over absence checks. Do not assert that removed wording or behavior stays absent, and do not add negative checks already covered by a positive assertion.

## Documentation

- Keep [README.md](README.md) and [README.zh-CN.md](README.zh-CN.md) aligned.
- Put development commands and checks in [CONTRIBUTING.md](CONTRIBUTING.md) and model selection, routing and caching details in [docs/design.md](docs/design.md).
- Describe current behavior in documentation and comments. Omit session history, change summaries and future plans.

## Git and releases

- Commits, pushes, version changes, tags and publication require an explicit request. Pushing a matching version tag triggers npm publication.
- Keep each commit focused on one independently reviewable change, including related code, tests and documentation.
- Use `<type>(<scope>): <description>` by default, with a concise imperative description in English.
