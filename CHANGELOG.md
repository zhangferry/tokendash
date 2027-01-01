# Changelog

### v1.16.2
- **macOS menu bar** — removed the usage tooltip that could linger beside the pointer after it left the menu bar. The token count stays visible, and VoiceOver can still read the usage summary. Click the count to see details.

### v1.16.1
- **SSH devices in the menu bar and tray** — choose a host from `~/.ssh/config` or enter an address, then add, pause, sync or remove devices without opening the dashboard. On macOS, the list expands as devices load and scrolls when needed.
- **Codex reset notifications** — get a heads-up when a possible extra reset has no confirmed time, or a notification when TokenDash detects an early weekly reset you missed. Both use the existing Codex reset alerts switch. Countdowns appear only for confirmed times.

### v1.16.0
- **Codex extra resets** — see a countdown in Coding Plans when an extra reset is announced. Open the countdown to read the original post or follow the GPT Resets link to the source. Once the reset takes effect, the usage bar reflects the updated allowance.
- **Reset credit reminders** — TokenDash shows the nearest known expiry and sends a desktop notification on the first refresh within 24 hours of expiry. Once that credit is used or expires, the next eligible deadline appears.
- **One switch for both reminders** — use **Settings → Notifications → Codex reset alerts** to show or hide both plan messages and their notifications. Regular quota bars and low quota alerts keep working independently.

### v1.15.0
- **Usage replay** — select a day or hour in the Codex or Claude Code dashboard to see which devices drove a spike in tokens or cost. Open one of the top three local sessions to jump to the relevant task. Remote conversations stay on their devices.
- **Five-hour and weekly pacing** — solid bars show actual usage. Stripes show how much more you could use now while staying on an even pace until reset. The estimate updates when you open the menu.
- **Linked plan limits** — when a plan reports both limits, TokenDash uses the weekly allowance to calculate how much of the five-hour balance you can use. For providers such as Antigravity, it estimates the ratio separately for each model group after at least three consistent usage changes. Samples stay on your computer and reset each week.

### v1.14.1
- **Consistent daily totals** — local and SSH usage now follow the calendar of the computer running TokenDash. Fixed date labels, filters and activity charts around midnight and daylight saving changes.
- **Faster Codex session indexing** — opening session analytics no longer scans the entire log directory for each conversation. Incremental refreshes reuse unchanged entries.
- **Reliable plan refreshes** — select the Codex account used for plan limits separately from usage folders. TokenDash finds more CLI installations and keeps the last known limits when refresh fails. See [#47](https://github.com/zhangferry/tokendash/pull/47).
- **Desktop settings and alerts** — shorter refresh labels and consistent controls in Settings. Windows and Linux now alert when usage reaches the configured percentage, matching macOS.

### v1.14.0
- **Cross-device usage over SSH** — add an SSH host in Settings to include Codex and Claude Code usage from another computer. Compare tokens and costs by device over the selected period. Pause, resume, sync or remove a device at any time.
- **Automatic syncing** — enabled devices refresh every five minutes while TokenDash is running. If a connection fails, the dashboard keeps the last successful snapshot. Matching usage records are counted once across devices.
- **Local control** — TokenDash uses your existing OpenSSH configuration and requires Python 3 on the remote computer. Conversations and credentials stay on their original devices. Session details remain local.
- **More accurate model totals** — Pi model breakdowns now carry the recorded or estimated token total through to the dashboard and macOS menu bar. Combining projects preserves every model and applies each project's cache accounting once. Thanks to @ReachForStar for [#46](https://github.com/zhangferry/tokendash/pull/46).
- **Dependency updates** — updated the local API's request parser and data validation library to address [body-parser](https://github.com/advisories/GHSA-27r3-jxmh-p828) and [Zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) security advisories.

### v1.13.0
- **Redesigned macOS menu bar** — day and night landscapes frame today's usage and the last refresh time. Activity starts at local midnight in the daily view. The 3-hour and 15-minute views show clock times.
- **Model mix and history** — hover over the ring chart for model details, switch between tokens and cost, and compare 30 days of bars with a 20-week heatmap.
- **Adaptive coding plans** — API-only accounts see today's cost first. When plans are available, the menu grows to fit them below History. Five-hour and weekly limits share a row, and single limits use the full width. Hover for reset details.
- **Updated model prices** — TokenDash checks public USD rates every six hours and keeps a local copy for offline use. GPT-6.3 Astra and GLM-5.4 have separate rates. Cost estimates account for cache reads, writes and long-context tiers. Updating prices can change historical estimates.
- **More accurate usage totals** — fixed duplicated usage across OpenClaw models, Pi cache-only requests counted as output, and missing costs in Codex logs without a model name.
- **Simplified Chinese** — switch between English and 简体中文 in the desktop apps and dashboard. Chinese defaults to CNY using the exchange rate in Settings. You can still choose USD.
- **Dashboard reliability** — dismiss read and refresh warnings until the message changes. OpenCode analytics also works with databases awaiting the `session_v2` migration.

### v1.12.1
- **No blank Settings window on launch (macOS)** — the desktop app no longer opens an empty 900×450 "Settings" window every time it starts or is re-opened. The menu bar app now uses a pure AppKit lifecycle instead of a placeholder SwiftUI Settings scene; text field shortcuts (cut/copy/paste/select all) and ⌘Q keep working through a minimal main menu.
### v1.12.0
- **Antigravity token statistics** — read Antigravity SQLite databases and JSONL transcripts (Gemini CLI, IDE, CLI and T3 Code per-account histories) for token, model, project and time statistics, with deduplication across migration copies, retries, thinking tokens and cache reads; include the source in All Agents and the desktop menu bar.
- **Antigravity Coding Plan quotas** — show Gemini and Claude/GPT 5-hour and weekly windows (5h first) in the menu bar and the popover from the signed-in CLI's read-only usage command.
- **Every model priced** — unlisted models are estimated at the public `gpt-6.1-sol` rate and costs are always shown as an amount instead of a "Partial estimate" label; the dashboard and desktop views no longer replace figures with explanatory copy.
- **Refreshed list prices (November 2026)** — GPT-6/6.1/6.2 families with 272K long-context tiers, Claude Opus/Sonnet/Haiku 5.5, Gemini 4 Hydrogen/Neon/Carbon/Argon, GLM-5.4 and GLM-5.3-FlashX; reasoning-effort suffixes such as `-high` resolve to the base model price.
- **Coverage gaps are not failures** — known history gaps (legacy `.pb` conversations, unmetered generations) are reported as `coverageNotes` instead of marking Antigravity unavailable in the desktop banner.
### v1.11.2
- **Bare model id pricing fix** — custom provider route pools write bare model ids like `gpt6.1-sol`, `gpt5.6-sol`, `deepseek-flash`, `ark-deepseek-v4.1-flash-1017` and `gpt-6.1-sol-codex` into session logs; pricing lookup now tries ordered candidate keys (hyphen insertion, channel-suffix and variant-number/vendor-prefix stripping, and an explicit alias table), so these ids resolve to their real price entries across every agent source.
- **Provider-independent aliases** — the `deepseek-flash` → `deepseek-v4.1-flash` alias now applies to any provider instead of only official DeepSeek routes, matching the model-name-based pricing semantics.
- **Fallback billing** — models without a known price are billed at the public `gpt-6.1-sol` rate (including long-context tiers) so costs never go missing, while `costAvailable` still flags fallback estimates as partial.
- **Codex cost completeness** — Codex daily entries and totals now emit `costAvailable`, and unknown Codex models use the same fallback instead of silently accumulating $0.
### v1.11.1
- **Restore DeepSeek Harness data in the menu bar app** — the Finder-launched daemon now finds Homebrew's `zstd` even though it inherits a minimal `PATH`, and the desktop app prefers a Node.js runtime with native Zstandard support instead of a stale system Node. This removes the false “Partial usage: deepseek unavailable” warning and restores live daily, project, and activity refreshes.

### v1.11.0
- **Consistent English interface** — unify dashboard, session analytics, settings, desktop menus, and user-facing diagnostics in English.
- **DeepSeek Harness support** — read V4 JSONL and multi-frame Zstandard sessions for token, model, project and time statistics, searchable session details, reasoning and tool analysis; account for replacement samples, retries and inherited fork history without duplicate usage.
- **Complete reference-cost reporting** — retain token totals for unpriced models while marking incomplete costs across dashboard, sessions and desktop views.
- **Resilient source aggregation** — retain healthy agent data in All Agents and desktop totals, surface unavailable sources, and preserve the last display when every source fails.

### v1.10.0
- **Windows desktop support** — add a Windows 10/11 x64 NSIS installer with system-tray usage, a popover panel, per-user launch at login, quota notifications, and packaged daemon resources. Node.js 20.10+ is required; the installer provisions WebView2 when needed.
- **Ubuntu desktop support** — ship deb and AppImage packages with the Tauri tray panel, activity ranges, usage breakdowns, trends, settings, and quota status. Thanks to @ReachForStar for PR #39.
- **Cross-agent statistics** — aggregate agent usage, display model-based reference costs in USD or CNY, inspect Pi/OpenCode sessions, and mark estimated token usage for local Pi models that do not report usage.
- **Compatibility and accuracy** — retain Node 20.10+ through a SQLite CLI fallback, preserve legacy OpenCode session IDs, tolerate partially written Pi logs, and keep live token totals fresh through indexed parsing.
- **Reliable desktop startup** — validate Node runtimes, handle Unicode/space-containing user paths, quote launch-at-login commands, and manage native child processes on each operating system.
- **Complete coordinated releases** — require macOS DMG/Sparkle, Linux deb/AppImage, and Windows installers from the same source commit, publish checksums and a manifest, and gate npm OIDC publishing and public GitHub Releases on all artifacts being present and validated. Windows installers are currently unsigned; macOS retains the existing signing/Sparkle setup.

### v1.9.1
- **Accurate Claude Code usage totals** — reconcile repeated message usage snapshots across content blocks instead of summing them repeatedly, while retaining the greatest cumulative output snapshot. Thanks to @roy-tong for PR #37.
- **Correct historical totals after upgrading** — invalidate persisted Claude usage aggregates so unchanged transcripts are recalculated with the corrected accounting rule.
- **Preserved session reasoning** — retain thinking content from all blocks of a message without counting additional model calls or duplicating token costs; keep assistant replies and tool calls visible.

### v1.8.10
- **Cache-aligned automatic refreshes** — keep web timers, native background refreshes, popover opens, and optional pulse sampling on cache-aware requests; only an explicit manual refresh bypasses usage and quota caches.
- **Faster OpenCode dashboard loading** — share one parsed event set across daily, project, and block aggregations until the SQLite database or its WAL changes, avoiding repeated multi-second full-table scans.
- **Reliable native Dashboard links** — verify that a reused local daemon serves the web dashboard, not just compatible APIs, before opening it from the menu bar app.
### v1.9.0
- **Responsive daemon during Codex scans** — move heavy Codex usage parsing into a sidecar worker so a cold index rebuild or large transcript scan no longer blocks the daemon's HTTP event loop, keeping cheap endpoints like `/api/app-info` instant while identical in-flight Codex requests coalesce and share a short-lived result cache (from PR #35).
- **Activity chart time ranges** — pick between 1D (hourly buckets), 3H (15-minute buckets), and a realtime 15M tab (1-minute buckets) from the chart-header tabs, the single control; tab switches persist as the default range and legacy preferences migrate. The 15M tab refreshes once a minute while the popover is open and stops the moment it closes; fine-grained tabs tighten the popover-open refresh throttle to 5 minutes, and quiet windows render as zero lines instead of empty states. The underlying indexes now keep a 1-minute bucket base (rebuilt once on upgrade) that every granularity derives from, with 1-minute responses trimmed to the trailing 15 minutes and cached for 60 seconds.
- **Fine-grained blocks API** — `/api/blocks` accepts `granularity=hour|15m|5m` (default and invalid values fall back to hourly, hourly responses byte-identical to before); the Claude, Codex, and Pi indexes now store a 5-minute bucket base and coarsen per request, while OpenCode and OpenClaw bucket directly at the target granularity, with legacy daemons detected and gracefully downgraded to the Today view.
- **Codex project-blocks fix** — apply the same project-name normalization when reading Codex per-project block summaries as when writing them, so `?project=` filters now actually match Codex blocks.

### v1.8.9
- **Inspectable session analytics** — add a Sessions dashboard with model-call trends, tool and Skill distributions, duration and turn metrics, searchable session history, and task-scoped detail views.
- **Readable task execution traces** — organize each task as overview, combined user/runtime input, model reasoning, tool parameters and results, and final responses while keeping large content available on demand.
- **Codex Skill usage recovery** — conservatively infer Skill usage from concrete `SKILL.md` reads, deduplicate repeated reads per task, prefer native Skill events when available, and label inferred or mixed semantics throughout the API and UI.
- **Multiple Codex-compatible data sources** — discover official, environment, and custom Codex/Trae session homes and expose their status in web and native settings without inflating canonical totals.
- **Stable session interactions** — prevent repeated requests, JSON fallback errors, modal jumps, and cross-task event leakage while loading or switching session details.

### v1.8.8
- **Pi Agent usage support** — add Pi (`~/.pi/agent/sessions/`) as a dashboard data source, with daily, project, hourly, model, and cost views.
- **Reliable dashboard refresh** — manual and 60-second automatic refreshes now bypass stale data caches across daily, projects, blocks, and analytics.
- **Safer multi-agent startup** — keep OpenClaw and OpenCode standalone installations supported, and distinguish same-named Pi projects by their complete working directory.
- **Developer startup fixes** — start the server correctly in dev mode, fail clearly when Vite's API port is occupied, and avoid opening the API endpoint instead of the Vite app.

### v1.8.7
- **Keep Codex usage stable after archiving** — include `~/.codex/archived_sessions` alongside live `~/.codex/sessions` when building Codex usage totals, so today/month totals do not drop after Codex moves completed transcripts into the archive.
- **Show billion-scale token totals cleanly** — render token values at 1,000M and above with a `B` suffix in the dashboard, menu-bar popover, and native status views instead of showing `1000M`.

### v1.8.5
- **Correct Codex GPT-5.6 usage accounting** — normalize GPT-5.6 aliases and date-suffixed model names, apply long-context pricing per request, and remove replayed subagent history that could inflate usage totals.
- **Clearer macOS installation guidance** — ship a compact, centered Finder drag-to-Applications layout with a visible installation instruction and aligned drag arrow.

### v1.8.4
- **Restore reliable Codex Coding Plan loading** — fetch Codex quota through a quota-only app-server path with plugins disabled, avoiding unrelated remote plugin warmups that could block for ~20 seconds on proxy-only networks and leave the menu bar without Codex quota data.

### v1.8.3
- **Correct Codex Coding Plan display** — hide empty Codex quota placeholder windows so the menu bar shows the current weekly limit once, while still preserving real future 5-hour windows if Codex brings them back.
- **Safer release updates** — require both the app version and Sparkle build number to move forward before publishing, preventing releases that installed apps would reject during auto-update.

### v1.8.2
- **Reliable menu bar refresh cadence** — refresh popover detail data in the background, let users choose 10 min / 30 min / 1 hour background intervals, and keep popover-open auto refreshes throttled against the most recent full refresh instead of reloading on every open.
- **Manual refresh polish** — make the header refresh control icon-only, show loading during explicit and automatic refreshes, and update the displayed timestamp from the latest completed refresh.
- **Faster dashboard switching on large histories** — add a persistent usage-file index so long-running Claude and Codex histories reuse historical aggregates and only recompute changed files.
- **Daemon lifecycle fix from PR #24** — prevent daemon retry flows from multiplying local services after startup or port conflicts, keeping the menu bar app attached to a single healthy daemon.

### v1.8.1
- **Correct Codex GPT-5.5 costs** — price `gpt-5.5` separately from `gpt-5.4` so Codex cost estimates match the current 2x higher input, cached input, and output rates used by `ccusage`.
- **More accurate Codex model attribution** — track model changes within a single Codex session instead of assigning the whole session to the first model, fixing days where `gpt-5.5` usage could appear under `gpt-5.4`.

### v1.8.0
- **Lower menu-bar energy use** — drive the badge/popover refresh from a dormant/active/suspended state machine instead of a fixed 5s poll, so popover-closed CPU drops to ~0 while keeping full-speed refresh when the popover is open. System sleep and low-power mode pause polling entirely.
- **No more orphan daemons** — the node daemon now watches its parent app and exits when the app dies (crash, force-quit, `pkill`), and the health check no longer restarts during daemon warm-up. This fixes the duplicate daemons that stacked across ports over time and starved the popover of data.
- **Popover never opens empty** — prime detail state on launch, paint today/hourly/projects before the slower quota fetch, and fall back to the previous view (stale-while-revalidate) when today data is not ready yet.
- **Pulse tab hidden (temporary)** — the experimental real-time rate chart and its 10s sampler are gated off while energy impact is being tightened; the code stays in place for a later return.

### v1.7.5
- **Reliable menu bar refreshes** — make the native app's refresh interval bypass server-side usage and Coding Plan caches so new data appears on the schedule selected in Settings.
- **Smoother Coding Plan fallback** — keep showing the last successful quota snapshot when an upstream provider returns a transient error or empty response, avoiding stale/error flashes after data has already loaded.

### v1.7.4
- **Correct GLM quota windows** — label GLM Coding Plan 5-hour and weekly usage from the provider's explicit window metadata instead of reset-time ordering, so the menu bar app no longer swaps the short-window and weekly percentages.

### v1.7.3
- **Dashboard over IPv4** — open the web dashboard at `127.0.0.1` instead of `localhost` so it always reaches the daemon's IPv4 listener. macOS resolves `localhost` to IPv6 first, so when another local service (e.g. a dev server) owns the same port on IPv6 it would answer `localhost` with "Cannot GET /" and bypass TokenDash entirely.

### v1.7.2
- **Self-healing daemon** — restart the local daemon automatically when it crashes or is reclaimed (up to three startup retries plus a 30s health monitor), so the popover never gets stuck on "Unable to fetch data" until the app is restarted by hand.
- **Hot port switching** — recover the menu bar popover onto the daemon's new port without restarting the app.
- **Dashboard ready gating** — disable the Dashboard button until the daemon is ready so it never opens a dead URL.

### v1.7.1
- **Occupied-port recovery** — bind the native daemon to IPv4 loopback and move to the next available port when another local service already owns `3456`.
- **Safer daemon reuse** — validate TokenDash identity and version before trusting saved state without terminating unrelated processes referenced by stale PID files.
- **Correct macOS app icon** — regenerate every ICNS size from the transparent rounded source while preserving the compact menu bar template icon.
- **Native appearance handling** — use the standard macOS window surface for consistent light, dark, and system-selected themes.
- **Clear unsigned install guidance** — document the one-time quarantine command required for the current ad-hoc-signed macOS release.

### v1.7.0
- **Clear loading badge** — show the TokenDash menu icon with `0K` immediately at launch instead of an ambiguous bare `0`.
- **Release hardening** — finalize the unified npm, DMG, Sparkle appcast, tag, and GitHub Release validation workflow.
- **Responsive native popover** — open the menu bar panel immediately on first launch, with loading placeholders while local usage data initializes.
- **Refined usage controls** — align the model/type selector with usage values and add a smooth product-green animated selection.
- **Polished settings** — initialize launch-at-login before rendering, use stable green switches, and validate coding-plan credentials before saving.
- **Reliable updates and releases** — move the Sparkle feed to GitHub Releases and publish npm, DMG, appcast, tag, and GitHub Release through one deploy command.

### v1.6.2
- **Native macOS menu bar app** — replace the Electron shell with a lightweight SwiftUI app, native settings, launch-at-login support, and Sparkle update handling.
- **Coding plan quota monitoring** — track Claude, Codex, GLM, MiniMax, and Kimi usage windows with reset countdowns and configurable low-quota notifications.
- **Richer menu bar insights** — add seven-day token trends, model usage details, refreshed summaries, and a more focused popover layout.
- **Unified product identity** — refresh the README and align the flat cream-and-green icon across Finder, Applications, notifications, and product imagery.

### v1.6.1
- **CLI and menu bar dashboard sync** — reuse a compatible same-version CLI/npm service from the macOS menu bar app and keep the globally installed package aligned with the DMG version.
- **Update check fallback** — keep the menu bar update checker working after GitHub REST API rate limits by falling back to the public latest-release redirect.

### v1.6.0
- **Popover dashboard redesign** — refreshed the menu bar popover with a more native macOS developer-dashboard layout, compact summary metrics, and project/agent usage tables.
- **Hourly usage chart polish** — aligned Y-axis labels with dashed grid lines, kept peak labels visible, and only shows time labels for hours with usage to reduce chart clutter.
- **Tray popover fit fixes** — tightened vertical spacing so the Projects, Agents, and bottom action bar remain visible inside the fixed menu bar window.

### v1.5.0
- **Project name fix** — correctly display project names with dashes (e.g. `ccusage-dashboard` instead of `dashboard`) using filesystem-based path decoding (#14)
- **Tool call trend fix** — fill missing tool values with 0 so chart lines don't break when a tool has no data for a given day (#13)
- **Unit tests** — added regression tests for project name decoding and tool call trend zero-filling

### v1.4.2
- **Codex usage de-duplication** — avoid double-counting duplicate Codex usage snapshots when parsing session data
- **Codex parser coverage** — added regression tests for duplicate snapshot handling
- **Tray helper compatibility** — keep the native tray helper compatible with macOS 14

### v1.4.1
- **Chart Y-axis improvement** — nice number algorithm for clean axis ticks (round step sizes instead of arbitrary divisions)
- **Bar-tip border removal** — peak value label on the hourly chart no longer has background/border, cleaner look
- **Y-axis alignment fix** — axis labels now properly align with grid lines using flexbox layout
- **Tray icon image rendering** — switched from NSStatusBarButton title to rendered template image for cleaner status bar appearance

### v1.4.0
- **macOS Menu Bar App** — native menu-bar-only application with custom icon, no Dock presence
- **Real-time Status Bar Badge** — live token count in the status bar, updated every 5 seconds with resilient fallback
- **Popover Dashboard** — click the tray icon for today's metrics, hourly chart, agent filter, and settings
- **Native Swift Tray Helper** — lightweight Swift binary for macOS 14+ compatibility
- **Agent Filter** — choose which agents to display in both popover and tray badge, persisted across sessions
- **Popover-to-Tray Sync** — popover renders accurate totals and syncs them back to the status bar badge
- **Dark Mode Support** — automatic theme switching for both popover and tray
- **Port Auto-Fallback** — automatically finds an available port if the default is in use

### v1.3.0
- **Added OpenCode agent support** — parses SQLite database at `~/.local/share/opencode/opencode.db`
- **Added Today by Hour panel** — 24-hour token consumption breakdown for the current day
- **E2E test overhaul** — comprehensive Playwright test suite with fixture-based test data
- **Added CI pipeline** — GitHub Actions for automated testing on push and PR
- **Fixed model trend chart** — included `cacheReadTokens` in model trend calculations

### v1.2.0
- **Replaced `ccusage` CLI** with direct JSONL parser — data loads in 1-2ms instead of 12-30s
- **Added code analytics** — code change trend, tool call trend, daily KPIs
- **Added persistent disk cache** with stale-while-revalidate pattern
- **Fixed heatmap** — cost metric now shows real data (was always $0)
- **Fixed timezone handling** — correct date/hour grouping for non-UTC users
- **Added pricing info popup** — shows per-model pricing formula in Cost mode
- **Added test suite** — 49 unit tests + 6 E2E tests
- **Layout improvements** — model trend bar chart, side-by-side analytics panels
