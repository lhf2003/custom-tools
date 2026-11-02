//! Fixed quick-card catalog. Order and visibility are persisted together.
use crate::commands::settings::SettingsState;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

pub const SETTING_KEY: &str = "quick_cards.layout";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CardId {
    Cpu,
    Gpu,
    Memory,
    Todo,
    Focus,
}

const CATALOG: [CardId; 5] = [
    CardId::Cpu,
    CardId::Gpu,
    CardId::Memory,
    CardId::Todo,
    CardId::Focus,
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardSetting {
    pub id: CardId,
    pub enabled: bool,
}

fn defaults() -> Vec<CardSetting> {
    CATALOG
        .into_iter()
        .map(|id| CardSetting { id, enabled: true })
        .collect()
}

fn validate(cards: &[CardSetting]) -> Result<(), String> {
    if cards.len() != CATALOG.len()
        || CATALOG
            .iter()
            .any(|id| cards.iter().filter(|card| card.id == *id).count() != 1)
    {
        return Err("卡片排列必须包含 CPU、GPU、内存、待办、专注各一次".into());
    }
    Ok(())
}

fn decode(value: Option<&str>) -> Result<Vec<CardSetting>, String> {
    let cards = match value {
        Some(value) => {
            serde_json::from_str(value).map_err(|e| format!("无法读取快捷卡片设置：{e}"))?
        }
        None => defaults(),
    };
    validate(&cards)?;
    Ok(cards)
}

fn load(app: &AppHandle) -> Result<Vec<CardSetting>, String> {
    let state = app.state::<SettingsState>();
    let manager = state.0.lock().map_err(|_| "设置不可用")?;
    let value = manager
        .get_setting(SETTING_KEY)
        .map_err(|e| e.to_string())?;
    decode(value.as_deref())
}

pub fn hardware_enabled(app: &AppHandle) -> bool {
    match load(app) {
        Ok(cards) => cards.iter().any(|card| {
            card.enabled && matches!(card.id, CardId::Cpu | CardId::Gpu | CardId::Memory)
        }),
        Err(error) => {
            log::warn!("{error}");
            false
        }
    }
}

pub fn publish_settings(app: &AppHandle) -> Result<(), String> {
    let visible = crate::workbench_native::get_quick_cards_window_state(app.clone())?.visible;
    crate::system_monitor::runtime::set_quick_cards_visible(app, visible && hardware_enabled(app));
    app.emit("quick-cards:settings-changed", ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_quick_cards_settings(app: AppHandle) -> Result<Vec<CardSetting>, String> {
    load(&app)
}

#[tauri::command]
pub fn set_quick_cards_settings(app: AppHandle, cards: Vec<CardSetting>) -> Result<(), String> {
    validate(&cards)?;
    let json = serde_json::to_string(&cards).map_err(|e| e.to_string())?;
    {
        let state = app.state::<SettingsState>();
        let manager = state.0.lock().map_err(|_| "设置不可用")?;
        manager
            .set_setting(SETTING_KEY, &json)
            .map_err(|e| e.to_string())?;
    }
    publish_settings(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_setting_enables_the_fixed_catalog() {
        assert_eq!(
            decode(None)
                .unwrap()
                .iter()
                .map(|card| card.id)
                .collect::<Vec<_>>(),
            CATALOG
        );
        assert!(decode(None).unwrap().iter().all(|card| card.enabled));
    }

    #[test]
    fn reordered_and_hidden_cards_survive_serialization() {
        let mut cards = defaults();
        cards.rotate_right(2);
        cards[1].enabled = false;
        let saved = serde_json::to_string(&cards).unwrap();
        assert_eq!(decode(Some(&saved)).unwrap(), cards);
    }

    #[test]
    fn card_order_and_visibility_survive_settings_manager_restart_and_reset() {
        use crate::settings::SettingsManager;
        use std::time::{SystemTime, UNIX_EPOCH};

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "flowhub-quick-cards-test-{}-{nonce}",
            std::process::id(),
        ));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join("settings.db");
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL,
             updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);",
            )
            .unwrap();
        drop(connection);

        let mut cards = defaults();
        cards.rotate_right(2);
        cards[0].enabled = false;
        cards[3].enabled = false;
        validate(&cards).unwrap();
        let manager = SettingsManager::new(path.to_string_lossy().into_owned());
        manager
            .set_setting(SETTING_KEY, &serde_json::to_string(&cards).unwrap())
            .unwrap();
        manager
            .set_setting("companion.test_watermark", "retained")
            .unwrap();
        drop(manager);

        let reopened = SettingsManager::new(path.to_string_lossy().into_owned());
        let saved = reopened.get_setting(SETTING_KEY).unwrap();
        assert_eq!(decode(saved.as_deref()).unwrap(), cards);
        reopened.reset_settings().unwrap();
        drop(reopened);

        let after_reset = SettingsManager::new(path.to_string_lossy().into_owned());
        let saved = after_reset.get_setting(SETTING_KEY).unwrap();
        assert!(saved.is_none());
        assert_eq!(decode(saved.as_deref()).unwrap(), defaults());
        assert_eq!(
            after_reset
                .get_setting("companion.test_watermark")
                .unwrap()
                .as_deref(),
            Some("retained"),
        );
        drop(after_reset);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn rejects_duplicate_missing_or_unknown_cards() {
        let mut cards = defaults();
        cards[1].id = CardId::Cpu;
        assert!(validate(&cards).is_err());
        assert!(validate(&defaults()[..4]).is_err());
        assert!(decode(Some("[]")).is_err());
        assert!(decode(Some(r#"[{"id":"battery","enabled":true}]"#)).is_err());
    }

    #[test]
    fn all_cards_can_be_hidden() {
        let cards: Vec<_> = defaults()
            .into_iter()
            .map(|card| CardSetting {
                enabled: false,
                ..card
            })
            .collect();
        assert!(validate(&cards).is_ok());
    }
}
