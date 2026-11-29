# Antigravity 接入验证记录

日期：2026-11-29。开发方案见 [接入计划](../superpowers/plans/2026-11-29-antigravity.md)。

## 已交付范围

- 自动发现 `~/.gemini/antigravity`、`antigravity-ide`、`antigravity-cli`；可用 `TOKENDASH_ANTIGRAVITY_DIRS` JSON 数组替换默认目录。
- 只读解析 SQLite 的 Protobuf usage 和 JSONL；所有统计视图共享去重后的事件。未增加依赖，未修改 Antigravity 文件。
- 支持每日、模型、项目、hour/15m/5m/1m blocks、All Agents 和兼容 usage API；强刷可绕过解析缓存。
- token-only 来源隐藏不支持的 Sessions / 工具分析；API 显式处理该来源，避免回退 Claude。
- 内存缓存包含 DB/WAL、transcript 和 summary 的组合指纹。暂时读取失败或部分文件损坏时保留本进程的已有成功记录，并显示覆盖诊断；未持久化会话正文或认证信息。

## 本机核对

本轮实施期间出现 CLI 新数据，最初调研的 6 会话 / 20,277 token 是较早快照。最终本次验证快照如下，不能作为长期固定值：

| 项目 | 数值 |
| --- | ---: |
| 唯一会话 | 11 |
| SQLite 会话 | 7 |
| 旧 `.pb` 待支持会话 | 4 |
| 包含非零 usage 的会话 | 5 |
| 去重后用量事件 | 6 |
| 输入 token | 86,693 |
| 输出 token（包含 thinking） | 5,260 |
| 缓存读取 token | 14,939 |
| 缓存写入 token | 0 |
| 已记录合计 | **106,892** |

核对采用两条独立路径：

1. `npx tsx scripts/validate-antigravity-parser.ts`：比较 parser 的 daily、projects、hour blocks 合计，并输出脱敏覆盖数和诊断。
2. 单独使用 Python 只读 SQLite、最小 Protobuf wire decoder 提取各 generation 的主 usage，以会话和 response identity 去重；得到相同的 6 事件及四个用量桶。本机样本的额外 retry 项为镜像，未再追加消费。

这一交叉核对发现真实 CLI 样本会在两条 `gen_metadata` 行中复用同一个根 generation UUID，而 response ID 不同。最终 key 包含行 idx，且不同响应身份不能因 slot 相同而被丢弃；新增回归覆盖了该问题，保留其中 17,949 token（含 14,939 缓存读取）的独立请求。

## 自动化验证

- `npm run typecheck`：通过。
- `npm test`：44 个测试文件、324 项测试通过。
- `npm run build`：通过；保留现有 Vite chunk 大小提示。
- `npm run test:e2e`：56 项通过，其中 5 项为 Antigravity。
- `git diff --check`：通过。

新增 parser 测试 24 项、HTTP 集成 4 项、真实 SQLite 3 项。真实 SQLite 测试覆盖 Node 原生和模拟 Node 20 无内置 SQLite 时的 CLI 读取、hex/BLOB 一致性、URI 项目解码，以及 WAL 未提交写入、提交与 checkpoint 后的读取。部分环境缺少对应后端时按能力跳过该后端；本机原生和 CLI 均实际执行通过。未运行实际 Node 20 进程或 Windows/Linux 桌面安装验证。

独立代码审查按 Standards / Spec 两轴进行。审查中发现并修复了：同值不同响应误去重、部分身份的 retry 镜像双计、缺数据库时间时的关联 transcript 时间回退，以及部分解析失败覆盖成功快照。所有修复都有回归测试。

## 当前限制

- 4 个旧 `.pb` 会话尚不能离线读取。检查时没有运行中的 Antigravity language server，未调用历史 RPC，也未自动启动 App；这些会话显示为覆盖缺口。
- 有模型执行记录但缺少 usage 的会话保留“不完整”诊断，不通过文字长度估算，也不宣称与账户账单一致。
- Last-good 解析缓存仅在当前服务进程内有效；重启后重新从可读源文件构建。
- 费用遵循 TokenDash 原有参考价及 fallback 规则，不代表 Antigravity 订阅扣费。未知价目保留 `costAvailable=false`。
