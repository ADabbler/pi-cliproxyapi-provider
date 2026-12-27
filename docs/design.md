# How the CLIProxyAPI provider works

## Which models appear in `/model`?

The [Muse list](https://github.com/router-for-me/CLIProxyAPI/blob/main/internal/client/musecode/models.go) defines which model IDs the current CPA key can access. Chat overrides and references apply only to those IDs. CPA requests use the configured key as a Bearer token and reject redirects.

[Chat selection](../src/models.ts) excludes disabled models, models without text output, models with task words in their name or ID (`moderation`, `auto review`, `embedding`, `reranking`) and image-generation models. Set `enabled: true` in `models` to include a model excluded by a task word or one that generates both text and images.

For GPT models routed through Responses, an exact Codex `slug`/Muse `id` match supplies the fields below. Explicit values in `models` take priority over both sources.

| Pi field             | Muse                       | Codex                        |
| -------------------- | -------------------------- | ---------------------------- |
| `contextWindow`      | `limit.context`            | `context_window`             |
| `maxTokens`          | `limit.output`             | `max_tokens`                 |
| `input`              | `modalities.input`         | `input_modalities`           |
| Reasoning and levels | `reasoning` and `variants` | `supported_reasoning_levels` |

Registration requires a protocol, token limits, text or image input and a known `reasoning` value. Reasoning models also need a usable thinking level. Missing prices affect only cost estimates. Excluded chat models remain visible in `/cpa` with the reason.

## Classifier models

A Muse model produces a classifier only when the Codex row with the same ID has `supports_decisions === true`. Copilot-owned models produce only classifier entries; other owners can produce independent chat and classifier forms under the same ID. Chat and classifier overrides and references stay separate.

Classifier capabilities come from explicit `classifierModels` overrides, exact classifier references in Pi's built-in catalog or pi.dev, then Muse metadata. Codex chat limits are not classifier limits because CPA can populate them from a default chat template. A missing context window or unknown explicit reference excludes the classifier; disabled and incomplete entries remain visible in `/cpa`. Chat-only output limits and reasoning metadata are not required.

Classifiers use Pi's OpenAI Decisions implementation with the original CPA ID and configured credentials. Dispatch requires a current snapshot entry and a matching connection fingerprint. Local validation failures return an error without sending a request, and request failures never fall back to a chat protocol.

## How does the provider choose a chat protocol?

1. A per-model `api` in `models` overrides automatic selection.
2. The provider checks `owned_by`, then `family`. Channels serving multiple families also need a recognizable ID or display name.
3. If the channel is inconclusive, the provider uses the reference protocol when the best matches agree.
4. Unresolved models use `defaultProtocol`; `null` excludes them.

An explicit `reference` selects a chat reference by `provider/model-id`; an unknown reference excludes the model even when `api` is set. A pi.dev entry replaces a built-in entry with the same provider and model ID rather than merging their fields.

[Automatic lookup](../src/references.ts) normalizes case and separators, then tries the full CPA ID, the part after the last slash and the display name. If none match, it tries prefixes from longest to shortest at separator boundaries, preferring the original vendor. Exact and prefix matches can suggest a protocol and price; only exact matches supply missing limits, input types, reasoning support and thinking levels.

## How do protocols affect streaming?

The provider validates message inputs against the model's `input` list. Pi's streaming APIs send the original CPA ID to the configured server, and a failed request never switches protocols.

- **Responses:** Codex flags control grammar tools, tool search and mid-conversation reasoning updates. Tool search also preserves tools introduced later in the conversation.
- **Messages:** an exact Anthropic match can supply adaptive-thinking, temperature, strict-tool and mid-conversation capability flags.
- **Generative AI:** an exact or prefix Google match can supply `thinkingConfig`, `requiresToolCallId` and `supportsStrictMode`. A matching suffix alone does not imply reasoning support or a thinking level.

## How do caching and refresh work?

Network discovery fetches the Muse and Codex lists concurrently on every network sync. Failures have distinct semantics:

- Muse HTTP 401 clears active models and deletes a matching saved snapshot; other Muse failures preserve the last successful models.
- Codex HTTP 403 or 404 saves the chat models, creates no classifier entries and reports incomplete classifier discovery in `/cpa`.
- Other Codex HTTP, parsing or network failures preserve the last successful snapshot and models.

The extension's `models.json` stores a sync time, one entry per `(type, id)` and a fingerprint covering the provider ID, root URL, key, `defaultProtocol`, `models` and `classifierModels`. Restore requires a fingerprint match and rebuilds each `baseUrl` from the active root instead of trusting the file. Entries contain resolved capabilities or an exclusion reason; omitted prices count as $0.

`pi-dev.json` caches validated chat and classifier references for the installed Pi version. Other model types are ignored. Invalid rows are skipped and reported. If rows are skipped and no valid chat or classifier entries remain, the previous catalog is kept. With `autoUpdatePiDev` enabled, updates start when the cache is missing or at least 24 hours old; manual refresh always checks. Cached files carry a format marker; an older marker is ignored and the next update fetches without an ETag. ETag revalidation avoids downloading an unchanged catalog. Update failures leave the cached or built-in references in use and produce a `/cpa` warning.

Automatic refreshes reuse the Muse and Codex lists, including any Codex warning, for 30 seconds within a session. When environment credentials bootstrap discovery without a saved login or matching snapshot, the first background pi.dev check can reuse those lists.

Only the latest refresh can update active and saved models; cancelled or superseded refreshes leave both unchanged. Changing the default protocol refreshes CPA models using local references, and cancellation leaves the previous protocol in place.
