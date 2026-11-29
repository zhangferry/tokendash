# Antigravity Coding Plan 额度来源调研

日期：2026-11-29。范围：只读官方文档、原始实现、本机已安装 CLI 的帮助及额度查询。未读取 Keychain、OAuth 凭据或 CSRF token，未修改业务源码、认证信息或用户配置，未发送模型请求。

## 结论

本机可以直接运行厂商 CLI 的额度命令取得真实分组额度，适合作为 TokenDash Coding Plan 的首选适配路径：

```text
~/.gemini/bin/agy -p /usage --output-format json --log-file /dev/null
```

使用 `execFile` 参数数组、`cwd=homedir()`、有限超时和 stdout 大小限制；不要把普通用户文本拼入 prompt，不打印完整 stdout/stderr，不由 TokenDash 读取或转发凭据。CLI 使用已有登录状态自行获取厂商额度。

本机约 7.95 秒完成，退出码 0，stderr 为空；`num_turns=0`、`conversation_id=""`，运行前后没有新增 conversation `.db`。结果证明本次命令没有启动模型 turn，也没有创建新会话。CLI 本身会刷新其运行状态与 quota 缓存，因此不应宣称绝对没有任何内部文件写入；`--log-file /dev/null` 避免每轮新增 CLI 日志。

## 官方依据与原始实现

- [官方 `/usage` 文档](https://antigravity.google/docs/cli/commands/usage)：`/quota` 是别名，命令刷新模型配置和额度；模型按共享配额分组，各组有独立五小时及周额度。它不是任意模型任务。
- [官方 headless 文档](https://antigravity.google/docs/cli/headless/)：`--output-format json` 返回一个完成对象；诊断输出到 stderr；非交互环境没有现成登录时返回认证错误。
- [固定版本原始实现](https://github.com/lobner/gemini-usage/blob/89c23ef416e073395903a6c280eb0e25a0f293cf/src/usage/mod.rs#L255)：使用相同 `/usage` JSON 命令和日志参数，按 `command.data.groups[].buckets[]` 读取窗口，并将 CLI 字段转成通用 quota 数据。本轮只参考协议，没有复制其 Rust 代码。

本机 `agy --help` 也列出了 `-p`、`--output-format` 和 `--log-file`。CLI 版本元数据此前为 `1.5.19`；本次没有执行更新命令。

## 脱敏后的实际结构

```json
{
  "conversation_id": "",
  "status": "SUCCESS",
  "response": "<text representation omitted>",
  "num_turns": 0,
  "usage": "<not used for plan quota>",
  "command": {
    "name": "usage",
    "data": {
      "description": "<description omitted>",
      "groups": [
        {
          "name": "Gemini Models",
          "buckets": [
            {
              "id": "gemini-weekly",
              "name": "Weekly Limit Remaining",
              "window": "weekly",
              "remaining_fraction": 0.9113549590110779,
              "reset_time": "2026-12-06T03:02:14Z"
            }
          ]
        }
      ]
    }
  }
}
```

省略了不参与 quota 的字段。以上 `usage` 的字符串是脱敏占位，不表示原字段实际类型；适配器只读取 `command.data.groups`。

本次实际窗口：

| 分组 | bucket ID | 周期 | 剩余额度 | 重置时间 |
| --- | --- | --- | ---: | --- |
| Gemini Models | `gemini-weekly` | weekly | 91.1355% | `2026-12-06T03:02:14Z` |
| Gemini Models | `gemini-5h` | 5h | 91.7305% | `2026-11-29T13:52:31Z` |
| Claude and GPT models | `3p-weekly` | weekly | 50% | `2026-12-06T02:40:13Z` |
| Claude and GPT models | `3p-5h` | 5h | 100% | `1970-01-01T00:00:00Z`，无有效重置时间 |

这些是当时快照，不是固定 fixture 预期值。没有拿到 planName，不能凭模型配额猜订阅等级。

## 归一化与错误处理建议

- `remainingPercent = remaining_fraction * 100`，`usedPercent = 100 - remainingPercent`。要求有限数值及合法范围；缺失不能擅自补为 0% 剩余。
- 每个 group/bucket 保持独立，显示分组名称及 5-Hour / Weekly，不能把额度平均或相加成单一窗口。
- `5h → durationMins=300`，`weekly → 10080`。其他周期仅在协议明确时转换，不猜未知窗口。
- 无效、epoch sentinel 或过期重置时间不能生成负倒计时。本机的 `3p-5h` 没有可用 reset，但 100% 剩余仍是真实值。
- 只接受 `status=SUCCESS`、`command.name=usage`、分组/桶结构可验证的结果，测试非零 `num_turns` 意外输出的拒绝路径。
- 无 CLI、未登录、超时、JSON 畸形等要作为结构化不可用状态。不能因此让已安装 Antigravity 从 Coding Plan 无提示消失；现有服务缓存应保留上一次成功快照。
- CLI 冷启动可能数秒，使用现有 quota 后台轮询/缓存，不能阻塞 token 总量刷新。避免并发启动多个相同额度查询。

## 本地 RPC 备选及证据边界

原始工具还有 loopback `LanguageServerService/GetUserStatus`、`GetCommandModelConfigs`、`RetrieveUserQuotaSummary` 适配。旧版 per-model 路径常见 `userStatus.cascadeModelConfigData.clientModelConfigs[].quotaInfo.remainingFraction/resetTime`，新版 grouped summary 可能更接近 CLI 的 groups/buckets。

这些 RPC 是内部协议；本轮无需它们即可读取全部本机可见四个窗口，因此没有读取进程环境中的 CSRF，也未实际调用 RPC。不能宣称已验证 App-only、IDE-only、Windows/Linux RPC 或未安装 CLI 的环境。需要后续兼容时再针对其真实安装版本验证，不能拿旧 per-model reset 推断五小时/周窗口。
