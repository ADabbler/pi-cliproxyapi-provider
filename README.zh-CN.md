<h1 align="center">CLIProxyAPI Provider for Pi</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/@dabblerli/pi-cliproxyapi-provider"><img alt="npm 版本" src="https://img.shields.io/npm/v/@dabblerli/pi-cliproxyapi-provider?logo=npm" /></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-2563EB" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> · 简体中文
</p>

将 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)（CPA）接入 [Pi Coding Agent](https://pi.dev)。插件自动同步可用的对话模型及其能力，并优先使用各模型的原生协议。

## 环境要求

- Pi Coding Agent
- 可访问的 CLIProxyAPI 服务和 API Key

## 安装

```sh
pi install npm:@dabblerli/pi-cliproxyapi-provider
```

更新：

```sh
pi update --extensions
```

## 快速开始

1. 在 Pi 中执行 `/login cliproxyapi`，输入 CPA 根地址（如 `http://localhost:8317`）和 API Key。插件会自动去掉地址末尾的 `/v1` 或 `/v1beta`。
2. 在 `/model` 中选择 `cliproxyapi` 下的模型。模型支持推理时，可用 `/thinking` 调整档位。

## 用 `/cpa` 管理模型

打开 `/cpa`，输入名称或 ID 搜索模型，按回车查看详情。如果在 `/model` 里找不到某个模型，可在 **Not listed** 中查看原因。

| 命令                  | 用途                                                   |
| --------------------- | ------------------------------------------------------ |
| `/cpa`                | 打开管理面板                                           |
| `/cpa status`         | 查看上次同步时间、模型数量和错误                       |
| `/cpa show <模型 ID>` | 查看模型协议、上下文和输出上限、参考价，或未列出的原因 |
| `/cpa refresh`        | 同步 CPA 模型并检查 pi.dev 更新，按 Esc 取消           |

启动 Pi 交互会话或打开 `/model` 时，插件会在后台同步模型。同步成功后，30 秒内再次打开 `/model` 会复用当前列表。要立即更新，可选择面板中的 **Refresh** 或执行 `/cpa refresh`。

## CPA 接口

插件使用配置的 API Key 请求以下 CPA 接口：

| 接口                               | 请求时机                     | 用途                          |
| ---------------------------------- | ---------------------------- | ----------------------------- |
| `GET /muse-code/models`            | 每次同步                     | 获取该密钥可用的模型及其能力  |
| `GET /v1/models?client_version=pi` | 有 GPT 模型使用 Responses 时 | 补充这些模型的 Codex 能力数据 |

## 配置

以下两项可在 `/cpa` → **Settings** 中修改，无需重载 Pi。

- **Default protocol**（`defaultProtocol`）用于无法识别协议的模型，默认为 Chat Completions。选择 **Hide unmatched models**（`null`）可在 `/model` 中隐藏这些模型。
- **Auto-sync from pi.dev**（`autoUpdatePiDev`）默认开启。后台同步时，若当前 Pi 版本没有对应的缓存，或距上次成功检查已满 24 小时，插件会向 pi.dev 查询最新的模型资料和参考价。关闭后仅在手动刷新时查询。

未登录时，可同时设置环境变量 `CPA_BASE_URL` 和 `CPA_API_KEY`。仅在不存在已保存的登录凭据时使用这两个变量，`CPA_BASE_URL` 的格式要求与登录时相同。

### 编辑 `config.json`

默认路径为 `~/.pi/agent/pi-cliproxyapi-provider/config.json`。密钥由 Pi 单独保存在 `auth.json`。修改 `config.json` 后执行 `/reload`，再打开 `/model`。

`models` 用完整的 CPA 模型 ID 覆盖已有模型的设置。下例让 `claude-sonnet-4-6` 使用 Messages 协议，以 `anthropic/claude-sonnet-4-6` 作为参考模型，并隐藏 `deepseek-v4.1-flash`。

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

`providerName` 只控制显示名称。`providerId` 用于登录（`/login <providerId>`）和指定模型（`<providerId>/<模型 ID>`），管理命令始终是 `/cpa`。修改 `providerId` 后需重新登录。修改 `baseUrl` 后，下次同步会将已保存的密钥发送到新地址。

### 单独配置模型

`models` 中每个模型的覆盖设置只需填写要修改的字段，未填写的字段继续使用从 CPA 自动发现的值。字段含义与 [Pi 模型配置](https://docs.pi.dev/latest/models-configuration#models)一致。

| 字段               | 取值             | 说明                                                                                                                                                                                                |
| ------------------ | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`          | 布尔值           | `false` 隐藏模型。同时支持文字和图片输出的模型默认隐藏，设为 `true` 后可参与对话。                                                                                                                  |
| `api`              | 协议值           | 覆盖[自动协议选择](docs/design.md)，取值见下表。                                                                                                                                                    |
| `reference`        | `提供商/模型 ID` | 从 Pi 内置目录或 pi.dev 公开目录中选定的参考模型，用于补全模型能力和估算价格。请求仍使用原始 CPA 模型 ID；找不到参考模型时，该模型不会出现在 `/model` 中。                                          |
| `input`            | 数组             | 模型支持的输入类型：`text`、`image`。                                                                                                                                                               |
| `contextWindow`    | 整数             | 上下文长度（token）。                                                                                                                                                                               |
| `maxTokens`        | 整数             | 最大输出 token 数。                                                                                                                                                                                 |
| `reasoning`        | 布尔值           | 模型是否支持推理。                                                                                                                                                                                  |
| `thinkingLevelMap` | 对象             | 将 Pi 的思考档位 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max` 映射为提供商取值；设为 `null` 表示禁用该档位。                                                                           |
| `cost`             | 对象             | 价格，单位为美元／百万 token。需同时填写 `input`、`output`、`cacheRead`、`cacheWrite`；可另设 `imageOutput`，或用 `tiers` 按输入 token 阶梯计费，每项包含阈值 `inputTokensAbove` 及该档的四项费率。 |

价格未知时，`/cpa` 会标明，Pi 将这部分费用估算为 0。

以下协议值也适用于 `defaultProtocol`：

| 协议             | 配置值                 | CPA 接口                                    |
| ---------------- | ---------------------- | ------------------------------------------- |
| Responses        | `openai-responses`     | `/v1/responses`                             |
| Messages         | `anthropic-messages`   | `/v1/messages`                              |
| Generative AI    | `google-generative-ai` | `/v1beta/models/{id}:streamGenerateContent` |
| Chat Completions | `openai-completions`   | `/v1/chat/completions`                      |

## 贡献

参见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

本项目采用 [MIT License](LICENSE)。
