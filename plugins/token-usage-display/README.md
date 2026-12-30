# 会话费用（Session cost）· `dsh-plugin-token-usage-display`

在输入框下方（`conversation.composer.dock`，排在本会话用量/上下文指示之后）显示**本会话累计的估算费用**，单位人民币：

```
≈¥1.234
```

鼠标点击金额会弹出**本会话各模型费用明细**：每个实际调用过的模型一行，显示调用次数、输入 / 缓存命中 / 输出 Token 与估算金额；本地部署的模型标记为「免费」，未配置单价的模型标记为「未定价」且不计入合计。

## 安装

**方式一（推荐）**：在 DSH 插件的「发现」页添加索引源

```
https://raw.githubusercontent.com/abcrabbit/dsh-plugin-index/main/index.json
```

然后搜索 `会话费用` 或 `dsh-plugin-token-usage-display` 安装。

**方式二（手动）**：下载本仓库（`git clone` 或页面 Download ZIP），在 DSH「设置 → 插件 → 添加插件 → 本地目录」中选择本目录。

- 兼容性：DSH 0.4.1 系列（在 `0.4.1-alpha.1` 上验证；插件声明 `engines.dsh: ^0.4.1-alpha.1`）。DSH 0.4.0 及更早版本请使用整包 v1.6.0
- 许可证：MIT

## 计费口径

- 会话中途切换模型时，按每次调用实际使用的 provider / model 分别归集 Token，再乘以该模型的价格后累计；不会把整套会话按当前模型重算。
- 本地 / 自建 provider（provider id 以 `local`、`ollama`、`lmstudio`、`vllm` 开头）默认按 **¥0** 计费；其他自建路由（例如 `my-gateway`、`my-local`）可在配置里用 `freeProviders` 追加。
- 数据来源是已持久化的会话日志（`assistant/message` 的记录用量，含失败重试等 `assistant/attempt` 中实际报告的用量），与 DSH 自身的 `tokenUsage` 投影同口径。
- 金额是**估算值**，不是账单；不调用任何模型，也不产生额外请求。

### 内置价格（2026-12-14 目录，人民币 / 百万 Token）

| 路由 | 模型 | 输入（缓存未命中） | 缓存命中 | 输出 |
|---|---|---|---|---|
| DeepSeek 官方（`deepseek-account` / `deepseek-official`） | `deepseek-flash` | ¥1 | ¥0.02 | ¥4 |
| DeepSeek 官方 | `deepseek-v4-pro` | ¥4.5 | ¥0.15 | ¥13.5 |
| MiniMax 官方（`minimax-cn`） | `MiniMax-M4` | ¥5 | ¥0.30 | ¥20 |
| MiniMax 官方 | `MiniMax-M3.1-Flash` | ¥1 | ¥0.10 | ¥4 |
| UncensoredLLM（`uncensoredllm`） | `glm-5.3-flash-uncensored` | ¥0.81 | ¥0.08 | ¥2.83 |
| UncensoredLLM | `glm-5.3-flash-abliterated` | ¥3.11 | ¥1.04 | ¥12.97 |
| UncensoredLLM | `glm-5.3-uncensored` | ¥2.17 | ¥0.61 | ¥6.51 |
| UncensoredLLM | `minimax-m3.1-flash-uncensored` | ¥0.28 | ¥0.03 | ¥1.13 |
| UncensoredLLM | `gpt-5.6-luna-uncensored` | ¥0.40 | ¥0.04 | ¥2.41 |
| UncensoredLLM | `gpt-6-luna-uncensored` | ¥0.42 | ¥0.08 | ¥1.34 |
| UncensoredLLM | `claude-haiku-5-5-uncensored` | ¥0.49 | ¥0.06 | ¥2.68 |
| UncensoredLLM | `muse-spark-1.3-contributor-uncensored` | ¥1.00 | ¥0.02 | ¥2.01 |
| UncensoredLLM | `gemma-4-12b-starry-ocean` | ¥1.17 | ¥0.59 | ¥5.85 |

- **DeepSeek 高峰/闲时**：工作日（周一至周五）北京时间 9:00–12:00、14:00–18:00 为高峰，按上表的 **2 倍**计；其余时段为闲时。插件按每条记录的调用时刻自动区分（不识别法定节假日，节假日按工作日处理）。
- **UncensoredLLM**（公开中转服务）：以美元计价，按 2026-12-14 汇率 `1 USD = 6.687954 CNY` 换算；目录取自 <https://uncensoredllm.ai/pricing-index.json>（as_of 2026-12-14）。价格表只是内置默认值，可随时用 `prices` 覆盖。
- **DeepSeek / MiniMax**：按官网人民币价（<https://api-docs.deepseek.com/zh-cn/quick_start/pricing/>、<https://platform.minimax.cn/docs/pricing/overview>）。
- 缓存写入（`cacheWriteTokens`）按输入价计费；DeepSeek 当前不收取缓存写入费。

## 更新价格 / 覆盖默认值

价格表在 Host 半 `index.js` 顶部（`DEEPSEEK_CNY`、`MINIMAX_CNY`、`UNCENSORED_LLM_USD`、`FREE_PROVIDER_NAMES`），也可以不改代码，在 profile 的 `cordis.patch.yml` 里给本插件行加配置覆盖：

```yaml
- id: token-usage-display
  name: 'dsh-plugin-token-usage-display'
  config:
    # 单模型覆盖（键是 provider/model），单位 ¥ / 百万 Token
    prices:
      openrouter/some-model:
        input: 2
        cacheRead: 0.2
        output: 8
        # 需要高峰倍率时再写；省略即不加倍
        peakMultiplier: 1
      my-free-relay/any-model:
        free: true
    # 额外按本地免费处理的 provider
    freeProviders:
      - my-local
      - my-gateway
    # 设为 false 可关闭 DeepSeek 的高峰 2 倍（全部按闲时价）
    peakPricing: true
```

配置只对**重启或重新加载本插件后**的新请求生效；已缓存的最多 10 分钟内的会话结果会保留到下次刷新。

## 接口

- Host 注册同源路由 `GET /dsh-token-usage/session-cost?sessionId=<id>&sig=<buckets>`，返回该会话按 `provider/model` 汇总的 Token 与估算费用（CNY）。该路由沿用 Web 服务器默认的认证要求。
- Client 用 `useProjection('tokenUsage')` 的累计值作为刷新信号：每次会话有新的模型调用结算就重新拉取；接口返回与投影的 Token 总数不一致且偏少时（持久化/投影时序差），最多重试两次。

## 限制

- 只读取本机会话日志并在本机计算；不上传数据、不调用任何模型。费用数字仅在本机 Web 页面显示。
- 只统计**本会话**日志里的调用；子代理在自己的会话里计费，不计入父会话。
- 只按 Token 估算，不含订阅、Batch 折扣、缓存存储费、图片/视频按次计费等特殊计费项。
- 遇到未知 provider/model（未配置单价）时该行显示「未定价」且不计入合计。
- 估算粗粒度到单次调用（按事件时刻判定高峰/闲时），与最终账单可能有差异。
