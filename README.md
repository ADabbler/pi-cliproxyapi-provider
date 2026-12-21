<h1 align="center">CLIProxyAPI Provider for Pi</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/@dabblerli/pi-cliproxyapi-provider"><img alt="npm version" src="https://img.shields.io/npm/v/@dabblerli/pi-cliproxyapi-provider?logo=npm" /></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-2563EB" /></a>
</p>

<p align="center">
  English · <a href="README.zh-CN.md">简体中文</a>
</p>

Connect [Pi Coding Agent](https://pi.dev) to [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) (CPA). The extension automatically discovers chat models, syncs their capabilities and prefers each model’s native API.

## Requirements

- Pi Coding Agent
- A reachable CLIProxyAPI server and an API key

## Install

```sh
pi install npm:@dabblerli/pi-cliproxyapi-provider
```

Update with:

```sh
pi update --extensions
```

## Quick start

1. In Pi, run `/login cliproxyapi`. Enter the CPA root URL (e.g. `http://localhost:8317`) and an API key. The extension removes a trailing `/v1` or `/v1beta`.
2. Choose a `cliproxyapi` model in `/model`. On models that support reasoning, `/thinking` adjusts the level.

## Manage models with `/cpa`

Open `/cpa` and type a name or ID to search. Press Enter for model details. If a model is missing from `/model`, check **Not listed** for the reason.

| Command          | Action                                                             |
| ---------------- | ------------------------------------------------------------------ |
| `/cpa`           | Open the management panel.                                         |
| `/cpa status`    | Check the last sync, model counts and errors.                      |
| `/cpa show <id>` | See a model’s protocol, limits and prices or why it was excluded.  |
| `/cpa refresh`   | Sync CPA models and check pi.dev for updates. Press Esc to cancel. |

Pi syncs models in the background when you start an interactive session or open `/model`. For 30 seconds after a successful sync, `/model` reuses the current list. Use **Refresh** or `/cpa refresh` to update it immediately.

## CPA endpoints

The provider uses the configured API key with these CPA endpoints:

| Endpoint                           | When                            | Purpose                                                       |
| ---------------------------------- | ------------------------------- | ------------------------------------------------------------- |
| `GET /muse-code/models`            | Every sync                      | Lists the models available to the key and their capabilities. |
| `GET /v1/models?client_version=pi` | When a GPT model uses Responses | Adds Codex capability data for those models.                  |

## Configuration

Changes in `/cpa` → **Settings** take effect without a reload.

- **Default protocol** (`defaultProtocol`) applies to models with an unknown protocol. The default is Chat Completions. Choose **Hide unmatched models** (`null`) to exclude them from `/model`.
- **Auto-sync from pi.dev** (`autoUpdatePiDev`) is on by default. Background sync checks for model data and prices if the current Pi version has no cached catalog or the last successful check was at least 24 hours ago. Turn it off to check only on manual refresh.

Without a saved login, set both `CPA_BASE_URL` and `CPA_API_KEY`. The provider uses them only when no login credential exists. `CPA_BASE_URL` follows the same root URL rules as login.

### Edit `config.json`

The default path is `~/.pi/agent/pi-cliproxyapi-provider/config.json`. Pi stores your key separately in `auth.json`. After editing `config.json`, run `/reload` and open `/model`.

`models` overrides existing CPA models by full ID. This example routes `claude-sonnet-4-6` through Messages, uses `anthropic/claude-sonnet-4-6` as its reference and hides `deepseek-v4.1-flash`.

```json
{
	"baseUrl": "http://localhost:8317",
	"providerId": "cliproxyapi",
	"providerName": "CLIProxyAPI",
	"autoUpdatePiDev": true,
	"defaultProtocol": "openai-completions",
	"models": {
		"claude-sonnet-4-6": {
			"api": "anthropic-messages",
			"reference": "anthropic/claude-sonnet-4-6"
		},
		"deepseek-v4.1-flash": { "enabled": false }
	}
}
```

`providerName` sets the display name. `providerId` sets the ID in `/login <providerId>` and `<providerId>/<id>`. The panel command remains `/cpa`. Sign in again after changing `providerId`. Changing `baseUrl` sends the saved key to the new server on the next sync.

### Per-model settings

Each model entry in `models` only needs the fields you want to override. Omitted fields keep the values discovered from CPA. The fields match [Pi model configuration](https://docs.pi.dev/latest/models-configuration#models).

| Field              | Value               | Description                                                                                                                                                                                                                                     |
| ------------------ | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`          | boolean             | `false` hides a model. Models that generate both text and images are hidden by default; set `true` to use them for chat.                                                                                                                        |
| `api`              | protocol            | Overrides [automatic protocol selection](docs/design.md). See the protocol table below.                                                                                                                                                         |
| `reference`        | `provider/model-id` | Pi model from Pi’s built-in catalog or the pi.dev public catalog, used for missing capabilities and price estimates. CPA receives the original ID. An unknown reference keeps the model out of `/model`.                                        |
| `input`            | array               | Input types the model accepts: `text` and/or `image`.                                                                                                                                                                                           |
| `contextWindow`    | integer             | Context window in tokens.                                                                                                                                                                                                                       |
| `maxTokens`        | integer             | Maximum output tokens.                                                                                                                                                                                                                          |
| `reasoning`        | boolean             | Whether the model supports reasoning.                                                                                                                                                                                                           |
| `thinkingLevelMap` | object              | Maps Pi thinking levels `off`, `minimal`, `low`, `medium`, `high`, `xhigh` and `max` to provider values. Set a level to `null` to disable it.                                                                                                   |
| `cost`             | object              | Prices in USD per million tokens. Requires `input`, `output`, `cacheRead` and `cacheWrite`. Optional `imageOutput` adds image output pricing. Optional `tiers` list higher input ranges, each with `inputTokensAbove` plus the same four rates. |

When `/cpa` shows an unknown price, Pi estimates the cost at $0.

| Protocol         | `api` value            | CPA endpoint                                |
| ---------------- | ---------------------- | ------------------------------------------- |
| Responses        | `openai-responses`     | `/v1/responses`                             |
| Messages         | `anthropic-messages`   | `/v1/messages`                              |
| Generative AI    | `google-generative-ai` | `/v1beta/models/{id}:streamGenerateContent` |
| Chat Completions | `openai-completions`   | `/v1/chat/completions`                      |

These values also work for `defaultProtocol`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

This project is licensed under the [MIT License](LICENSE).
