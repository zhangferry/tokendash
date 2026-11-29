# Antigravity token 统计接入计划

日期：2026-11-29。状态：里程碑 A/B 已实现并验证；里程碑 C 的 4 个旧 `.pb` 会话仍明确显示覆盖缺口。见 [交付与验证记录](../../research/2026-11-29-antigravity-validation.md)。

## 目标与推荐方案

新增 `antigravity` 数据源，使 TokenDash 的 token 总量、每日趋势、模型分布、项目筛选和小时/分钟统计支持本地 Antigravity。沿用现有 parser 和多来源聚合机制，不新增依赖，不先做全局架构重构。

推荐 **SQLite 主读取 + JSONL 补充/交叉校验 + 独立旧历史适配**。首个可交付里程碑支持已验证的新格式、明确报告历史缺口；旧 `.pb` 的完整历史支持作为后续独立里程碑，不能在未验证时承诺全量历史。

依据：[本机调研](../../research/2026-11-29-antigravity-local.md)、[外部调研](../../research/2026-11-29-antigravity-external.md)。本机 App `2.36.0`，CLI 版本元数据 `1.5.19`；6 个唯一会话中 2 个是 SQLite、4 个只有旧 `.pb`。一个新会话的有效实际用量为 **20,277 token**；这不代表全部历史。

## 范围

首版包括：来源自动发现、真实上报 usage、输入/输出/缓存细分、模型/日期/项目聚合、blocks 四种粒度、All Agents 汇总、刷新及缓存、部分数据不可读提示。

首版不扩展代码修改量、工具分析、会话时间线、quota 或账户扣费查询。现有不支持的能力必须明确返回空数据并隐藏相应入口，不能回退读取其他 agent。

## 数据读取与统计口径

### 发现与优先级

1. 默认扫描 `~/.gemini/antigravity`，兼容发现 `antigravity-ide`；CLI 分离目录及环境变量只在官方资料/样本确认后加入，不盲目递归整个 `~/.gemini`。
2. 排除 `antigravity-backup` 等备份目录；规范化 realpath，防止软链接重复扫描。
3. 同一 conversation ID 在多个目录出现时合并为一个逻辑会话。以可关联的 usage 身份去重，不能仅选择 mtime 最新的副本，也不能把两个来源简单相加。
4. SQLite 为主。仅当数据库没有可用对应记录或格式不支持时，用同会话 JSONL 补充；先选择单一规范 transcript（优先 full，其次普通 transcript），chunks 只用于经验证的缺失补读。
5. 发现只有 `.pb` 或存在有模型执行但无 token usage 的会话时，保留可见的覆盖诊断。纯用户输入不自动认定为解析失败；“无 usage”“明确零 usage”“格式不可读”需要分别测试。

### 单一事件账本

内部事件保留 `conversationId, generationId/responseId, stepIndices, timestamp, model, project, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, sourceFormat`；所有视图由该账本派生。

- SQLite `gen_metadata.data → chat_model.field4` 读取主 usage；retry_infos 包含主调用镜像，去除一个对应镜像并保留真正独立重试。
- 通过 `steps.metadata.field9`、generation 的 `stepIndices` 和 response identity 关联重复表示。仅在 generation 缺对应 usage 时纳入 step fallback，不能重复加总。
- JSONL 按会话和 `step_index` 关联；重复、改写、流式快照采用替换/补全语义。数值相同的不同请求仍应分别保留。
- input 使用已验证的未缓存输入桶，缓存单列；默认 `totalTokens = input + output + cacheRead + cacheCreation`。缺省字段只有在已识别协议确认零值语义后才补零，不能把任意未知 schema 视为零用量。
- output 包含 reasoning。对于 SQLite 同时出现总输出及输出分项，按固定参考实现验证归一化规则；本机 `36 = 23 thinking + 13 visible`，TokenDash 的 output 为 36，不能变成 59。
- 只统计已记录真实 usage，`estimatedTokens = 0`；不通过字符长度补算旧会话，也不将上下文窗口大小/剩余额度当消费量。
- 取消或失败的调用如果持久化了实际 usage，仍应计入；不能只按 `status=DONE` 筛选。没有 usage 的执行行不产生虚构消费。
- 使用 generation 的消费时间或关联 step 时间，其次 transcript 事件时间；没有可信时间时诊断跳过，不用 mtime 填造日期。使用现有日期工具/Intl 时区能力，覆盖 UTC、上海及 DST 测试。
- 项目优先取 summary 的 workspace URI 并正确解码 `file://`。缺失时保留未关联项目；不取 TokenDash 当前 cwd，不依靠标题猜路径。
- 费用复用现有 `modelPricing.ts` 规则，明确属于参考估算。未知别名不得强配到相近模型；与现有 fallback 行为保持一致，同时保留 `costAvailable=false`，不能将缺价目解释成真实零费用。

### SQLite 兼容与缓存

- 复用 [`src/server/sqliteReader.ts`](../../../src/server/sqliteReader.ts:15) 的只读打开方式。为保持 Node 原生读取与 Node 20 的 sqlite3 CLI 返回一致，查询使用 `hex(data)` / `hex(metadata)`，避免 BLOB 被 JSON 字符串错误转码；只提取必要子消息，不落盘对话正文。
- 同一会话的 generation/step 使用一致读快照；读取中遇忙锁、半写或 schema 异常，保留此前成功快照并报告本次不完整，不覆盖成零。
- CLI fallback 每次 `all()` 都新开 sqlite3 进程，连续调用 `BEGIN`、查询、`COMMIT` 无法共享事务。优先用单条 SQL（如类型标记加 UNION ALL）返回相关 generation/step/metadata 记录；如确需多查询，新增兼容的单进程事务读取入口，并验证并发写入下的快照一致性。
- 按会话缓存解析后的 usage 元数据。失效指纹包含主 `.db` 及 `-wal` 的存在、mtime、size，JSONL 文件指纹、summary 项目元数据、parserVersion；不能仅按 `.db` mtime 判断。
- [`usageFileIndex.ts`](../../../src/server/usageFileIndex.ts:88) 当前仅按单文件 mtime/size 建索引，不可直接覆盖 WAL 场景。优先在 Antigravity adapter 内实现小范围组合指纹；如必须扩展共享工具，保持旧调用兼容并补回归测试。
- 解析缓存和计价缓存分开，汇率/价目改变只触发重新计价；`refresh=1` 绕过 HTTP 和解析缓存重新读取。
- 重复刷新、应用重启、WAL checkpoint、目录迁移均不能重复累计；只读解析不改变源数据。

## 实施里程碑

### A. 固定格式契约与最小验证器

新增脱敏合成 fixtures 和只读校验脚本，按数据库 → transcript 对照输入/输出/缓存/事件身份。将参考源码固定到提交版本并核对许可证，只参考协议和测试规则，不直接引入其 Rust 代码或新依赖。

验证器输出文件/会话覆盖数、可计量会话数、格式不支持数及总量。当前本机基准应得到 6 个唯一会话、2 个 SQLite 会话、其中 1 个具有非零 usage、4 个旧格式会话待支持，以及新格式记录合计 20,277；运行时数据可能变化，应对同一次快照比较，不能写死总量到长期测试。

完成条件：确认所有已读事件均只有一次贡献，区分主调用镜像、真实重试、缺 usage、零值和 reasoning 子集；格式变更能显式失败。

### B. 新格式 token 统计完整接入

| 位置 | 工作 |
| --- | --- |
| 新 `src/server/antigravityDataSources.ts` | 路径发现、会话合并、格式及覆盖诊断 |
| 新 `src/server/antigravityParser.ts` | 最小 Protobuf 解码、JSONL fallback、统一事件与三类聚合；解码长度/varint/整数范围限制 |
| `src/server/agentDetection.ts:30`、`src/server/routes/api.ts:101` | `AvailableAgents` 和 `/agents` 加入 antigravity；按数据存在/可访问发现，不能只检查 App 安装 |
| `src/server/routes/daily.ts:45`、`projects.ts:45`、`blocks.ts:59` | 显式 parser 分发、schema 验证、sourceErrors 与缓存 |
| `src/server/routes/monthly.ts:28`、`session.ts:28` | 兼容端点显式分发，避免未知 agent 回落 Claude |
| `src/server/routes/analytics.ts:19`、`:55` | 首版返回 EMPTY_ANALYTICS，禁止回落 Claude 工具统计 |
| `src/client/components/Dashboard.tsx:35`、`:196`、`:532` | AgentId、来源名称/样式、能力隐藏及覆盖不完整提示 |
| `src/client/utils/agentAggregation.ts:7`、`src/client/components/AllAgentsStats.tsx:8` | 来源标签；验证动态 All Agents 聚合及部分失败状态 |
| `src/server/sessionAnalyticsParser.ts:1005` | 明确 token-only 策略，保持 sessions/details 空结果及 UI 空态，不伪造会话事件 |
| `src/shared/types.ts:6`、`src/shared/schemas.ts` | 优先复用 sourceErrors；只有现有字段不能表达覆盖状态时才做最小兼容扩展 |
| `README.md` | 数据路径、支持格式、token 定义、费用性质及旧格式限制 |

源码行号是规划时锚点，实施时以符号定位。桌面 popover 和 Swift badge 动态枚举 `/agents`；首版只做回归验证，出现硬编码遗漏再改原生代码。

完成条件：新格式在 Antigravity 和 All Agents 中可用；daily、projects、blocks 总量一致；所有兼容路由显式处理该来源；旧历史缺口和单库失败可见；无需启动 Antigravity 即可读已落盘数据。

### C. 旧 `.pb` 历史补齐

先验证运行中的本地 language server 是否能列出并读取 4 个旧会话的 generator metadata，以及分页、失败重试和 usage 完整性。参考 RPC 仅为候选路径，本轮没有实际运行进程，尚未验证。

若可用：只对 loopback 的已识别本地服务进行有超时、限制并发的只读 metadata 查询；CSRF 只在内存使用，不存日志或索引。结果转入同一事件账本，按会话和请求身份与新版库合并；只缓存 token 元数据，使 App 关闭后仍能显示已采集历史。不要自动启动应用、触发模型调用或写入/迁移源会话。

若不可用：调查官方导出接口或迁移后读取方式；交付 B 时继续明确展示旧格式缺口，不承诺历史完整。此项完成标准是本机 4 个旧会话均有明确“成功读取”或“无法读取”的结果；只有全部读取并验证去重后，才将本机历史覆盖标记为完整。

## 测试与验收

1. Parser：SQLite-only、JSONL-only、两者共存、四份 transcript 重复、目录迁移副本、同值独立请求、主调用镜像与独立重试、取消/失败但已有实际 usage、仅模型枚举、显式零 usage、reasoning 子集、未知模型、未知字段、畸形/超限 Protobuf、截断 JSONL。
2. 存储：WAL 变化但 DB 不变、WAL checkpoint/消失、数据删除、锁定、权限失败、一个库损坏但其他库正常、刷新失败保留上次成功值、汇率变化后重新计价。验证 Node 原生/CLI 两条 SQLite 路径的 hex/BLOB 一致性。
3. 聚合：daily totals = projects 合计 = blocks 合计；上海跨日、UTC、DST；hour/15m/5m/1m；缺项目仍计入总量；未知价目不影响 token；每次刷新结果幂等。
4. 路由：仿 [`deepseekRoutes.test.ts`](../../../src/__tests__/server/deepseekRoutes.test.ts:66)，覆盖 `/agents`、daily/monthly/session/projects/blocks，以及 analytics/sessions 空态，断言不混入 Claude。
5. UI：扩展 `e2e/fixtures.ts`，仿 `e2e/deepseek.spec.ts`，验证来源选择、模型/日期/项目筛选、All Agents、未知费用、旧历史不完整提示和失败刷新。使用 page.route 的合成数据，不依赖本机 Antigravity。
6. 集成门禁：`npm run typecheck`、`npm test`、`npm run build`，再执行 `npm run test:e2e`。package 当前无 lint 脚本，不虚列该命令。只新增文档的本轮不执行产品测试，不声称实现验证完成。

## 风险、取舍与退出条件

| 风险/取舍 | 对策 |
| --- | --- |
| SQLite/Protobuf 是内部协议，会随版本变化 | 固定来源版本、最小字段解码、parserVersion、明确未知 schema 诊断 |
| 只读 JSONL 更简单，但可能不覆盖重试与旧历史 | SQLite 主读取，JSONL fallback，不以 transcript 存在承诺完整 |
| 只走 RPC 可覆盖某些旧版本，但依赖运行进程 | 新版离线交付，旧格式 adapter 独立验证和缓存 |
| 过早承诺历史完整 | 把 4 个旧会话列作已知缺口，覆盖数与 token 总量分开报告 |
| 非零缓存、重试、子代理缺本机样本 | 参考协议造 fixture；后续实际样本通过相同验证器补证据 |
| 模型别名、项目缺失、费用不可映射 | 保存原始模型 ID，缺项目单列，沿用费用可用性标识 |
| 新来源接入遗漏兼容路由 | 路由测试显式检查不回落 Claude；不做本次范围外重构 |

建议按 A → B → C 顺序推进。B 是可独立交付的新版 token 支持；C 的完成决定能否宣称覆盖本机全部旧历史。
