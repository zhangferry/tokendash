import Foundation

/// UI language. `.system` follows macOS (`Locale.preferredLanguages`); the
/// other two force a language regardless of the system setting so the user
/// can switch inside the app without relaunching.
enum AppLanguage: String, CaseIterable, Identifiable {
    case system
    case english = "en"
    case zhHans = "zh-Hans"

    var id: String { rawValue }

    /// Menu label shown in the Settings picker (each language in its own words,
    /// so a user who cannot read the current language can still find theirs).
    var label: String {
        switch self {
        case .system: return L10n.t(.languageSystem)
        case .english: return "English"
        case .zhHans: return "简体中文"
        }
    }

    /// The language actually in effect after resolving `.system`.
    var resolved: AppLanguage {
        switch self {
        case .system:
            let preferred = Locale.preferredLanguages.first?.lowercased() ?? "en"
            return preferred.hasPrefix("zh") ? .zhHans : .english
        default: return self
        }
    }

    /// Identifier for date / number formatting.
    var localeIdentifier: String {
        self == .zhHans ? "zh_CN" : "en_US"
    }

    /// Ident passed to the web dashboard (`?lang=`).
    var webTag: String {
        self == .zhHans ? "zh-CN" : "en"
    }
}

/// In-app string table. A plain Swift dictionary pair (rather than a String
/// Catalog) because the language must switch at runtime inside the packaged
/// SwiftPM executable, and because `CodingPlanTableTests`/`L10nTests` can
/// then assert both tables carry exactly the same keys — a missing translation
/// fails the build's tests instead of shipping English.
enum L10n {
    enum Key: String, CaseIterable {
        // Common
        case refresh, refreshing, dashboard, settings, quit, copy, done, cancel, save, close, loading, retry
        // Settings card
        case languageSystem, language, appearance, appearanceSystem, appearanceLight, appearanceDark
        case refreshInterval, refresh10Min, refresh30Min, refresh1Hour
        case hourlyRangeToday, hourlyRange3Hours, hourlyRange15Min, hourlyRangeTodayShort, hourlyRange3HoursShort, hourlyRange15MinutesShort
        case launchAtLogin, lowQuotaNotifications, lowQuotaThreshold, autoCheckUpdates, checkForUpdates, upToDate
        // Sections
        case codingPlan, usage, activity, trend, projects, models, sessions, agents
        // Status
        case stale, cached, noCodingPlan, noActiveLimits, authFailed, providerUnavailable, rateLimited, timedOut, malformedResponse
        // Quota window headers
        case quotaHour, quota5h, quotaWeekly
        // Main menu
        case quitTokenDash, editMenu, cut, copyAction, paste, selectAll
        // Settings
        case general, dataSources, codingPlans, notifications, aboutUpdates, backgroundRefresh, codexDataPaths, sshDevices,
             apiCredentials, apiCredentialsConnected, lowQuotaAlerts, alertThreshold, version, autoUpdateChecks,
             githubRepository, configure, manage, on, off, remove
        // Codex data sources sheet
        case codexDataSourcesTitle, codexDataSourcesIntro, loadingSettings, customPaths, customPathsHint,
             resolvedSources, pathsCount, readable, missing, sourceOfficial, sourceEnvironment, sourceCustom,
             savedRefreshing, saving
        // Credential sheet
        case codingPlanCredentials, credentialsIntro, credentialsSaved, removed, validating,
             validationRejected, validationRateLimited, validationTimedOut, validationUnavailable,
             validationMalformed, validationFailed, hintGlm, hintKimi, hintMiniMax
        // Coding plan table
        case unavailable, resetsSoon, resetsCountdown, resetsAt, quotaRefreshFailed
        // Popover / header
        case updatedTime, tokensToday, costToday, tokensAmount, quotaUnavailable
        case usageHistory, historyDays, historyWeeks, dailyBars, calendarHeatmap, historyTotal,
             historyCost, dailyAverage, missingHistoryPrices, quotaUsage, unlimitedQuota
        case loadingUsageData, noHistoryYet, todayAt,
             refreshingUsageData, refreshUsageData, partialEstimate, cacheRate, openWebDashboard, startingService
        // Chart / usage
        case noUsageYet, noUsageYetSentence, startSessionHint, tokensCount, input, output, cachedTokens,
             ago30m, now, noModelUsageToday, model, type
        // Menu bar tooltip / fetch status
        case loadingUsageTooltip, tooltipToday, tooltipTodayCache, partialEstimateShort, partialUsage,
             unableToFetchUsage
        // Notifications
        case quotaNotificationTitle, quotaNotificationBody
        // Errors
        case invalidApiUrl, httpError, nodeNotFound, daemonScriptNotFound, daemonTimeout
        // SSH device sheet
        case sshDestination, sshChoose, sshAdd, sshConnecting, sshRequirements, sshSaved, sshEmpty,
             sshInclude, sshPaused, sshSync, sshSyncing, sshLastSync, sshNever, sshCached, sshConfirm,
             sshConfirmRemove, sshPrivacy, sshLoadError, sshUpdateError, sshInvalidHost, sshDuplicate,
             sshLimit, sshConnection, sshPython, sshUntrusted, sshAuth, sshTimeout, sshTooLarge,
             sshInvalidData, sshNoUsage, sshBusy, sshMissing, sshStorage
    }

    /// `t(key)` with `String(format:)` arguments for keys holding `%@` / `%d`.
    static func t(_ key: Key, _ args: CVarArg...) -> String {
        String(format: t(key), arguments: args)
    }

    /// Locale for every formatter that produces UI text.
    static var locale: Locale { Locale(identifier: language.localeIdentifier) }

    static var language: AppLanguage { SettingsStore.shared.language.resolved }

    static func t(_ key: Key) -> String {
        table(for: language)[key] ?? en[key] ?? key.rawValue
    }

    static func table(for language: AppLanguage) -> [Key: String] {
        language == .zhHans ? zhHans : en
    }

    static let en: [Key: String] = [
        .updatedTime: "Updated %@", .tokensToday: "tokens today", .costToday: "cost today",
        .tokensAmount: "%@ tokens", .quotaUnavailable: "Couldn’t refresh coding plans",
        .refresh: "Refresh", .refreshing: "Refreshing…", .dashboard: "Dashboard", .settings: "Settings",
        .quit: "Quit", .copy: "Copy", .done: "Done", .cancel: "Cancel", .save: "Save", .close: "Close",
        .loading: "Loading…", .retry: "Retry",
        .languageSystem: "Match System", .language: "Language",
        .appearance: "Appearance", .appearanceSystem: "Match System", .appearanceLight: "Light", .appearanceDark: "Dark",
        .refreshInterval: "Refresh", .refresh10Min: "10m", .refresh30Min: "30m", .refresh1Hour: "1h",
        .hourlyRangeToday: "Today", .hourlyRange3Hours: "Last 3 Hours", .hourlyRange15Min: "Last 15 Minutes",
        .hourlyRangeTodayShort: "1D", .hourlyRange3HoursShort: "3H", .hourlyRange15MinutesShort: "15M",
        .launchAtLogin: "Launch at Login", .lowQuotaNotifications: "Low-quota Notifications", .lowQuotaThreshold: "Low-quota Threshold",
        .autoCheckUpdates: "Auto-check Updates", .checkForUpdates: "Check for Updates", .upToDate: "Up to date",
        .codingPlan: "CODING PLAN", .usage: "USAGE", .activity: "ACTIVITY", .trend: "TREND",
        .projects: "PROJECTS", .models: "MODELS", .sessions: "Sessions", .agents: "Agents",
        .stale: "stale", .cached: "cached", .noCodingPlan: "No coding plan configured.", .noActiveLimits: "No active limits reported.",
        .authFailed: "Authentication failed — check credentials", .providerUnavailable: "Provider unavailable right now",
        .rateLimited: "Provider throttled the request", .timedOut: "Provider timed out", .malformedResponse: "Unexpected provider response",
        .quotaHour: "1h", .quota5h: "5h", .quotaWeekly: "Wk",
        .quitTokenDash: "Quit TokenDash", .editMenu: "Edit", .cut: "Cut", .copyAction: "Copy", .paste: "Paste", .selectAll: "Select All",
        // Settings
        .remove: "Remove", .general: "General", .dataSources: "Data Sources", .codingPlans: "Coding Plans", .notifications: "Notifications",
        .aboutUpdates: "About & Updates", .backgroundRefresh: "Auto Refresh", .codexDataPaths: "Codex Data Paths",
        .sshDevices: "SSH Devices",
        .sshDestination: "SSH alias or user@host", .sshChoose: "Choose an alias from ~/.ssh/config",
        .sshAdd: "Connect and add", .sshConnecting: "Connecting…",
        .sshRequirements: "Use an alias from ~/.ssh/config or enter a host. SSH must work without prompts and the device needs Python 3.",
        .sshSaved: "Saved devices (%d)", .sshEmpty: "Only local usage is included.",
        .sshInclude: "Include %@ in usage totals", .sshPaused: "Paused",
        .sshSync: "Sync now", .sshSyncing: "Syncing…", .sshLastSync: "Synced %@",
        .sshNever: "No successful sync yet", .sshCached: "Showing saved usage.",
        .sshConfirm: "Remove this device and its saved usage?", .sshConfirmRemove: "Remove device",
        .sshPrivacy: "Enabled devices sync every 5 minutes. Conversations stay on the remote device.",
        .sshLoadError: "Couldn’t load SSH devices.", .sshUpdateError: "Couldn’t update devices. Try again.",
        .sshInvalidHost: "Enter an SSH alias or user@host. Set ports and keys in ~/.ssh/config.",
        .sshDuplicate: "This device is already listed.", .sshLimit: "Remove a device before adding another.",
        .sshConnection: "Connection failed. Check the host, network and SSH settings.",
        .sshPython: "Check that Python 3 is available over SSH.",
        .sshUntrusted: "Verify the host key in Terminal first.",
        .sshAuth: "Check that SSH key authentication works without prompts.",
        .sshTimeout: "The device took too long to respond. Try again.",
        .sshTooLarge: "Usage history exceeds the sync limit.",
        .sshInvalidData: "The device returned unreadable usage data.",
        .sshNoUsage: "No Codex or Claude Code usage found for this account.",
        .sshBusy: "A sync is in progress. Try again shortly.",
        .sshMissing: "Reopen this sheet to refresh the device list.",
        .sshStorage: "Couldn’t save usage. Check local disk space and permissions.",
        .apiCredentials: "API Credentials", .apiCredentialsConnected: "API Credentials · %d Connected",
        .lowQuotaAlerts: "Low Quota Alerts", .alertThreshold: "Alert Threshold", .version: "Version %@",
        .autoUpdateChecks: "Automatic Update Checks", .githubRepository: "GitHub Repository",
        .configure: "Configure", .manage: "Manage", .on: "On", .off: "Off",
        // Codex data sources sheet
        .codexDataSourcesTitle: "Codex Data Sources",
        .codexDataSourcesIntro: "Official Codex data is scanned by default. Add one or more custom Codex-compatible homes for non-official clients.",
        .loadingSettings: "Loading settings…", .customPaths: "Custom paths",
        .customPathsHint: "Multiple paths are supported: put one path per line. Each home should contain sessions/ or archived_sessions/; direct transcript folders also work.",
        .resolvedSources: "Resolved sources", .pathsCount: "%d paths", .readable: "readable", .missing: "missing",
        .sourceOfficial: "Official", .sourceEnvironment: "Environment", .sourceCustom: "Custom",
        .savedRefreshing: "Saved. Dashboard data is refreshing.", .saving: "Saving…",
        // Credential sheet
        .codingPlanCredentials: "Coding Plan Credentials",
        .credentialsIntro: "Keys are stored locally in ~/.tokendash/credentials.json and read by the local server only. They never leave your machine.",
        .credentialsSaved: "Credentials verified and saved.", .removed: "Removed.", .validating: "Validating…",
        .validationRejected: "The token was rejected. Check it and try again.",
        .validationRateLimited: "The provider is rate-limiting validation. Try again shortly.",
        .validationTimedOut: "Validation timed out. Check your connection and try again.",
        .validationUnavailable: "The provider is currently unavailable.",
        .validationMalformed: "The provider returned an unexpected response.",
        .validationFailed: "Unable to validate this token.",
        .hintGlm: "Zhipu / Z.ai plan token", .hintKimi: "Kimi access token", .hintMiniMax: "Subscription Key (sk-)",
        // Coding plan table
        .unavailable: "Unavailable", .resetsSoon: "resets soon", .resetsCountdown: "resets %@ · %@", .resetsAt: "resets %@",
        // Popover / header
        .usageHistory: "History", .historyDays: "30 days", .historyWeeks: "20 weeks",
        .dailyBars: "30-day bar chart", .calendarHeatmap: "20-week heatmap",
        .historyTotal: "Total %@", .historyCost: "Cost", .dailyAverage: "%@/day",
        .quotaRefreshFailed: "Refresh failed · Last updated %@",
        .quotaUsage: "%@ used · %@ remaining", .unlimitedQuota: "Unlimited",
        .missingHistoryPrices: "Showing tokens because some days have incomplete pricing.",
        .loadingUsageData: "Loading usage data…", .noHistoryYet: "No history yet.", .todayAt: "Today · %@",
        .refreshingUsageData: "Refreshing usage data…", .refreshUsageData: "Refresh usage data",
        .partialEstimate: "Partial estimate", .cacheRate: "%@ cache", .openWebDashboard: "Open web dashboard",
        .startingService: "Starting service…",
        // Chart / usage
        .noUsageYet: "No usage yet", .noUsageYetSentence: "No usage yet.",
        .startSessionHint: "Start a session to see your hourly breakdown.", .tokensCount: "%@ tokens",
        .input: "Input", .output: "Output", .cachedTokens: "Cached", .ago30m: "30m ago", .now: "now",
        .noModelUsageToday: "No model usage today.", .model: "Model", .type: "Type",
        // Menu bar tooltip / fetch status
        .loadingUsageTooltip: "TokenDash - loading usage data",
        .tooltipToday: "TokenDash - %@ tokens today (%@)", .tooltipTodayCache: "TokenDash - %@ tokens today (%@) | cache: %@",
        .partialEstimateShort: "partial estimate", .partialUsage: "Partial usage: %@ unavailable.",
        .unableToFetchUsage: "Unable to fetch usage from any source. Retrying…",
        // Notifications
        .quotaNotificationTitle: "%@ quota at %d%%", .quotaNotificationBody: "%@ has crossed the %d%% threshold.",
        // Errors
        .invalidApiUrl: "Invalid API URL", .httpError: "HTTP error %d",
        .nodeNotFound: "Node.js not found. Install Node.js to use TokenDash.",
        .daemonScriptNotFound: "Daemon script not found in app bundle.",
        .daemonTimeout: "Daemon did not start within 10 seconds.",
    ]

    static let zhHans: [Key: String] = [
        .updatedTime: "%@ 更新", .tokensToday: "今日 Token", .costToday: "今日费用",
        .tokensAmount: "%@ Token", .quotaUnavailable: "暂时无法刷新套餐额度",
        .refresh: "刷新", .refreshing: "刷新中…", .dashboard: "仪表盘", .settings: "设置",
        .quit: "退出", .copy: "复制", .done: "完成", .cancel: "取消", .save: "保存", .close: "关闭",
        .loading: "加载中…", .retry: "重试",
        .languageSystem: "跟随系统", .language: "语言",
        .appearance: "外观", .appearanceSystem: "跟随系统", .appearanceLight: "浅色", .appearanceDark: "深色",
        .refreshInterval: "刷新频率", .refresh10Min: "10 分钟", .refresh30Min: "30 分钟", .refresh1Hour: "1 小时",
        .hourlyRangeToday: "今天", .hourlyRange3Hours: "最近 3 小时", .hourlyRange15Min: "最近 15 分钟",
        .hourlyRangeTodayShort: "1天", .hourlyRange3HoursShort: "3时", .hourlyRange15MinutesShort: "15分",
        .launchAtLogin: "登录时启动", .lowQuotaNotifications: "额度不足通知", .lowQuotaThreshold: "额度不足阈值",
        .autoCheckUpdates: "自动检查更新", .checkForUpdates: "检查更新", .upToDate: "已是最新版本",
        .codingPlan: "编程套餐", .usage: "用量", .activity: "活动", .trend: "趋势",
        .projects: "项目", .models: "模型", .sessions: "会话", .agents: "Agent",
        .stale: "已过期", .cached: "已缓存", .noCodingPlan: "未配置编程套餐。", .noActiveLimits: "无生效中的额度。",
        .authFailed: "认证失败，请检查凭据", .providerUnavailable: "服务商暂时不可用",
        .rateLimited: "服务商限流", .timedOut: "服务商响应超时", .malformedResponse: "服务商响应异常",
        .quotaHour: "1小时", .quota5h: "5小时", .quotaWeekly: "周",
        .quitTokenDash: "退出 TokenDash", .editMenu: "编辑", .cut: "剪切", .copyAction: "复制", .paste: "粘贴", .selectAll: "全选",
        // Settings
        .remove: "移除", .general: "通用", .dataSources: "数据源", .codingPlans: "编程套餐", .notifications: "通知",
        .aboutUpdates: "关于与更新", .backgroundRefresh: "后台刷新", .codexDataPaths: "Codex 数据路径",
        .sshDevices: "SSH 设备",
        .sshDestination: "SSH 别名或 user@host", .sshChoose: "从 ~/.ssh/config 选择别名",
        .sshAdd: "连接并添加", .sshConnecting: "连接中…",
        .sshRequirements: "可选用 ~/.ssh/config 中的别名或手动输入。需支持 SSH 免交互登录，远程设备需安装 Python 3。",
        .sshSaved: "已添加设备（%d）", .sshEmpty: "目前只统计本机用量。",
        .sshInclude: "将 %@ 计入总用量", .sshPaused: "已暂停",
        .sshSync: "立即同步", .sshSyncing: "同步中…", .sshLastSync: "上次同步 %@",
        .sshNever: "尚未成功同步", .sshCached: "当前显示上次同步的用量。",
        .sshConfirm: "移除这台设备及其已保存的用量？", .sshConfirmRemove: "确认移除",
        .sshPrivacy: "启用后每 5 分钟同步一次用量，对话内容保留在远程设备上。",
        .sshLoadError: "无法加载 SSH 设备。", .sshUpdateError: "无法更新设备，请重试。",
        .sshInvalidHost: "请输入 SSH 别名或 user@host。端口和密钥可在 ~/.ssh/config 中配置。",
        .sshDuplicate: "此设备已添加。", .sshLimit: "设备数量已达上限，请先移除一台设备。",
        .sshConnection: "连接失败，请检查主机地址、网络和 SSH 配置。",
        .sshPython: "请确认能通过 SSH 运行 python3 命令。",
        .sshUntrusted: "请先在终端核对主机密钥。",
        .sshAuth: "认证失败，请确认 SSH 密钥支持免交互登录。",
        .sshTimeout: "设备响应超时，请重试。", .sshTooLarge: "用量记录过大，超出同步上限。",
        .sshInvalidData: "无法解析远程设备返回的用量数据。",
        .sshNoUsage: "此账号下没有找到 Codex 或 Claude Code 用量。",
        .sshBusy: "正在同步，请稍后重试。", .sshMissing: "请重新打开此窗口，刷新设备列表。",
        .sshStorage: "无法保存用量，请检查本机存储空间和文件权限。",
        .apiCredentials: "API 凭据", .apiCredentialsConnected: "API 凭据 · 已连接 %d 个",
        .lowQuotaAlerts: "额度不足提醒", .alertThreshold: "提醒阈值", .version: "版本 %@",
        .autoUpdateChecks: "自动检查更新", .githubRepository: "GitHub 仓库",
        .configure: "配置", .manage: "管理", .on: "打开", .off: "关闭",
        // Codex data sources sheet
        .codexDataSourcesTitle: "Codex 数据源",
        .codexDataSourcesIntro: "默认已扫描官方 Codex 数据。可为非官方客户端添加一个或多个自定义 Codex 兼容目录。",
        .loadingSettings: "加载设置中…", .customPaths: "自定义路径",
        .customPathsHint: "支持多个路径，每行一个。每个目录应包含 sessions/ 或 archived_sessions/，也可直接填写会话记录文件夹。",
        .resolvedSources: "生效的数据源", .pathsCount: "%d 个路径", .readable: "可读", .missing: "缺失",
        .sourceOfficial: "官方", .sourceEnvironment: "环境变量", .sourceCustom: "自定义",
        .savedRefreshing: "已保存，正在刷新数据。", .saving: "保存中…",
        // Credential sheet
        .codingPlanCredentials: "编程套餐凭据",
        .credentialsIntro: "密钥保存在本地 ~/.tokendash/credentials.json，仅由本地服务读取，不会离开你的设备。",
        .credentialsSaved: "凭据验证通过并已保存。", .removed: "已移除。", .validating: "验证中…",
        .validationRejected: "Token 已被拒绝，请检查后重试。",
        .validationRateLimited: "服务商限流，请稍后重试。",
        .validationTimedOut: "验证超时，请检查网络后重试。",
        .validationUnavailable: "服务商当前不可用。",
        .validationMalformed: "服务商返回了异常响应。",
        .validationFailed: "无法验证此 Token。",
        .hintGlm: "智谱 / Z.ai 套餐 Token", .hintKimi: "Kimi 访问 Token", .hintMiniMax: "订阅密钥 (sk-)",
        // Coding plan table
        .unavailable: "不可用", .resetsSoon: "即将重置", .resetsCountdown: "%@重置 · %@", .resetsAt: "%@ 重置",
        // Popover / header
        .usageHistory: "用量历史", .historyDays: "近 30 天", .historyWeeks: "近 20 周",
        .dailyBars: "近 30 天柱状图", .calendarHeatmap: "近 20 周热力图",
        .historyTotal: "合计 %@", .historyCost: "费用", .dailyAverage: "日均 %@",
        .quotaRefreshFailed: "更新失败 · 上次成功更新 %@",
        .quotaUsage: "已用 %@ · 剩余 %@", .unlimitedQuota: "不限量",
        .missingHistoryPrices: "部分日期的价格不完整，历史图按 Token 数量展示。",
        .loadingUsageData: "正在加载用量数据…", .noHistoryYet: "暂无历史记录。", .todayAt: "今天 · %@",
        .refreshingUsageData: "正在刷新用量数据…", .refreshUsageData: "刷新用量数据",
        .partialEstimate: "部分估算", .cacheRate: "缓存 %@", .openWebDashboard: "打开网页仪表盘",
        .startingService: "正在启动服务…",
        // Chart / usage
        .noUsageYet: "暂无用量", .noUsageYetSentence: "暂无用量。",
        .startSessionHint: "开始会话后可查看每小时用量。", .tokensCount: "%@ Tokens",
        .input: "输入", .output: "输出", .cachedTokens: "已缓存", .ago30m: "30 分钟前", .now: "现在",
        .noModelUsageToday: "今天暂无模型用量。", .model: "模型", .type: "类型",
        // Menu bar tooltip / fetch status
        .loadingUsageTooltip: "TokenDash - 正在加载用量数据",
        .tooltipToday: "TokenDash - 今日 %@ Tokens（%@）", .tooltipTodayCache: "TokenDash - 今日 %@ Tokens（%@）| 缓存：%@",
        .partialEstimateShort: "部分估算", .partialUsage: "部分用量：%@ 不可用。",
        .unableToFetchUsage: "无法从任何数据源获取用量，正在重试…",
        // Notifications
        .quotaNotificationTitle: "%@ 额度已用 %d%%", .quotaNotificationBody: "%@ 已超过 %d%% 阈值。",
        // Errors
        .invalidApiUrl: "API 地址无效", .httpError: "HTTP 错误 %d",
        .nodeNotFound: "未找到 Node.js，请安装 Node.js 后使用 TokenDash。",
        .daemonScriptNotFound: "应用包中未找到守护进程脚本。",
        .daemonTimeout: "守护进程未能在 10 秒内启动。",
    ]
}

/// Chinese has no plural forms; English picks between the two.
func pluralized(_ count: Int, one: String, many: String) -> String {
    L10n.language == .zhHans ? many : (count == 1 ? one : many)
}
