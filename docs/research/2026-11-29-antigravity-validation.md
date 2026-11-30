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

## 后续补齐：Coding Plan 与本机实际运行包

用户反馈菜单栏 Coding Plan 和 Web Agents 都不可见后，直接查询本机
`http://127.0.0.1:3456/api/agents` 与 `/api/quota`，两者均未包含 Antigravity。
原因有两项：此前没有额度适配器；用户运行的 `/Applications/TokenDash.app`
仍打包了 2026-11-12 的旧 daemon，仓库源码及 dist 更新没有更新该安装包。
新旧 package semver 同为 1.11.2，仅按版本号检查无法区分本地开发构建。

补齐内容：

- 使用已登录官方 CLI 的只读 `/usage` JSON 命令读取真实额度，详见
  [额度调研](2026-11-29-antigravity-quota.md)。不读取 OAuth、Keychain 或 CSRF；
  额度与历史 token 统计继续使用各自的实际来源。
- 增加 quota provider、schema、adapter 注册；Gemini 和 Claude/GPT 分别保留
  Weekly / 5-Hour 四个窗口。保留真实 remaining fraction，过滤 epoch 重置占位值。
- Swift 菜单栏与跨平台 popover 按模型组显示窗口名称，避免两组 5h / Wk 混淆。
- 修复强制刷新清空 last-good 的既有问题：仅使 fresh 缓存失效，查询失败时仍保留
  上次成功额度。没有 CLI 或未登录时显示明确状态，不静默隐藏已经发现的来源。

实际交付验证：

1. 重新构建前端、服务端和 Swift release，重新生成并验证 App 代码签名。
2. 停止已核验的旧 TokenDash App 和 daemon，将旧安装包保留到系统临时目录备份，
   替换 `/Applications/TokenDash.app` 并重新启动。未发布 npm/GitHub Release。
3. 对同一 `3456` 地址重跑原先失败的断言：Agents 包含 `antigravity`，quota 包含
   状态为 ok 的 Antigravity provider，四个窗口的周期为 300 / 10080 分钟。
4. 实际浏览器界面确认来源菜单包含 Antigravity，切换后显示 token 趋势和统计；
   同一已安装服务提供的 `/menubar.html` 显示 Antigravity、Gemini Models、
   Claude and GPT models 及四个额度窗口。原生 App 已重启，SwiftUI release 编译
   与测试通过；原生菜单栏的辅助功能接口读取超时，因此没有把 Web 预览冒充原生截图。

补齐后的完整验证：`npm run typecheck`、339 项单测、57 项 E2E、55 项 Swift 测试、
生产构建、Swift release 构建、App 打包及签名校验、`git diff --check` 均通过。
新增 15 项 quota 测试与 1 项 Coding Plan E2E，独立审查通过。上文的 324 / 56
为此前 token-only 里程碑的验证记录。

## 补齐：T3 Code 数据源自动发现

用户反馈 Antigravity 累计 token 很少、周额度却已 13%，且 17 点图表为空。复查确认根因是
**数据源漏扫**：用户通过 T3 Code 使用 Antigravity，该客户端以每账号的 `--gemini-dir` /
`--app-data-dir` 启动，历史写入
`~/.t3/userdata/providers/antigravity/<account>/antigravity-acp`，而发现逻辑只扫描
`~/.gemini/{antigravity,antigravity-ide,antigravity-cli}`。周额度百分比是账户级共享额度，
与本地记录的 token 数不构成线性换算；UI 现已标注 "Account quota used (CLI) · not a token
percentage"（SwiftUI 菜单栏与跨平台 popover）。

修复内容：

- `antigravityDataSources.ts` 自动枚举 T3 每账号目录（跳过隐藏项与 backup 目录）；扫描失败时
  报告覆盖不完整而不是静默忽略。`TOKENDASH_ANTIGRAVITY_DIRS` 自定义配置仍优先。
- 快照保留 `discoveryRoot`，父目录暂时不可读时按目录前缀保留 last-good 事件，而不是删除。
- 新增 `antigravityDataSources.test.ts`（发现、去重、失败路径）与
  `antigravityDiscoveryRecovery.test.ts`（权限失败恢复）。
- HTTP 集成新增 T3 用例：自动纳入 `~/.t3` 用量，并把 UTC `09:15` 事件放入上海时区 `17:00`
  分桶。
- 测试隔离：`antigravityRoutes.test.ts` 补充 `vi.stubEnv('DSH_HOME', ...)`。在 DeepSeek
  Harness 内运行时环境自带 `DSH_HOME=~/.dsh`，会让 `/agents` 误报 deepseek 可用。

验证（2026-11-29 21:00–21:05）：

- `npm run typecheck`、348 项单测、57 项 E2E、55 项 Swift 测试、`npm run build:app`、
  App 代码签名校验均通过。
- `npx tsx scripts/validate-antigravity-parser.ts`：36 个来源会话（T3 9 个），
  daily / projects / blocks 聚合一致，总计 **23,582,957 token**（输入 1,878,105、
  输出 218,204、缓存读取 21,486,648）。
- 已替换并重启 `/Applications/TokenDash.app`（旧包备份到系统临时目录）。对实际
  `http://127.0.0.1:3456` 强制刷新：`/api/daily?agent=antigravity` 总量 23,582,957，
  `/api/blocks` 当日 17:00 桶 6,404,308 token（另有 09/10/11/16/20/21 点数据），
  `/api/agents` 包含 antigravity，`/api/quota` Antigravity 四个窗口状态 ok。
  未发布 npm/GitHub Release。

## 修复：菜单栏把覆盖说明误报为"antigravity unavailable"

用户反馈菜单栏 token 统计不对。根因：Swift `BadgeUpdater.performFullUpdate` 把响应里的每条
`sourceErrors` 记为"该来源失败"，而 Antigravity 把两类**覆盖说明**（未计量 generation、
旧 `.pb` 不可离线读）也放进了 `sourceErrors`，于是菜单栏在数据读取成功（2,500 万+ token）
的情况下仍显示红色横幅 "Partial usage: antigravity unavailable."，并连带把费用标成
partial estimate。

修复：

- 协议：`SourceDiagnostics` 新增可选 `coverageNotes?: string[]`（Zod 同步），语义为"已知历史
  缺口，非读取失败"。Antigravity 的三类说明改走该字段；`sourceErrors` 只保留真实读取失败。
- 解析器快照缓存同时保存 notes；notes 不阻止缓存（只有 errors 才使快照不缓存）。
- Web：`mergeDiagnostics()` 在 All Agents 聚合中合并 notes；Dashboard 以 `role="note"`
  灰色文字显示 "Coverage notes: …"，不再触发 amber 的 "Totals are incomplete"。
- Swift：`DailyResponse/BlocksResponse/ProjectsResponse` 解码 `coverageNotes`，
  `AppState.coverageNotes` 去重排序后在 popover 以 9pt 次级文字显示，仅在无错误时出现。
- 测试：parser/routes 单测改为断言 notes 且 `sourceErrors` 为空；e2e fixture 改为
  `coverageNotes` 并断言不出现 "Totals are incomplete"；新增 Swift 用例
  `testCoverageNotesDoNotMarkReadableSourceUnavailable`。

验证（21:20–21:30）：typecheck、348 单测、57 E2E、56 Swift、`build:app`、签名校验通过。
替换并重启 `/Applications/TokenDash.app` 后，实际 `3456`：`/api/daily?agent=antigravity`
`sourceErrors` 为空、`coverageNotes` 2 条、总量 28,498,020；blocks 同样。

未改动：Antigravity 全部模型未定价（`costAvailable=false`），因此菜单栏费用仍显示
"Partial estimate"，这是既有约定，与来源可用性无关。

## 调整：Antigravity 卡片窗口顺序与提示文案（2026-11-30）

用户反馈菜单栏 Coding Plan 的 Antigravity 卡片 Week 与 5h 顺序反了，并要求去掉额度提示文案。

- 适配器 `normalizeAntigravityWindows` 现在在每个模型组内按窗口时长升序排列，chip 顺序为
  `5h → Wk`；组间顺序与数据不变。
- 删除 SwiftUI 与 popover 的 "Account quota used (CLI) · not a token percentage" 提示行。
- 测试：quota 单测按新顺序断言；Coding Plan E2E 断言每组 chip 标签为 `['5h','Wk']` 且不再
  出现提示文案。

补充（2026-11-30 22:50）：Antigravity 卡片隐藏默认组 "Gemini Models" 标签，仅第二组
（Claude and GPT models）显示名称；E2E 夹具 modelName 对齐为适配器真实输出。

## 会员类型（Plus / Pro / Ultra）：当前无法只读获取

- `agy -p /usage` 与 `agy -p /credits` 的结构化输出均无 plan/tier 字段（`/credits` 仅
  `remaining_credits`、`upgrade_uri`）；CLI 无 whoami/status 子命令；本地状态文件无订阅信息。
- 套餐名只存在于需要 OAuth 的后端接口：`cloudcode-pa.googleapis.com/v1internal:loadCodeAssist`
  （`ideType: ANTIGRAVITY`）返回 tier；`GetUserStatus` 返回 `planStatus.planInfo.planName` /
  `userTier.name`（CodexBar、vscode-antigravity-cockpit 均走此路）。读取它们需要使用 CLI 的
  OAuth token，与现有 "不读取凭据" 的额度适配边界冲突，需用户确认后再实现。
- 参考：[CLI commands](https://antigravity.google/docs/cli/reference)、
  [Plans](https://antigravity.google/docs/plans?hl=zh-cn)、
  [opencodex issue #6935](https://github.com/lidge-jun/opencodex/issues/6935)。
