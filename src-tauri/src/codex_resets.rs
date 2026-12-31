//! The panel is created lazily, so reset notifications must work without a
//! webview. A single reader owns delivery and deduplication in both modes.
use std::collections::BTreeMap;
use std::fs;
use std::time::{Duration, Instant};

use chrono::{DateTime, Local, Utc};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::{
    daemon::DaemonState, http::ApiClient, paths, popover, settings, settings::DesktopSettings,
};

const DAY: i64 = 86_400;
// Allow a one-hour rollout delay, then one day each for detection and delivery.
const PREVIEW_RETENTION: i64 = 3600 + 2 * DAY;
type Delivered = BTreeMap<String, i64>;
pub static ALERTS_CHANGED: tokio::sync::Notify = tokio::sync::Notify::const_new();

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let file = paths::data_dir().join("codex-reset-alerts-v1.json");
        let mut delivered: Delivered = fs::read(&file)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default();
        let mut last: Option<Instant> = None;
        loop {
            let prefs = settings::load();
            if !prefs.codex_reset_alerts_enabled {
                last = None;
                ALERTS_CHANGED.notified().await;
                continue;
            }
            let active = app
                .get_webview_window(popover::POPOVER_LABEL)
                .is_some_and(|w| w.is_visible().unwrap_or(false));
            let interval = if active {
                60
            } else {
                prefs.background_refresh_secs
            };
            let due = last.is_none_or(|t| t.elapsed().as_secs() >= interval);
            let port = app.state::<DaemonState>().port().filter(|_| due);
            if let Some(port) = port {
                last = Some(Instant::now());
                // Only commit the new IDs if the OS accepted the notification.
                let mut pending = delivered.clone();
                if let Some(alert) = poll(port, &mut pending).await {
                    if crate::send_notification(
                        alert.title,
                        alert.body,
                        Some((app.clone(), alert.target)),
                    )
                    .await
                    {
                        delivered = pending;
                        if let Ok(encoded) = serde_json::to_vec(&delivered) {
                            let _ = fs::write(&file, encoded);
                        }
                    }
                }
            }
            if tokio::time::timeout(Duration::from_secs(30), ALERTS_CHANGED.notified())
                .await
                .is_ok()
            {
                last = None;
            }
        }
    });
}

async fn poll(port: u16, delivered: &mut Delivered) -> Option<Alert> {
    let data = ApiClient::new(port, Duration::from_secs(35))
        .ok()?
        .get_json("/api/quota?provider=codex")
        .await
        .ok()?;
    // The user may have changed their choices while the provider was loading.
    evaluate(&data, &settings::load(), Utc::now().timestamp(), delivered)
}

fn time(value: &Value) -> Option<i64> {
    DateTime::parse_from_rfc3339(value.as_str()?)
        .ok()
        .map(|t| t.timestamp())
}

fn local(seconds: i64) -> String {
    DateTime::from_timestamp(seconds, 0)
        .unwrap()
        .with_timezone(&Local)
        .format("%m/%d %H:%M")
        .to_string()
}

/// Match the tray countdown at the time the announcement is delivered.
fn countdown(seconds: i64) -> String {
    let minutes = seconds / 60;
    let hours = minutes / 60;
    if minutes < 1 {
        "<1m".into()
    } else if minutes < 60 {
        format!("{minutes}m")
    } else if seconds < DAY {
        match minutes % 60 {
            0 => format!("{hours}h"),
            rest => format!("{hours}h {rest}m"),
        }
    } else {
        let days = hours / 24;
        match hours % 24 {
            0 => format!("{days}d"),
            rest => format!("{days}d {rest}h"),
        }
    }
}

struct Alert {
    title: String,
    body: String,
    target: &'static str,
}

fn event_id(event: &Value) -> Option<&str> {
    event["id"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 256)
}

fn recovery_change(event: &Value, now: i64) -> Option<(i64, u8, u8)> {
    event_id(event)?;
    let detected = time(&event["detectedAt"])?;
    let before = event["previousUsedPercent"].as_f64()?;
    let after = event["usedPercent"].as_f64()?;
    if !(0..DAY).contains(&(now - detected))
        || time(&event["resetsAt"])? <= now
        || before > 100.0
        || after < 0.0
        || before - after < 1.0
    {
        return None;
    }
    Some((detected + DAY, before.round() as u8, after.round() as u8))
}

fn evaluate(
    data: &Value,
    prefs: &DesktopSettings,
    now: i64,
    delivered: &mut Delivered,
) -> Option<Alert> {
    if !prefs.codex_reset_alerts_enabled {
        return None;
    }
    let quota = data["providers"]
        .as_array()?
        .iter()
        .find(|p| p["provider"] == "codex")?;
    if quota["status"]["state"] != "ok"
        || !matches!(quota["freshness"].as_str(), Some("live" | "cached"))
        || !(0..=120).contains(&(now - time(&quota["fetchedAt"])?))
    {
        return None;
    }
    let resets = &quota["codexResets"];
    let zh = prefs.resolved_language() == "zh-CN";
    // Preserve the v1 file format and honor previews sent before an upgrade.
    delivered.retain(|key, expiry| {
        *expiry > now
            || ((key.starts_with("announcement:") || key.starts_with("watch:"))
                && *expiry > now - PREVIEW_RETENTION)
    });
    let recovery = &resets["recovery"];
    let change = recovery_change(recovery, now);
    let announcement_id = change.and_then(|_| recovery["announcementId"].as_str());
    let watch_id = change.and_then(|_| recovery["watchId"].as_str());
    let notified = announcement_id
        .is_some_and(|id| delivered.contains_key(&format!("announcement:{id}")))
        || watch_id.is_some_and(|id| delivered.contains_key(&format!("watch:{id}")));
    let mut mark = |kind: &str, event: &Value, expiry: i64| -> bool {
        let Some(id) = event_id(event) else {
            return false;
        };
        let key = format!("{kind}:{id}");
        if delivered.contains_key(&key) || delivered.len() >= 128 {
            return false;
        }
        delivered.insert(key, expiry);
        true
    };
    let default_title = if zh {
        "Codex 重置提醒"
    } else {
        "Codex reset update"
    };
    let mut parts = Vec::new();
    if resets["availableCount"].as_u64().unwrap_or(0) > 0 {
        let credits = resets["credits"].as_array().into_iter().flatten();
        // Match the panel even after delivery. Later credits wait for the
        // earliest group to expire or disappear from the account.
        let first = credits
            .clone()
            .filter_map(|credit| time(&credit["expiresAt"]))
            .filter(|&until| until > now && until <= now + DAY)
            .min();
        if let Some(until) = first {
            let mut notify = false;
            for credit in credits.filter(|credit| time(&credit["expiresAt"]) == first) {
                notify |= mark("credit", credit, until);
            }
            if notify {
                let at = local(until);
                parts.push((
                    "credits",
                    default_title,
                    if zh {
                        format!("重置券 {at} 到期。")
                    } else {
                        format!("Reset credit expires {at}.")
                    },
                ));
            }
        }
    }
    let announcement = &resets["announcement"];
    let watch = &resets["watch"];
    if let Some(when) = time(&announcement["scheduledAt"]).filter(|&time| {
        time > now && event_id(announcement).is_some_and(|id| Some(id) != announcement_id)
    }) {
        if mark("announcement", announcement, when) {
            let remaining = countdown(when - now);
            parts.push((
                "announcement",
                default_title,
                if zh {
                    format!("预计 {remaining} 后额外重置。")
                } else {
                    format!("Extra reset in {remaining}.")
                },
            ));
        }
    } else if let Some(until) = time(&watch["expiresAt"]) {
        if until > now
            && time(&watch["observedAt"]).is_some_and(|at| at <= now)
            && event_id(watch) != watch_id
            && mark("watch", watch, until)
        {
            parts.push((
                "plan",
                if zh {
                    "Codex 额外重置提醒"
                } else {
                    "Possible Codex reset"
                },
                if zh {
                    "近期可能会重置额度，具体时间尚未确定。"
                } else {
                    "An extra reset may be coming. No time has been confirmed."
                }
                .into(),
            ));
        }
    }
    if let Some((until, before, after)) = change {
        if !notified && mark("recovery", recovery, until) {
            parts.push((
                "plan",
                if zh {
                    "Codex 周额度已重置"
                } else {
                    "Codex weekly limit reset"
                },
                if zh {
                    format!("本周已用额度从 {before}% 降至 {after}%。")
                } else {
                    format!("Weekly usage dropped from {before}% to {after}%.")
                },
            ));
        }
    }
    let &(target, first_title, _) = parts.first()?;
    let title = if parts.len() == 1 {
        first_title
    } else {
        default_title
    }
    .to_string();
    let body = parts
        .into_iter()
        .map(|(_, _, text)| text)
        .collect::<Vec<_>>()
        .join(" ");
    Some(Alert {
        title,
        body,
        target,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: i64 = 1_800_000_000;

    fn at(offset: i64) -> String {
        DateTime::from_timestamp(NOW + offset, 0)
            .unwrap()
            .to_rfc3339()
    }

    fn data() -> Value {
        json!({"providers": [{
            "provider": "codex",
            "fetchedAt": at(-1),
            "freshness": "live",
            "status": {"state":"ok"},
            "codexResets": {
                "announcement": {"id":"post1","scheduledAt":at(8100)},
                "recovery": {"id":"week1","detectedAt":at(-600),"resetsAt":at(5*DAY)},
                "availableCount": 3,
                "credits": [
                    {"id":"first","expiresAt":at(DAY)},
                    {"id":"second","expiresAt":at(2*DAY)},
                    {"id":"unknown"}
                ]
            }
        }]})
    }

    #[test]
    fn joins_alerts_and_deduplicates_across_restarts() {
        let prefs = DesktopSettings {
            language: "zh-CN".into(),
            low_quota_notifications: false,
            ..Default::default()
        };
        let mut delivered = Delivered::new();
        let first = evaluate(&data(), &prefs, NOW, &mut delivered).unwrap();
        assert_eq!(first.target, "credits");
        assert!(first.body.contains("重置券"));
        assert!(!first.body.contains("提前恢复"));
        assert!(first.body.ends_with("预计 2h 15m 后额外重置。"));
        assert_eq!(delivered.len(), 2);
        let encoded = serde_json::to_string(&delivered).unwrap();
        let mut reloaded = serde_json::from_str(&encoded).unwrap();
        assert!(evaluate(&data(), &prefs, NOW, &mut reloaded).is_none());
        let mut after_use = data();
        after_use["providers"][0]["codexResets"]["credits"] =
            json!([{"id":"second","expiresAt":at(DAY + 1)}]);
        assert!(evaluate(&after_use, &prefs, NOW, &mut reloaded).is_none());
        after_use["providers"][0]["codexResets"]["credits"][0]["expiresAt"] = json!(at(DAY));
        let second = evaluate(&after_use, &prefs, NOW, &mut reloaded).unwrap();
        assert_eq!(second.target, "credits");
        assert!(!second.body.contains("预计"));
        assert_eq!(reloaded.len(), 3);
    }

    #[test]
    fn skips_stale_failed_past_and_unknown_snapshots() {
        let mut delivered = Delivered::new();
        for (key, val) in [
            ("freshness", json!("stale")),
            ("provider", json!("claude")),
            ("status", json!({"state":"auth_failed"})),
            ("fetchedAt", json!(at(-400))),
            (
                "codexResets",
                json!({
                    "announcement":{"id":"past","scheduledAt":at(0)},
                    "recovery":{"id":"old","detectedAt":at(-DAY),"resetsAt":at(DAY)},
                    "availableCount": 3,
                    "credits":[{"id":"expired","expiresAt":at(-1)},{"id":"unknown"}]
                }),
            ),
        ] {
            let mut input = data();
            input["providers"][0][key] = val;
            assert!(evaluate(&input, &DesktopSettings::default(), NOW, &mut delivered).is_none());
        }
        assert!(delivered.is_empty());
    }

    #[test]
    fn groups_only_credits_that_share_the_earliest_deadline() {
        let mut delivered = Delivered::new();
        let prefs = DesktopSettings {
            language: "en".into(),
            ..Default::default()
        };
        let mut input = data();
        input["providers"][0]["codexResets"]["announcement"] = Value::Null;
        input["providers"][0]["codexResets"]["credits"] = json!([
            {"id":"first","expiresAt":at(3600)},
            {"id":"second","expiresAt":at(DAY)},
            {"id":"other","expiresAt":at(3600)}
        ]);
        let alert = evaluate(&input, &prefs, NOW, &mut delivered).unwrap();
        assert_eq!(
            alert.body,
            format!("Reset credit expires {}.", local(NOW + 3600))
        );
        assert_eq!(delivered.len(), 2);
        assert!(delivered.contains_key("credit:first"));
        assert!(delivered.contains_key("credit:other"));
        assert!(!delivered.contains_key("credit:second"));
        assert!(evaluate(&input, &prefs, NOW, &mut delivered).is_none());

        input["providers"][0]["fetchedAt"] = json!(at(3600));
        let later = evaluate(&input, &prefs, NOW + 3600, &mut delivered).unwrap();
        assert_eq!(
            later.body,
            format!("Reset credit expires {}.", local(NOW + DAY))
        );
        assert!(delivered.contains_key("credit:second"));
    }

    #[test]
    fn disabling_alerts_suppresses_both_kinds_without_consuming_their_ids() {
        let mut prefs = DesktopSettings {
            codex_reset_alerts_enabled: false,
            ..Default::default()
        };
        let mut delivered = Delivered::new();
        assert!(evaluate(&data(), &prefs, NOW, &mut delivered).is_none());
        assert!(delivered.is_empty());
        prefs.codex_reset_alerts_enabled = true;
        let alert = evaluate(&data(), &prefs, NOW, &mut delivered).unwrap();
        assert_eq!(alert.target, "credits");
        assert_eq!(delivered.len(), 2);
        assert!(evaluate(&data(), &prefs, NOW, &mut delivered).is_none());
    }

    #[test]
    fn incomplete_recovery_does_not_block_scheduled_alerts() {
        let mut delivered = Delivered::new();
        let prefs = DesktopSettings {
            language: "en".into(),
            ..Default::default()
        };
        let mut input = data();
        let resets = &mut input["providers"][0]["codexResets"];
        resets["credits"] = Value::Null;
        resets["announcement"] = Value::Null;
        assert!(evaluate(&input, &prefs, NOW, &mut delivered).is_none());
        assert!(delivered.is_empty());

        input["providers"][0]["codexResets"]["announcement"] =
            json!({"id":"post2","scheduledAt":at(8100)});
        let alert = evaluate(&input, &prefs, NOW, &mut delivered).unwrap();
        assert_eq!(alert.body, "Extra reset in 2h 15m.");
        assert_eq!(delivered.len(), 1);
        input["providers"][0]["codexResets"]["announcement"] =
            json!({"id":"post3","scheduledAt":at(3 * DAY)});
        let distant = evaluate(&input, &prefs, NOW, &mut delivered).unwrap();
        assert_eq!(distant.body, "Extra reset in 3d.");
    }

    fn snapshot(resets: Value) -> Value {
        let mut input = data();
        input["providers"][0]["codexResets"] = resets;
        input
    }

    fn watch() -> Value {
        json!({"id":"hint1","observedAt":at(-60),"expiresAt":at(3600)})
    }

    fn recovery() -> Value {
        json!({"id":"week1","detectedAt":at(-60),"resetsAt":at(6 * DAY),
               "previousUsedPercent":27,"usedPercent":0})
    }

    #[test]
    fn plan_only_alerts_are_localized_and_deduplicated_after_delivery() {
        for (event, zh_title, zh_body, en_title, en_body) in [
            (
                json!({"watch": watch()}),
                "Codex 额外重置提醒",
                "近期可能会重置额度，具体时间尚未确定。",
                "Possible Codex reset",
                "An extra reset may be coming. No time has been confirmed.",
            ),
            (
                json!({"recovery": recovery()}),
                "Codex 周额度已重置",
                "本周已用额度从 27% 降至 0%。",
                "Codex weekly limit reset",
                "Weekly usage dropped from 27% to 0%.",
            ),
        ] {
            let input = snapshot(event);
            let mut delivered = Delivered::new();
            let mut prefs = DesktopSettings {
                codex_reset_alerts_enabled: false,
                language: "zh-CN".into(),
                ..Default::default()
            };
            assert!(evaluate(&input, &prefs, NOW, &mut delivered).is_none());
            assert!(delivered.is_empty());
            prefs.codex_reset_alerts_enabled = true;
            let first = evaluate(&input, &prefs, NOW, &mut delivered.clone()).unwrap();
            assert_eq!(first.target, "plan");
            assert_eq!(first.title, zh_title);
            assert_eq!(first.body, zh_body);
            // If the OS rejected the first attempt, the committed history is empty.
            prefs.language = "en".into();
            let retry = evaluate(&input, &prefs, NOW, &mut delivered).unwrap();
            assert_eq!(retry.title, en_title);
            assert_eq!(retry.body, en_body);
            let mut reloaded =
                serde_json::from_slice(&serde_json::to_vec(&delivered).unwrap()).unwrap();
            assert!(evaluate(&input, &prefs, NOW, &mut reloaded).is_none());
        }
    }

    #[test]
    fn suppresses_recovery_only_if_a_linked_preview_was_delivered() {
        let prefs = DesktopSettings::default();
        let mut recovered = recovery();
        recovered["announcementId"] = json!("post1");
        recovered["watchId"] = json!("hint1");
        let input = snapshot(json!({
            "recovery":recovered, "watch":watch(),
            "announcement":{"id":"post1","scheduledAt":at(3600)}
        }));
        for id in ["announcement:post1", "watch:hint1"] {
            // A delayed quota refresh can arrive after the advertised deadline.
            let mut delivered = Delivered::from([(id.to_string(), NOW - 2 * DAY - 60)]);
            assert!(evaluate(&input, &prefs, NOW, &mut delivered).is_none());
        }
        let mut delivered = Delivered::from([("watch:another".into(), NOW + DAY)]);
        let alert = evaluate(&input, &prefs, NOW, &mut delivered).unwrap();
        assert_eq!(alert.target, "plan");
        assert!(alert.body.contains("27%"));
        assert_eq!(delivered.len(), 2);
        assert!(evaluate(&input, &prefs, NOW, &mut delivered).is_none());
    }

    #[test]
    fn prioritizes_the_schedule_and_combines_a_missed_reset_with_expiry() {
        let prefs = DesktopSettings::default();
        let mut delivered = Delivered::new();
        let input = snapshot(json!({
            "watch":watch(), "announcement":{"id":"post1","scheduledAt":at(3600)}
        }));
        let alert = evaluate(&input, &prefs, NOW, &mut delivered).unwrap();
        assert_eq!(alert.target, "announcement");
        assert_eq!(delivered.len(), 1);
        assert!(evaluate(&input, &prefs, NOW, &mut delivered).is_none());
        let combined = snapshot(json!({
            "recovery":recovery(), "availableCount":1,
            "credits":[{"id":"expiring", "expiresAt":at(600)}]
        }));
        let alert = evaluate(&combined, &prefs, NOW, &mut delivered).unwrap();
        assert_eq!(alert.target, "credits");
        assert!(alert.body.contains("27%"));
        assert!(delivered.contains_key("credit:expiring"));
        assert!(delivered.contains_key("recovery:week1"));
    }

    #[test]
    fn skips_invalid_and_expired_plan_only_events() {
        let mut delivered = Delivered::new();
        for (kind, mut event, key, value) in [
            ("watch", watch(), "observedAt", json!(at(1))),
            ("watch", watch(), "expiresAt", json!(at(0))),
            ("watch", watch(), "id", json!("")),
            ("recovery", recovery(), "detectedAt", json!(at(-DAY))),
            ("recovery", recovery(), "detectedAt", json!(at(1))),
            ("recovery", recovery(), "resetsAt", json!(at(0))),
            ("recovery", recovery(), "previousUsedPercent", json!(101)),
            ("recovery", recovery(), "usedPercent", json!(-1)),
            ("recovery", recovery(), "usedPercent", json!(26.4)),
            ("recovery", recovery(), "usedPercent", json!(27)),
        ] {
            event[key] = value;
            let input = snapshot(json!({(kind): event}));
            assert!(evaluate(&input, &DesktopSettings::default(), NOW, &mut delivered).is_none());
        }
        assert!(delivered.is_empty());
    }

    #[test]
    fn announcement_times_are_relative_even_for_long_delays() {
        assert_eq!(countdown(59), "<1m");
        assert_eq!(countdown(60), "1m");
        assert_eq!(countdown(3600), "1h");
        assert_eq!(countdown(8100), "2h 15m");
        assert_eq!(countdown(DAY), "1d");
        assert_eq!(countdown(9 * DAY + 9000), "9d 2h");
    }
}
