# Contributing to pi-cliproxyapi-provider

## Prerequisites

- Node.js 22.19 or later
- npm
- `tar`, used by `npm run check` to extract the packed package

## Local development

Install dependencies and run the checks from the repository root:

```sh
npm ci --ignore-scripts
npm run check
```

`npm run check` runs Biome, TypeScript and the tests, then verifies model discovery and a streamed reply using the packed extension, an isolated Pi session and a local server.

- `npm test` runs the tests without packing the extension.
- `npm run pack:check` verifies the packed extension against an isolated Pi session and a local server.
- `npm run format` applies Biome’s formatting and safe fixes.
- `pi -e ./` loads the source for one session. Use `--agent-dir <dir>` with a separate directory to test login in isolation.

## Code map

| Area                                        | Source                                                   | Tests                   |
| ------------------------------------------- | -------------------------------------------------------- | ----------------------- |
| Configuration and schemas                   | `src/config.ts`, `src/schema.ts`                         | `test/models.test.ts`   |
| Model discovery, routing, and overrides     | `src/models.ts`, `src/discovery.ts`, `src/references.ts` | `test/models.test.ts`   |
| Provider, credentials, caching, and refresh | `src/provider.ts`, `src/index.ts`                        | `test/provider.test.ts` |
| Stream adapters                             | `src/streams.ts`                                         | `test/streams.test.ts`  |
| Commands and management panel               | `src/ui.ts`, `src/panel.ts`, `src/model-view.ts`         | `test/ui.test.ts`       |

Tests use `node:test`, synthetic CPA responses and temporary Pi directories. Add coverage for new behavior and its failure or cancellation paths. Do not call a live CPA server from the test suite.

## Documentation

Keep contributor and design documentation in English. Treat `README.md` as the source and keep `README.zh-CN.md` aligned whenever user-facing behavior changes. Update [the design](docs/design.md) for changes to model selection, routing or caching.

## Prepare a pull request

- Describe the behavior that changed and the checks you ran.
- Keep each pull request focused on one change.
- Use synthetic data in tests and issue reports. Keep credentials, private URLs and live responses out of both.
- Cover model selection in [model tests](test/models.test.ts) and outgoing requests in [streaming tests](test/streams.test.ts).
