# How the CLIProxyAPI provider works

## Which models appear in `/model`?

The [Muse list](https://github.com/router-for-me/CLIProxyAPI/blob/main/internal/client/musecode/models.go) defines which model IDs the current CPA key can access. Overrides and public references apply only to those IDs. To fetch model lists from CPA, the provider sends the configured key as a Bearer token and rejects redirects.

[Model selection](../src/models.ts) excludes disabled models, models without text output and classifiers identified by CPA. Set `enabled: true` to include a chat model whose name or ID suggests a different task, or a model that generates both text and images.

For GPT models routed through Responses, [discovery](../src/discovery.ts) also consults the [Codex list](https://github.com/router-for-me/CLIProxyAPI/blob/main/internal/client/codex/models/models.go) when such a model remains after exclusions. When the Codex `slug` matches the Muse `id` exactly, Codex takes precedence for the fields below. Explicit overrides take priority over both sources.

| Pi field             | Muse                       | Codex                        |
| -------------------- | -------------------------- | ---------------------------- |
| `contextWindow`      | `limit.context`            | `context_window`             |
| `maxTokens`          | `limit.output`             | `max_tokens`                 |
| `input`              | `modalities.input`         | `input_modalities`           |
| Reasoning and levels | `reasoning` and `variants` | `supported_reasoning_levels` |

Registration requires a protocol, token limits, a supported input type (text or image) and a known value for `reasoning`. Reasoning models also need at least one usable thinking level. Missing prices affect only cost estimates. Excluded models remain visible in `/cpa` with the reason.

## How does the provider choose a protocol?

1. A per-model `api` overrides automatic selection.
2. The provider checks `owned_by`, then `family`. Channels such as Antigravity serve multiple model families and also need a recognizable ID or display name.
3. If the channel is inconclusive, the provider uses the reference protocol when the best matches agree.
4. Unresolved models use `defaultProtocol`. A value of `null` excludes them.

An explicit `reference` selects a specific provider and model ID. An unknown reference excludes the model even if `api` is set. When Pi’s built-in catalog and pi.dev list the same provider and model ID, the provider uses the pi.dev entry without merging fields from the built-in entry.

Without `reference`, [automatic lookup](../src/references.ts) normalizes case and separators, then checks the full CPA ID, the part after the last slash and the display name. If none match, it tries prefixes from longest to shortest at boundaries such as spaces, hyphens and parentheses. For each candidate, it prefers the original vendor.

Both exact and prefix matches can suggest a protocol and price. Only exact matches can fill in missing token limits, input types, reasoning support and available thinking levels.

## How do protocols affect streaming?

Before sending, the provider checks message inputs against the model’s `input` list. [Pi’s streaming APIs](https://github.com/earendil-works/pi/tree/main/packages/ai/src/api) send the original model ID to the configured CPA server. A failed request never switches protocols.

- For **Responses**, Codex flags control grammar tools, tool search and mid-conversation reasoning updates. Tool search also sets `supportsMidConvoSystemMessages` so Pi preserves tools introduced later in the conversation.
- For **Messages**, the provider copies compatibility flags only from an exact Anthropic match. These flags cover adaptive thinking, temperature support, strict tools and changes to effort, system messages and tools during a conversation.
- For **Generative AI**, the provider copies `thinkingConfig`, `requiresToolCallId` and `supportsStrictMode` when present on an exact or prefix match from Google Generative AI or Vertex. For example, `gemini-helium-tiered-high` inherits the flags declared by `gemini-helium`. The suffix does not determine reasoning support or select a level.

## When can the provider reuse cached data?

- The extension’s `models.json` stores a connection and configuration fingerprint, the sync time and one entry per CPA model. The [provider](../src/provider.ts) restores entries only when the provider ID, root URL, key, default protocol and model overrides match. The order of keys in an override does not affect the fingerprint.
- Available entries store the resolved protocol and capabilities. The provider builds each endpoint from the active root URL and protocol. An omitted name uses the CPA ID. An omitted cost means the price is unknown and Pi counts it as zero. Excluded entries store the ID, a distinct display name if present and the reason for exclusion.
- `pi-dev.json` stores chat references for the installed Pi version. The provider validates chat entries, including those without a type, and skips other model types. Entries that fail validation are skipped and counted in the `/cpa` warning; if no chat entry is valid, the update fails and the existing catalog is kept. An ETag lets pi.dev confirm that the catalog is current without resending it.

Automatic refreshes reuse CPA results for 30 seconds within a session. With environment credentials, no saved login and no matching cache, the [extension](../src/index.ts) fetches the list before Pi selects the initial CLI model. The first background price check can reuse those responses.

Only the latest refresh can update the saved and active model lists; cancelled or superseded refreshes leave both unchanged. With an active list, changing the default protocol in `/cpa` refreshes CPA models using local references. Cancellation leaves the previous protocol in place.

HTTP 401 from the Muse list clears the matching model list. Other CPA errors, including failures on the Codex endpoint, preserve the last successful list. Use `/cpa refresh` to retry. A completed refresh saves a successful pi.dev update, replacing an invalid public cache. If the update fails, `/cpa` reports the error and identifies the cached or built-in references in use.
