# Antigravity 本机数据格式调研

日期：2026-11-29。范围：只读检查安装元数据、会话文件结构、SQLite schema、usage 字段和安装包二进制中的 Protobuf 字段标签。未读取登录凭据，未发起模型请求，未启动 Antigravity，未改写其数据。本文不保存对话正文、工具参数、完整会话 ID 或用户项目路径。

## 结论与覆盖边界

可新增独立来源 `antigravity`。本机新版存在可离线读取的实际 token 用量，适合使用 SQLite 主读取、JSONL 补充的方式接入；不能把旧版和新版统一当 JSONL 扫描。

本机包含 6 个唯一会话：2 个新版 SQLite 会话，以及 4 个旧 `.pb` 会话。2 个 SQLite 会话中，只有 1 个含有效非零 usage。旧目录存在相同会话的迁移副本，因此目录数量、文件数量不等于唯一会话数量。**20,277 是本次已读取的新格式记录合计，不能作为全部 Antigravity 历史总量。**

规划见 [Antigravity 接入计划](../superpowers/plans/2026-11-29-antigravity.md)；外部依据见 [外部调研](2026-11-29-antigravity-external.md)。

## 安装及路径

| 位置 | 本机观察 | 用途 |
| --- | --- | --- |
| `/Applications/Antigravity.app/Contents/Info.plist` | App 版本 `2.36.0` | 安装元数据，不作为统计来源 |
| `~/.gemini/bin/agy.version.json` | CLI 版本元数据 `1.5.19` | 未运行 CLI 获取版本 |
| `~/.gemini/antigravity/conversations/` | 2 个 `.db`、4 个 `.pb` | 新旧会话混合 |
| `~/.gemini/antigravity/conversation_summaries.db` | `conversation_summaries` 有 6 行 | 会话目录、项目关联和覆盖校验 |
| `~/.gemini/antigravity/brain/<id>/.system_generated/logs/` | 两个新会话均有 transcript 文件 | 可读 token 事件及时间 |
| `~/.gemini/antigravity-ide/conversations/` | 4 个与主目录同 ID 的 `.pb`，大小不同 | 迁移副本，不能再次计入 |
| `~/.gemini/antigravity-ide/.ide_migration` | 存在 | 支持“发生过迁移”的判断，不能由此推断具体迁移算法 |
| `~/Library/Application Support/Antigravity/User/globalStorage/state.vscdb` | 存在 | 本轮未读取其内容；首版统计不依赖它 |

另存在 `antigravity-backup` 目录，默认不应扫描备份。本机没有 `~/.antigravity`。其他系统及自定义目录尚未实测。

## 新版 SQLite

两个会话库均包含以下表：

- `trajectory_meta`：`trajectory_id, cascade_id, trajectory_type, source`。
- `steps`：`idx, step_type, status, has_subtrajectory, metadata BLOB, ...`。
- `gen_metadata`：`idx, data BLOB, size`。
- `executor_metadata`、`parent_references`、`trajectory_metadata_blob`、`battle_mode_infos`。

`gen_metadata.data`、`steps.metadata` 是 Protobuf，而非 JSON。本轮用只读 `sqlite3.connect(...?mode=ro)` 查询，以小型只读 wire decoder 定位结构；未增加项目运行依赖。

### 本机交叉校验

有效会话具有 1 条 generation、2 条 step；generation 的 `stepIndices` 指向 step 1。相同 usage 至少出现在：

- `gen_metadata.data → field 1 → field 4`。
- 同一 generation 的 `field 1 → field 17 → field 2`。
- `steps.metadata → field 9`。
- JSONL transcript 的模型行及其多个文件副本。

以上不能相加。generation/retry/step 需要按事件身份建立关联，不能简单用 token 数值做全局去重，否则会误删数值相同的独立请求。

| Usage 子字段 | 本机值 | 判断 |
| --- | ---: | --- |
| field 1 | 1525 | 模型枚举，不是 token |
| field 2 | 20,241 | 输入，与 JSONL `input_tokens` 一致 |
| field 3 | 36 | 总输出，与 JSONL `output_tokens` 一致 |
| field 4 | 缺省 | cache creation：本样本未出现非零值 |
| field 5 | 缺省 | cache read：JSONL 明确为 0 |
| field 9 | 23 | reasoning 子集；字段语义参考外部实现 |
| field 10 | 13 | 可见输出子集；23 + 13 = 36 |
| field 11、12 | 字符串 | 响应身份，文档不保存其原值 |

随 App 发布的 `Contents/Resources/bin/language_server` 含 Go Protobuf 标签：`InputTokens ... varint,2`、`CacheReadTokens ... varint,5`。字段号与本机记录及外部 parser 对应；这不是厂商承诺稳定的公开数据库协议。

另一个 SQLite 会话有 2 条 generation、3 条 step，但 usage 只包含模型枚举，没有 token 字段；JSONL 也只有用户输入。因此 **generation 行数不能当请求结算数，缺 usage 不能据此推定账单用量为零**。

## 新版 JSONL

同一会话存在四份表示：`transcript.jsonl`、`transcript_full.jsonl`、`chunks/transcript/00000000.jsonl`、`chunks/transcript_full/00000000.jsonl`。本机样本中四份内容相同；不能断言其他长会话也相同。

模型事件去除正文后的实际结构：

```json
{
  "step_index": 1,
  "source": "MODEL",
  "type": "PLANNER_RESPONSE",
  "status": "DONE",
  "created_at": "2026-11-29T01:50:58Z",
  "model": "gemini-4-hydrogen-high",
  "input_tokens": 20241,
  "cache_read_tokens": 0,
  "output_tokens": 36
}
```

同一 generation 的数据库 model config ID 为 `gemini-4-hydrogen`，display name 为 `Gemini 4 Hydrogen (High)`，因此需要在同一事件关联中消除模型名差异，不能未经证据把不同模型别名映射到同一公开价目。

此样本无缓存写入字段、无非零缓存、无重试失败、无子代理；相关行为必须另造合成 fixture，并根据固定版本的外部实现和后续样本校验。

## 时间、项目与旧格式

- transcript 的 `created_at` 是 UTC；对应 step metadata 含秒及纳秒时间。按事件时间转换至用户时区，不能使用文件 mtime 作为消费时间。
- `conversation_summaries` 有 `workspace_uris, project_id, parent_conversation_id, source, step_count, raw_summary` 等字段。旧 4 个会话的 workspace 非空，新 2 个会话为空。不能把当前 TokenDash 工作目录补作它们的项目，应保留“未关联项目”。
- `.pb` 样本以不透明二进制开头，非 SQLite、非 JSONL。本轮未解码，未从高熵前缀断言具体加密算法，也未验证在线 RPC 读取。外部工具有通过运行中的 language server 获取历史 metadata 的实现，只能视作后续验证路径。
- 调研时没有匹配到正在运行的 Antigravity / language server 进程，未实际调用 RPC。首版离线读取不应因此阻塞。

## 实测能证明的范围

三种新格式表示可对照到输入 20,241、输出 36、缓存 0、合计 20,277；这是读取方案的可行性证据。未完成产品 parser、跨平台、实时 WAL、缓存更新、旧格式或长期完整性验证，不能宣称已支持。
