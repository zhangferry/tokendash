# Antigravity token 数据格式：外部原始资料

调研日期：2026-11-29。本文仅记录外部文档与源代码；本机样本由主调研单独记录。未修改业务代码。

## 结论与证据边界

建议以本地 SQLite 为主要数据源，JSONL 作为可选兼容源与交叉校验；先实现离线精确 token 统计。较旧 `.pb` 历史需要单独标识覆盖缺口，不能直接承诺离线支持。以下内部字段是社区实现的逆向结果，并非 Google 承诺稳定的公开存储协议。

## 1. 官方已公开的能力

[Google Antigravity CLI statusline 文档](https://antigravity.google/docs/cli/statusline/)公开 `conversation_id`、`transcript_path`、`workspace`、`model`，以及 `context_window.total_input_tokens` / `total_output_tokens` / `current_usage`；后者包含 input/output/cache creation/cache read。文档明确 `transcript_path` 指向的文件可能尚不存在。状态栏费用是按目录价格计算的估算。

这能证明产品有 token 与 transcript 输出，但不能证明历史日志完整性，不能把状态栏累计快照直接逐次求和，也不能证明桌面版内部 SQLite/RPC 是受支持的公共接口。

## 2. SQLite 与 protobuf：优先参考实现

固定版本：[ccusage/ccusage `34c6eb2d6ce965a1fd0d2cda62b9b37a3eade949`](https://github.com/ccusage/ccusage/tree/34c6eb2d6ce965a1fd0d2cda62b9b37a3eade949/rust/adapters/antigravity)。

- [SQLite reader](https://github.com/ccusage/ccusage/blob/34c6eb2d6ce965a1fd0d2cda62b9b37a3eade949/rust/adapters/antigravity/src/parser/sqlite.rs)：只读读取 `gen_metadata(idx,data)` 与可选 `steps`；`trajectory_metadata_blob` 可提供会话时间回退。单次生成时间优先，不能用数据库 mtime 给历史逐条定日。
- [protobuf decoder](https://github.com/ccusage/ccusage/blob/34c6eb2d6ce965a1fd0d2cda62b9b37a3eade949/rust/adapters/antigravity/src/parser/proto.rs#L21)：`gen_metadata.data` 的 `1.4` 是主 usage，`1.17.2` 是重试 usage，`1.19` / `1.21` 是模型文本；`1.9.4` 是生成时间。根字段 2 是关联 step indices；不能直接假设 gen_metadata.idx 等于 steps.idx。`steps.metadata` 的字段 9 也是 usage，28.2 是重试。

usage 内字段表（同一 decoder 148–162 行）：

| 字段号 | 内容 |
| --- | --- |
| 1 | 模型枚举，不能当 token |
| 2 | uncached input tokens |
| 3 | total output tokens，包含 reasoning |
| 4 / 5 | cache creation / cache read tokens |
| 9 / 10 | reasoning / visible response tokens |
| 7 / 11 / 12 | message ID / response ID / provider assigned message ID |

字段缺失不是已发生的消费证明。只有模型枚举、没有 token 的生成行不能算一次有用量的调用。

该 decoder 在第 55 行特别记录：`retry_infos` 会重复主调用，需要移除一条主调用镜像，同时保留真正的其他重试。一个 usage 又可能出现在 steps、generation、复制的会话库中，必须归一后去重，不能遍历到多少份就累加多少次。

[归一化与身份处理](https://github.com/ccusage/ccusage/blob/34c6eb2d6ce965a1fd0d2cda62b9b37a3eade949/rust/adapters/antigravity/src/parser.rs#L202)保留 f3 总输出与 f9/f10 分项的一致性。对本项目建议：outputTokens 使用总输出，reasoning 只是其子集；total = input + cache creation + cache read + output，不能再加 reasoning。跨文件优先关联 response/provider/message ID；无 ID 时需测试 session/generation/step 身份回退，不能仅以 token 数相同判重。

## 3. JSONL：可用但不能先假设历史齐全

固定版本：[TokenUsageInsights `cf7e771771b7339f06fccf14c266d7aa0411d2de`](https://github.com/doggy8088/TokenUsageInsights/blob/cf7e771771b7339f06fccf14c266d7aa0411d2de/src/antigravity.rs#L247)。

该实现扫描 `brain/<id>/.system_generated/logs/transcript_full.jsonl`，只从 `PLANNER_RESPONSE` 读取 `input_tokens`、`output_tokens`、`cache_read_tokens`、可选 `cache_write_tokens`，以 `created_at` 定日。模型可来自 `model_id` / `model`，或从 SQLite 元数据补足。其源码把 fresh input 与 cache read 分开相加。

另有实现使用 `transcript.jsonl`，因此文件名需按本机存在性识别。两个 transcript 同时存在时应有优先级或身份判重，不能当两个独立来源累加。缺少 token 的行不应自动用文字长度估算混进精确统计。

## 4. 旧 `.pb` 与本地 RPC：兼容方向，未实测承诺

固定版本：[CodeBurn `3d6fea4408a1c6d838fd902f6fa37a661a8d7bf8`](https://github.com/getagentseal/codeburn/blob/3d6fea4408a1c6d838fd902f6fa37a661a8d7bf8/src/providers/antigravity.ts#L1810)。该实现对 `.db` 先直接读取；旧 `.pb` 依赖运行中的本地 language server，以 `GetCascadeTrajectoryGeneratorMetadata` 获取 usage，服务关闭时使用之前保存的结果缓存。其说明和源码均没有给出无需运行产品即可直接读取所有旧 `.pb` 的保证。

另一个原始实现 [ddarkr RPC client `6bd414b4b427cb31c56e98fc60e558981170dcc2`](https://github.com/ddarkr/antigravity-token-monitor/blob/6bd414b4b427cb31c56e98fc60e558981170dcc2/src/rpc/antigravityRpcClient.ts#L95)使用 localhost HTTPS Connect RPC、CSRF header，读取 generator metadata；轨迹摘要与详细轨迹分开获取。

本机旧文件是否确实加密、具体算法、能否被当前 App 完整加载，本次外部调研没有直接证明；不能只凭 `.pb` 扩展名认定内容格式。若后续做 RPC 兼容，应仅保存归一化用量、时间、模型、身份，避免缓存会话全文或 CSRF token；旧文件扫盘发现的 ID 应作为历史查询补充，而非相信活跃列表必然完整。

## 首版验证重点

1. 有 f3/f9/f10 的样本输出不重复计算 reasoning；只有 f3 也能保留输出。
2. 仅模型枚举的行不产生虚构 token 或调用次数。
3. 主 usage、retry 镜像、steps 与 gen_metadata、跨目录副本、两个 transcript 文件均不会重复计数；真正不同重试仍保留。
4. SQLite 正在写入时只读兼容 WAL；schema 漂移、busy、损坏、不完整日志需有诊断并保留其他正常文件统计。
5. 启动产品与退出产品后的离线统计一致；旧 `.pb` 缺口必须可见，不能显示成已完整统计的零用量。
6. 模型别名只做有证据的映射；未知模型仍计 token，费用保留未知状态，不把未知当免费。
