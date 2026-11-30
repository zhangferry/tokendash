# 模型价目更新与兜底规则（2026-11-30）

## 背景

用户反馈菜单栏顶部费用显示为 "Partial estimate" 文案而非金额。根因：

- 各解析器用**严格查价**（`modelCost(...) !== undefined` / `isModelPriced`）决定 `costAvailable`，
  未识别模型一律标记为 false，Swift/Web 据此用文案替代金额。
- 兜底价目 `FALLBACK_PRICING_MODEL = 'gpt-6.1-sol'` 本身可用（AMAX 表），但只影响金额，不影响标志。

## 规则变更

- **未识别模型一律按 gpt-6.1-sol 官方美元价估算，费用永远显示金额。** 新增
  `isPriceable()`（恒为 true，前提是兜底价目存在）与 `getPricingWithFallback()`；
  antigravity / codex / deepseek 的 `costAvailable` 改用它。
- `isModelPriced()` 与 `getPricing()` 仍为严格匹配，Web 用它列出"按兜底估算"的模型名（灰色
  `role="note"`），仅作提示，不再触发 partial estimate。
- 候选键新增去推理档位尾缀：`-(tiered-)?(low|medium|high|xhigh|max)$`，使
  `claude-opus-5-5-high`、`gemini-4-hydrogen-tiered-high` 命中基础模型价目。

## 价目（USD / 1M tokens，标准档）

| 模型 | 输入 | 输出 | 缓存读 | 缓存写 | 长上下文 |
|---|---|---|---|---|---|
| gpt-6.2-astra | 8 | 40 | 0.40 | 10 | >272K：16 / 60 / 0.80 / 20 |
| gpt-6.2-sol | 2 | 10 | 0.10 | 2.5 | >272K：4 / 15 / 0.20 / 5 |
| gpt-6-astra | 10 | 50 | 1.00 | 12.5 | >272K：20 / 75 / 2 / 25 |
| **gpt-6.1-sol（兜底）** | 2 | 10 | 0.10 | 2.5 | >272K：4 / 15 / 0.20 / 5 |
| gpt-6.1-terra | 1 | 5 | 0.05 | 1.25 | >272K：2 / 7.5 / 0.10 / 2.5 |
| gpt-6-sol | 2 | 10 | 0.20 | 2.5 | >272K：4 / 15 / 0.40 / 5 |
| gpt-5.6-terra | 2 | 12 | 0.20 | 2.5 | >272K：4 / 18 / 0.40 / 5 |
| gpt-5.5 / 5.5-pro / 5.4 / 5.4-pro | 5/30、30/180、2.5/15、30/180 | | | | 补齐 >272K 档 |
| claude-opus-5-5 | 4 | 20 | 0.20 | 5 | — |
| claude-opus-5 | 5 | 25 | 0.50 | 6.25 | — |
| claude-sonnet-5-5 | 2 | 10 | 0.10 | 2.5 | — |
| claude-sonnet-5 | 3 | 15 | 0.30 | 3.75 | — |
| gemini-4-hydrogen | 1.5 | 7.5 | 0.075 | — | — |
| gemini-4-neon | 3 | 15 | 0.15 | — | — |
| gemini-4-carbon / argon | 4 | 20 | 0.20 | — | 12-01 起（此前 2/10） |
| glm-5.4 | 1.4 | 4.4 | 0.26 | — | 与 glm-5.3 同价 |
| glm-5.3-flashx | 0.35 | 1.23 | 0.10 | — | — |
| deepseek-flash / v4-pro | 不变 | | | | 高峰 ×2（UTC 1–4、6–10） |

说明：

- gpt-5.6-sol 保留既有 5/30（促销价 4/20 至 2026-11-30 止），补 cacheWrite。
- Gemini 缓存读按官方 Hydrogen 行的 5% 推导到 Neon/Carbon/Argon；官方未公布 4 系长上下文档位，未加。
- GLM-5.4 API 尚未开放定价（官方"完成安全评估后开放"）；Coding Plan 抵扣系数 4.6/1.1/16 与
  GLM-5.3 的 8/2/28 元同比例，故沿用 5.3 价目。glm-5.3-flashx 由官方 2/7/0.57 元按项目既有汇率换算。
- claude-sonnet-5 无官方页面直接给出，按 4.6 同档 3/15 处理。

## 来源（2026-11-30 核对）

- OpenAI：[developers.openai.com/api/docs/pricing](https://developers.openai.com/api/docs/pricing)（Standard，短/长上下文）
- Anthropic：[platform.claude.com/docs/en/about-claude/pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- Gemini：[aistudio.google.com/docs/pricing](https://aistudio.google.com/docs/pricing)（经 [ofox 汇总](https://ofox.ai/blog/gemini-4-free-api-tier/) 交叉核对）
- GLM：[docs.bigmodel.cn API 定价](https://docs.bigmodel.cn/cn/guide/start/pricing)、[Coding Plan 概览](https://docs.bigmodel.cn/cn/coding-plan/overview)
- DeepSeek：[api-docs.deepseek.com pricing](https://api-docs.deepseek.com/quick_start/pricing/)

## 验证

- typecheck、348 项单测（新增 3 项价目/兜底用例）、E2E、Swift 测试、`build:app`。
- 实际 `3456`：`/api/daily?agent=antigravity` 与 `deepseek` 的 `costAvailable` 为 true，菜单栏顶部显示金额。
