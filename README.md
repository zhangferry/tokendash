<div align="center">

<img src="resources/icon.png" width="88" alt="TokenDash app icon">

# TokenDash

**Track token usage and estimated API costs across seven AI coding tools.**

Check plan limits in your menu bar or system tray. Trace usage spikes to a model or project in the local dashboard.

[![Latest release](https://img.shields.io/github/v/release/zhangferry/tokendash?style=flat-square)](https://github.com/zhangferry/tokendash/releases/latest)
[![npm](https://img.shields.io/npm/v/@zhangferry-dev/tokendash?style=flat-square)](https://www.npmjs.com/package/@zhangferry-dev/tokendash)
[![Tests](https://img.shields.io/github/actions/workflow/status/zhangferry/tokendash/test.yml?branch=main&style=flat-square&label=tests)](https://github.com/zhangferry/tokendash/actions/workflows/test.yml)
[![License](https://img.shields.io/github/license/zhangferry/tokendash?style=flat-square)](LICENSE)

[Download for macOS, Ubuntu or Windows](https://github.com/zhangferry/tokendash/releases/latest) · [Run with npx](#run-the-web-dashboard) · [Features](#what-you-get) · [Supported tools](#supported-tools) · [Changelog](CHANGELOG.md)

</div>

![TokenDash showing 30 days of usage in the local dashboard and today's activity in the macOS menu bar](resources/readme-hero.png)

## Quick Start

Both the desktop apps and the web dashboard require **Node.js 20.10 or later**. We recommend a recent Node.js 22 or 24 release. TokenDash reads existing session files on your computer. You don't need a TokenDash account.

### Run the Web Dashboard

```bash
npx @zhangferry-dev/tokendash
```

The dashboard opens in your browser at `http://127.0.0.1:3456` by default. Choose **All Agents** to see combined usage, or select one of the tools detected on your machine.

Prefer a desktop app? [Download the latest release](https://github.com/zhangferry/tokendash/releases/latest) and follow the instructions for [macOS](#macos-menu-bar-app), [Ubuntu](#ubuntu-desktop-app), or [Windows](#install-on-windows). Each app starts the dashboard for you.

## What You Get

### macOS menu bar

The menu adapts to your billing setup. With API usage alone, it puts today's estimated cost first. When a provider reports a plan, the panel grows to show its limits below **History**.

![Light and dark macOS menus showing API usage only, one Codex plan, and three coding plans](resources/product_menu.png)

*The three menus show API usage only, one plan, and three plans. All screenshots use sample data.*

- **Activity** starts at local midnight in **1D**. Choose **3H** or **15M** to zoom in on recent requests. The chart shows local clock times.
- **Model usage** shows each model's share. Hover over the ring for details or switch from **Tokens** to **Cost** to see which models account for the most spending.
- **History** follows the same metric. Switch between daily bars for the last 30 days and a 20-week heatmap.
- **Coding plans** appear below the charts, with five-hour limits on the left and weekly limits on the right. A single limit fills the row. Hover for the exact reset time.

The header shows the last refresh time against a day or night landscape. Use the gear to change settings or **Dashboard** at the bottom right to explore the full history.

### Ubuntu and Windows system tray

Choose **Open Panel** from the tray menu to check today's tokens, estimated cost, and cache hit rate. The panel includes an activity chart, a breakdown by model or token type, a seven-day trend, and plan limits with reset countdowns.

All three desktop apps support low-quota alerts, launch at login, light and dark appearance, and English or 简体中文. Open **Settings** in the panel to adjust these options.

### A Detailed Local Dashboard

To investigate a spike, select a tool and project, then compare **Tokens**, **Cost**, and **Sessions** over the same dates. The dashboard remembers your filters.

![Web dashboard with model trends, cache savings, model and project breakdowns, and an activity heatmap by hour and weekday](resources/product_screenshoot.png)

- Compare today, the last 7, 30, or 60 days, or your full history.
- See how input, output, cache writes, and cache reads contribute to usage and estimated savings.
- Inspect individual sessions, tool calls, and code changes where the tool records them.
- Choose English or 简体中文 and display costs in USD or CNY. Simplified Chinese defaults to CNY using the exchange rate in **Settings**.
- [Include Codex and Claude Code usage from other devices](#ssh-devices) and compare their tokens and costs over the selected period.

### Usage replay

In the Codex or Claude Code dashboard, select **Usage replay** on the model trend chart to open the busiest day in the selected range. In **Today**, it opens the peak hour. Click a chart bar to inspect a different day or hour. Switching between **Tokens** and **Cost** changes how sessions are ranked.

- Select an hour in the timeline to compare the local computer and enabled SSH devices. Check the last sync time for stale snapshots. The timeline uses the dashboard computer's clock and combines repeated hours when daylight saving time ends.
- Open one of the top three local sessions to jump to the task containing its first model call in that interval. Only calls in the selected period contribute to the ranking and its share of local usage. Remote conversations stay on their devices.

### SSH Devices

Open **Settings → Data Sources → SSH Devices → Configure** in the menu bar or tray. You can add, sync, pause and remove devices here or in **Settings → SSH devices** on the web dashboard. Both views use the same local device list.

In the desktop app, select a host from the dropdown or enter an SSH alias such as `dev-box` or an address such as `me@workstation`. Choose **Connect and add** to test the connection and save the device after a successful sync. Selecting a suggestion only fills in the field. Suggestions come from literal `Host` names in `~/.ssh/config`. If an alias is defined in an included file, you can still enter it manually.

- The computer running TokenDash needs OpenSSH and a trusted host key. Check that `ssh -o BatchMode=yes -o ClearAllForwardings=yes dev-box python3 --version` succeeds without a prompt. Set custom ports, usernames and keys in `~/.ssh/config`.
- The remote account needs Python 3 and readable Codex or Claude Code history. TokenDash runs a read-only script over SSH. It checks Codex live and archived sessions under `~/.codex` and Claude Code projects under `~/.claude`. It honors `CODEX_HOME` and `CLAUDE_CONFIG_DIR` when set in the remote SSH environment.
- Local and SSH events are grouped by the date and time on the computer running TokenDash. A remote machine in a different time zone uses the same day boundaries as the local machine.
- With **All Projects** selected, **By device** shows each device's contribution for the current time range and tool. Remote project names start with the host, for example `dev-box · my-project`. Session details, code analytics and plan limits remain local.
- Each device in Settings shows its own lifetime count. Combined totals count matching Codex snapshots and identified Claude messages once, so mirrored histories can make the combined total smaller than the sum of the individual counts. Anonymous Claude messages are counted separately.

TokenDash checks enabled devices every five minutes while running. **Sync now** refreshes one device. If a sync fails, Settings shows the error and the last successful snapshot stays in the totals. Pausing a device stops automatic checks and excludes its usage. Removing it also deletes its local SSH snapshot. You can save up to eight devices. Each sync allows 60 seconds and up to 32 MiB of usage metadata.

## Desktop Setup

Get the installer for your system from [GitHub Releases](https://github.com/zhangferry/tokendash/releases/latest). The apps include the dashboard server and use your local Node.js installation. On Node.js 20 or any runtime without built-in SQLite, put the `sqlite3` command on your PATH to read OpenCode or Antigravity databases.

### macOS Menu Bar App

On **macOS 14 or later with Apple silicon**, open `TokenDash-<version>-arm64.dmg`, drag **TokenDash** into **Applications**, and launch it. Look for the token count in the menu bar. The app runs without a Dock icon and checks for updates automatically.

The app is not currently notarized. If macOS blocks the first launch, verify that you downloaded the official release and review [Apple's guide to opening apps safely](https://support.apple.com/en-us/102445).

### Ubuntu Desktop App

On **Ubuntu 22.04 or later (amd64)**, download the AppImage or install the Debian package from your downloads directory.

```bash
sudo apt install ./TokenDash-*-linux-amd64.deb
```

Launch **TokenDash** and right-click its tray icon to choose **Open Panel**. GNOME needs the **ubuntu-appindicators** extension, which ships with Ubuntu. Drag the panel by its header to move it or press Escape to dismiss it.

### Install on Windows

On **Windows 10 or 11 (x64)**, run `TokenDash-<version>-windows-x64-setup.exe`. The per-user installer sets up Microsoft WebView2 if needed. The installer is unsigned, so Windows may show a publisher warning.

Launch **TokenDash** from the Start menu. Hover over the tray icon to see your token total. Settings and data live in `%USERPROFILE%\.tokendash`. Uninstalling removes the launch-at-login entry.

## Supported Tools

### Usage Analytics

TokenDash detects these tools locally and includes their usage history in **All Agents**. Code analytics cover tool calls and edits where the logs provide enough detail.

| Tool | Local data source | Code analytics |
| --- | --- | :---: |
| Claude Code | `~/.claude/projects/` | Yes |
| OpenAI Codex | `sessions/` and `archived_sessions/` under `$CODEX_HOME` (default `~/.codex/`) | — |
| OpenClaw | `~/.openclaw/agents/<agent>/sessions/` | Yes |
| OpenCode | `~/.local/share/opencode/opencode.db` | Yes |
| Pi | `~/.pi/agent/sessions/` | Yes |
| DeepSeek Harness | `~/.dsh/sessions/` (or `$DSH_HOME/sessions/`) | Tools and supported edits |
| Antigravity | `antigravity/`, `antigravity-ide/`, and `antigravity-cli/` under `~/.gemini/`, plus T3 account data | — |

<details>
<summary>Antigravity databases, transcripts, and custom paths</summary>

Antigravity reads recorded token usage from local conversation databases and
transcripts, including input, output, and cache tokens. Output already includes
thinking tokens. Duplicate transcripts and migrated conversation copies are
counted once. Session and tool analytics are not available for this source yet.

Older `.pb` conversations cannot currently be read offline. They produce an
incomplete-data notice while readable conversations remain available.
TokenDash skips missing history and can read newer SQLite and JSONL files
even when Antigravity is closed.

For a custom Antigravity data location, set `TOKENDASH_ANTIGRAVITY_DIRS` to a JSON
array of application data directories (each containing `conversations/` or
`brain/`). This replaces automatic directory discovery. Backup directories are
excluded from default discovery.

</details>

<details>
<summary>DeepSeek Harness log formats and token counts</summary>

DeepSeek Harness supports V4 raw JSONL and concatenated Zstandard logs, including
model/project/time filters, session search and details, reasoning previews, and
paired tool calls and results. TokenDash reports unsupported formats and leaves
the source files untouched. A recent Node runtime with
built-in Zstandard support reads compressed logs directly. On Node 20 (or another
runtime without it), install the `zstd` command on PATH for compressed logs.

TokenDash counts cached input once, includes reasoning in output, and counts
retries separately. It excludes inherited fork history and auxiliary requests
that leave no usage record, such as some title-generation calls.

</details>

If one tool fails to load, **All Agents** and desktop totals still include the tools that loaded successfully. If every source fails, TokenDash keeps the previous display and shows an error.

### Coding-Plan Quotas

The macOS, Ubuntu, and Windows apps can show limits from six providers.

- Claude Code
- OpenAI Codex
- Antigravity (Gemini and Claude/GPT five-hour and weekly limits)
- GLM Coding Plan
- MiniMax Coding Plan
- Kimi Code

Claude Code and Codex reuse their existing local authentication. Antigravity uses
the signed-in `agy` CLI's read-only `/usage` command without a separate key.
TokenDash finds the standard `~/.gemini/bin/agy` installation even when a
menu-bar launch has a limited PATH. `ANTIGRAVITY_CLI_PATH` can select a custom
CLI executable. If the CLI is unavailable or signed out, the Antigravity card
shows the issue. If a plan refresh fails, the panel keeps the previous limits
and shows when they were last updated.
TokenDash stores credentials for other providers locally in `~/.tokendash/credentials.json`.

#### Reading the quota bars

The solid part shows actual usage. Stripes show how much more you could use now while keeping pace with the time elapsed since the last reset. For example, halfway through a week with 30% used, the weekly bar shows 20% in stripes. If you've already used 50% or more, there are no stripes.

When both limits are known, TokenDash converts that weekly margin into five-hour units, up to the remaining five-hour balance. When only percentages are available, it uses the five-hour clock until it observes at least three consistent changes for the same plan and model group. A zero weekly margin always stops the five-hour stripes. Estimates reset each week. TokenDash stores the samples locally in `~/.tokendash/quota-ratios-v1.json`.

#### Codex plan discovery

Standard installations need no extra settings. TokenDash uses the login in
`~/.codex` or `CODEX_HOME` and finds the CLI automatically. On macOS it checks
ChatGPT.app and Codex.app in `/Applications` and `~/Applications` before
standalone installs such as Homebrew. An explicit `CODEX_BIN` takes precedence.

Additional data paths in Settings,
`TOKENDASH_CODEX_HOME` and `TOKENDASH_CODEX_HOMES` only contribute usage history.
If your login was previously found through one of those paths, configure the
account explicitly to keep seeing its plan.

To use a separate profile, add `quota` inside the existing `codex` object in
`~/.tokendash/settings.json`. Keep your other settings. Use absolute paths to
the directory containing `auth.json` and the trusted CLI that manages it.

```json
{
  "codex": {
    "quota": {
      "home": "/path/to/codex-profile",
      "binary": "/path/to/its/bin/codex"
    }
  }
}
```

Restart TokenDash and its local server to apply the pair. It takes precedence
over the environment for plan queries only. If either path is unavailable,
TokenDash reports the failure without trying another login or CLI. Remove
`quota` and restart to restore automatic discovery.

#### Codex resets and credits

The Codex plan shows a countdown for an announced extra reset. Click the
countdown to open the original post or **GPT Resets** to visit the source.
The regular reset time stays on the usage bar. When a reset credit is about
to expire, the plan shows just the nearest known deadline. The next deadline
appears once that credit is used or expires, if it is within the reminder window.

TokenDash compares readings for the same account and plan. When a weekly
reset is detected, the usage bar updates and the associated countdown disappears.
The last reading and a hashed account and plan identifier stay in
`~/.tokendash/codex-resets-v1.json`.
Older Codex versions may omit account information or individual credit
deadlines. A count alone cannot trigger an expiry reminder.

**Settings → Notifications → Codex reset alerts** controls the plan messages
and desktop notifications. It defaults to on. A scheduled extra reset gets a
countdown. When [GPT Resets](https://gpt-resets.com/) flags a possible full reset
from a monitored public post without a specific time, TokenDash sends a
notification only. Statistical forecasts do not trigger alerts.

If you missed the advance notice, TokenDash can send one notification when it
detects an early weekly reset on your account. It shows the change in weekly
usage without adding a row to the panel. Regular weekly renewals do not trigger
this notification. Reset credits still get a reminder on the first refresh
within 24 hours of expiry. Credits with the same deadline share a reminder.
Turning the switch off hides both plan messages and stops reset notifications.
The usage bars and low quota alerts are unaffected.

## How costs are estimated

TokenDash estimates what the recorded requests would cost at public API rates.
The total can differ from your bill, especially on a subscription or a negotiated
rate. **Historical estimates can change when prices or exchange rates change.**

TokenDash prices uncached input, cache reads, cache writes, and output separately.
For models with long-context pricing, the full input for each request determines
the tier. GLM uses international Z.ai USD rates. The dashboard uses the exchange
rate in **Settings** for currency conversion and models priced only in the AMAX CNY catalog.

On startup the local server loads the latest usable price snapshot. It refreshes
USD rates from [models.dev](https://models.dev/) when the snapshot is six hours
old and keeps the last good rates offline. Set `TOKENDASH_DISABLE_PRICE_REFRESH=1`
in the server environment to use bundled rates only. Time-dependent rates,
older models, and AMAX prices ship with the app.

If a rate is missing, TokenDash prefers a recorded cost when available. For a
known model without a separate cache rate, the estimate uses the model's input
rate for that component. Unrecognized models without a recorded cost use the
GPT-6.1 Sol reference rate. See [pricing sources and update instructions](docs/research/2026-12-17-model-pricing.md).

## Privacy

TokenDash keeps the dashboard API on the local computer. It runs without a telemetry service or an external analytics database.

- **SSH devices** are optional. TokenDash receives usage counters, timestamps, model and project names, identifiers for matching duplicate records, and a file metadata fingerprint. Conversations and authentication files stay on the source device. Hosts and enabled states are saved in `~/.tokendash/settings.json`, and usage snapshots in `~/.tokendash/ssh-usage-v1/`. OpenSSH handles authentication.
- **Pricing** downloads the same public catalog for every installation. It sends no model names, usage counts, or session logs.
- **Plan monitoring** contacts the relevant provider for your limits using its authentication method. Your local session history stays on your machine.
- **Codex reset announcements** use the public [GPT Resets](https://gpt-resets.com/) feed, checked at most once every 15 minutes when reading a configured Codex plan. No account identifiers, usage data, or credentials are sent to this feed. Set `TOKENDASH_DISABLE_RESET_FEED=1` in the server environment to disable the feed while keeping local recovery and credit checks.
- **macOS updates** use Sparkle to check for new releases.

## CLI

For a persistent command, install the package globally.

```bash
npm install -g @zhangferry-dev/tokendash
tokendash
```

```text
tokendash [options]

--port <number>  Port for the local server (default: 3456 or PORT)
--no-open        Start without opening a browser
--tray           Launch the macOS menu bar app instead of opening a browser
--version, -v    Print the installed version
```

During development, Vite serves the frontend at `http://localhost:5173`. Packaged and npm installations use the local server port.

## How It Works

1. **Local parsers** read each supported tool's session files or database.
2. **An Express API** validates and caches normalized usage data.
3. **The dashboard and desktop apps** use the same local API. The browser runs a React dashboard, macOS uses SwiftUI, and the Ubuntu and Windows tray panels use React inside Tauri 2.

Data is cached locally with a stale-while-revalidate strategy so the interface remains responsive while files are being reparsed.

## Development

```bash
git clone https://github.com/zhangferry/tokendash.git
cd tokendash
npm install
npm run dev
```

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Express and Vite development servers |
| `npm run build` | Build the web client and server |
| `npm run build:swift` | Build the native macOS app |
| `npm run build:dmg` | Package the macOS app and DMG |
| `npm run build:linux` | Package the Ubuntu deb and AppImage |
| `npm run build:windows` | Package the Windows x64 NSIS installer (on Windows) |
| `npm run dev:tauri` | Run the Tauri tray app against the dev servers |
| `npm run typecheck` | Type-check the server and frontend |
| `npm test` | Run Vitest unit tests |
| `npm run test:e2e` | Run Playwright end-to-end tests |

## Contributing

Issues and pull requests are welcome. For a new integration, keep the parser boundary consistent by implementing daily, project, and block responses, then wire detection, API routing, and the agent switcher.

Run these checks before submitting a change.

```bash
npm run typecheck
npm test
npm run test:e2e
```

Changes under `src-tauri/` also need the Rust checks used in CI.

```bash
cd src-tauri
cargo fmt --check
cargo clippy --release -- -D warnings
cargo test --release
```

## License

TokenDash is available under the [MIT License](LICENSE).
